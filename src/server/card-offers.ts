import { addDays, diffDays } from "@/lib/dates";
import { sql, withTx } from "./db";
import { badRequest, notFound } from "./errors";
import { getToday, round2 } from "./settings";

export const OFFER_STATUSES = ["available", "added", "redeemed", "expired"] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];

type OfferInput = {
  id?: string | number;
  offer_id?: string | number;
  account_id?: string | null;
  issuer?: string;
  merchant?: string;
  headline?: string;
  spend_threshold?: number;
  reward_amount?: number;
  reward_type?: string;
  expires_at?: string | null;
  enrolled?: boolean;
  status?: string;
  source?: string | null;
};

type OfferRow = {
  id: string;
  issuer: string;
  account_id: string | null;
  merchant: string;
  headline: string;
  spend_threshold: number;
  reward_amount: number;
  reward_type: string;
  expires_at: string | null;
  enrolled: boolean;
  status: OfferStatus;
  source: string | null;
  seen_at: string;
};

type Txn = { transaction_id: string; account_id: string; txn_date: string; merchant: string; merchant_raw: string | null; amount: number };

function textOf(txn: Txn) {
  return `${txn.merchant} ${txn.merchant_raw ?? ""}`.toLowerCase();
}

function merchantHit(haystack: string, merchant: string) {
  const needle = merchant.trim().toLowerCase();
  return needle.length > 0 && haystack.toLowerCase().includes(needle);
}

export async function putCardOffers(body: { offers?: unknown } | unknown[]) {
  const offers = (Array.isArray(body) ? body : body.offers) as OfferInput[] | undefined;
  if (!Array.isArray(offers)) throw badRequest("Send offers: [...]");
  const rows = offers.map((offer, index) => {
    const id = String(offer.id ?? offer.offer_id ?? "");
    const issuer = String(offer.issuer ?? "").trim();
    if (!id || !issuer) throw badRequest(`Offer ${index + 1} needs an id and an issuer`);
    const status = (offer.status ?? (offer.enrolled ? "added" : "available")) as OfferStatus;
    if (!OFFER_STATUSES.includes(status)) throw badRequest(`Unknown offer status: ${offer.status}`);
    return {
      id,
      issuer,
      account_id: offer.account_id ?? null,
      merchant: String(offer.merchant ?? "").trim() || "Unknown merchant",
      headline: String(offer.headline ?? offer.merchant ?? id),
      spend_threshold: Number(offer.spend_threshold ?? 0) || 0,
      reward_amount: Number(offer.reward_amount ?? 0) || 0,
      reward_type: String(offer.reward_type ?? "statement_credit"),
      expires_at: offer.expires_at ? String(offer.expires_at).slice(0, 10) : null,
      enrolled: Boolean(offer.enrolled) || status === "added" || status === "redeemed",
      status,
      source: offer.source ?? null,
    };
  });

  await withTx(async (q) => {
    const issuers = [...new Set(rows.map((row) => row.issuer))];
    for (const issuer of issuers) {
      const keep = rows.filter((row) => row.issuer === issuer).map((row) => row.id);
      await q(
        `update card_offers set status = 'expired'
         where issuer = $1 and status in ('available', 'added') and not (id = any($2::text[]))`,
        [issuer, keep],
      );
    }
    for (const row of rows) {
      await q(
        `insert into card_offers (id, issuer, account_id, merchant, headline, spend_threshold, reward_amount, reward_type, expires_at, enrolled, status, source, seen_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, now())
         on conflict (issuer, id) do update set account_id = excluded.account_id, merchant = excluded.merchant, headline = excluded.headline,
           spend_threshold = excluded.spend_threshold, reward_amount = excluded.reward_amount, reward_type = excluded.reward_type,
           expires_at = excluded.expires_at, enrolled = excluded.enrolled, status = excluded.status, source = excluded.source, seen_at = now()`,
        [row.id, row.issuer, row.account_id, row.merchant, row.headline, row.spend_threshold, row.reward_amount, row.reward_type, row.expires_at, row.enrolled, row.status, row.source],
      );
    }
  });
  return { stored_offers: rows.length };
}

async function markRedeemed() {
  const today = await getToday();
  const offers = await sql<OfferRow>("select * from card_offers where status in ('available', 'added')");
  if (!offers.length) return;
  const txns = await sql<Txn>(
    `select transaction_id, account_id, txn_date, merchant, merchant_raw, amount
     from transactions where not excluded and txn_date >= $1 and txn_date <= $2`,
    [addDays(today, -120), today],
  );
  for (const offer of offers) {
    const credits = txns.filter((txn) => txn.amount > 0 && (!offer.account_id || txn.account_id === offer.account_id));
    const descriptorHit = credits.some((txn) => {
      const text = textOf(txn);
      return (text.includes("amex offer") || text.includes("chase offer")) && merchantHit(text, offer.merchant);
    });
    const charges = txns.filter((txn) => txn.amount < 0 && merchantHit(textOf(txn), offer.merchant) && (!offer.account_id || txn.account_id === offer.account_id));
    const amountHit = charges.some((charge) => {
      if (offer.spend_threshold > 0 && Math.abs(charge.amount) + 0.001 < offer.spend_threshold) return false;
      return credits.some((credit) => Math.abs(Math.abs(credit.amount) - offer.reward_amount) < 0.01 && diffDays(charge.txn_date, credit.txn_date) >= 0 && diffDays(charge.txn_date, credit.txn_date) <= 10);
    });
    if (descriptorHit || amountHit) {
      await sql("update card_offers set status = 'redeemed', enrolled = true where issuer = $1 and id = $2", [offer.issuer, offer.id]);
    }
  }
  await sql("update card_offers set status = 'expired' where status in ('available', 'added') and expires_at is not null and expires_at < $1", [today]);
}

export async function listCardOffers(status?: string) {
  if (status && !OFFER_STATUSES.includes(status as OfferStatus)) throw badRequest(`Unknown offer status: ${status}`);
  await markRedeemed();
  const today = await getToday();
  const rows = await sql<OfferRow>(
    status ? "select * from card_offers where status = $1 order by expires_at nulls last, reward_amount desc" : "select * from card_offers order by expires_at nulls last, reward_amount desc",
    status ? [status] : [],
  );
  const since = addDays(today, -90);
  const spend = await sql<{ merchant: string; merchant_raw: string | null; amount: number }>(
    "select merchant, merchant_raw, amount from transactions where not excluded and amount < 0 and txn_date >= $1 and txn_date <= $2",
    [since, today],
  );
  const items = rows.map((offer) => {
    const matchedSpend = round2(spend.filter((txn) => merchantHit(`${txn.merchant} ${txn.merchant_raw ?? ""}`, offer.merchant)).reduce((sum, txn) => sum + Math.abs(txn.amount), 0));
    const daysLeft = offer.expires_at ? diffDays(today, offer.expires_at) : null;
    return {
      ...offer,
      spend_threshold: Number(offer.spend_threshold),
      reward_amount: Number(offer.reward_amount),
      matched_spend_90d: matchedSpend,
      already_spends: matchedSpend > 0,
      expected_value: matchedSpend > 0 ? Number(offer.reward_amount) : 0,
      days_left: daysLeft,
      expiring_soon: daysLeft != null && daysLeft >= 0 && daysLeft <= 14 && offer.status !== "redeemed" && offer.status !== "expired",
    };
  });
  const highlighted = items
    .filter((offer) => offer.already_spends && (offer.status === "available" || offer.status === "added"))
    .sort((a, b) => b.expected_value - a.expected_value || (a.expires_at ?? "9999").localeCompare(b.expires_at ?? "9999"));
  return { items, highlighted };
}

export async function patchCardOffer(id: string, input: { enrolled?: boolean; status?: string; account_id?: string | null }) {
  const [offer] = await sql<OfferRow>("select * from card_offers where id = $1 order by seen_at desc limit 1", [id]);
  if (!offer) throw notFound("Card offer");
  if (input.status && !OFFER_STATUSES.includes(input.status as OfferStatus)) throw badRequest(`Unknown offer status: ${input.status}`);
  const status = (input.status ?? (input.enrolled ? "added" : offer.status)) as OfferStatus;
  await sql(
    `update card_offers set enrolled = coalesce($3, enrolled), status = $4, account_id = coalesce($5, account_id)
     where issuer = $1 and id = $2`,
    [offer.issuer, offer.id, input.enrolled ?? null, status, input.account_id ?? null],
  );
  const data = await listCardOffers();
  return data.items.find((item) => item.id === id && item.issuer === offer.issuer);
}
