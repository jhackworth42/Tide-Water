import { addDays, addMonths, diffDays, monthEnd } from "@/lib/dates";
import { sql, withTx } from "./db";
import { badRequest, notFound } from "./errors";
import { getToday, round2 } from "./settings";
import { listRecurrings } from "./recurring";

export const BENEFIT_PERIODS = ["monthly", "quarterly", "semiannual", "annual", "account_year", "every_4_years", "one_time", "per_purchase", "always"] as const;
export type BenefitPeriod = (typeof BENEFIT_PERIODS)[number];
export type BenefitStatus = "used" | "partially_used" | "unused" | "unknown";

type CatalogBenefit = {
  id?: string;
  benefit_id?: string;
  name?: string;
  amount?: number;
  period?: string;
  period_amount?: number;
  eligible_merchants?: string[];
  enrollment_required?: boolean;
  credit_descriptor_patterns?: string[];
  merchant_patterns?: string[];
  reset?: string | null;
  notes?: string | null;
  source_url?: string | null;
  uncertain?: boolean;
  in_app_only?: boolean;
  kind?: string;
  how_to_use?: string | null;
  howToUse?: string | null;
  detectable?: string | null;
  [key: string]: unknown;
};

export const BENEFIT_KINDS = ["credit", "perk", "protection", "status", "earn_rate", "lounge", "insurance"] as const;
export type BenefitKind = (typeof BENEFIT_KINDS)[number];
export const MANUAL_STATUSES = ["used", "active", "unused", "unknown", "na"] as const;
export type ManualStatus = (typeof MANUAL_STATUSES)[number];
export type CheckIcon = "used" | "unused" | "unknown" | "na";

type CatalogCard = {
  account_id?: string;
  name?: string | null;
  mask?: string | number | null;
  product?: string | null;
  annual_fee?: number | string | null;
  benefits?: CatalogBenefit[] | null;
  earn_rates?: unknown;
};

type BenefitRow = {
  benefit_id: string;
  account_id: string;
  name: string;
  amount: number;
  period: BenefitPeriod;
  period_amount: number;
  eligible_merchants: string[];
  enrollment_required: boolean;
  credit_descriptor_patterns: string[];
  merchant_patterns: string[];
  reset: string | null;
  notes: string | null;
  source_url: string | null;
  uncertain: boolean;
  in_app_only: boolean;
  original_period: string | null;
  kind: string;
  how_to_use: string | null;
  detectable: string | null;
  extras: Record<string, unknown> | null;
  manual_used: number | null;
  snoozed_until: string | null;
  dont_care: boolean;
};

type Txn = {
  transaction_id: string;
  account_id: string;
  txn_date: string;
  merchant: string;
  merchant_raw: string | null;
  amount: number;
};

const PERIODS_PER_YEAR: Record<BenefitPeriod, number> = {
  monthly: 12, quarterly: 4, semiannual: 2, annual: 1, account_year: 1, every_4_years: 0, one_time: 0, per_purchase: 0, always: 0,
};

const SIDE_PERIODS = new Set(["every_4_years", "one_time", "per_purchase", "always"]);
const KNOWN_FIELDS = new Set(["id", "benefit_id", "name", "amount", "period", "period_amount", "eligible_merchants", "enrollment_required", "credit_descriptor_patterns", "merchant_patterns", "reset", "notes", "source_url", "uncertain", "in_app_only", "inAppOnly", "in_app", "kind", "how_to_use", "howToUse", "detectable"]);
const OTHER_TEXT = /\b(ended|conditional|uncertain)\b|original period:\s*(one_time|every_4_years|per_purchase)|apple\s*(tv\+?|music)/i;

function asList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

function cleanPattern(pattern: string) {
  return pattern.replace(/\(\?i\)/g, "");
}

function compile(patterns: string[]) {
  return patterns.map(cleanPattern).filter(Boolean).map((pattern) => {
    try {
      return new RegExp(pattern, "i");
    } catch {
      throw badRequest(`Invalid regex: ${pattern}`);
    }
  });
}

function flag(value: unknown) {
  return value === true || value === "true" || value === 1 || value === "1";
}

function otherPerk(benefit: Pick<BenefitRow, "name" | "notes" | "period" | "original_period" | "uncertain" | "dont_care">) {
  if (benefit.dont_care || benefit.uncertain) return true;
  if (SIDE_PERIODS.has(benefit.period) || SIDE_PERIODS.has(benefit.original_period ?? "")) return true;
  return OTHER_TEXT.test(`${benefit.name} ${benefit.notes ?? ""}`);
}

function txnText(txn: Txn) {
  return `${txn.merchant} ${txn.merchant_raw ?? ""}`;
}

function matches(patterns: RegExp[], txn: Txn) {
  return patterns.some((pattern) => pattern.test(txnText(txn)));
}

function nameKey(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function sameMerchant(a: Txn, b: Txn) {
  const left = nameKey(a.merchant);
  const right = nameKey(b.merchant);
  return left.length > 2 && right.length > 2 && (left.includes(right) || right.includes(left));
}

function descriptorHit(benefit: BenefitRow, txn: Txn) {
  const patterns = compile(asList(benefit.credit_descriptor_patterns));
  if (matches(patterns, txn)) return patterns.reduce((best, pattern) => pattern.test(txnText(txn)) ? Math.max(best, pattern.source.length) : best, 0);
  const key = nameKey(benefit.name);
  const text = txnText(txn).toLowerCase();
  if (key.length >= 4 && text.includes(key) && /\bcredit\b/.test(text)) return key.length;
  return 0;
}

function walmartBenefit(benefit: BenefitRow) {
  return /walmart/i.test(`${benefit.name} ${asList(benefit.merchant_patterns).join(" ")}`);
}

function membershipPrice(benefit: BenefitRow, amount: number) {
  const catalog = benefit.period_amount || benefit.amount || 0;
  return [12.95, 14.31, catalog].some((price) => price > 0 && Math.abs(price - amount) < 0.02)
    || (catalog > 0 && amount >= catalog && amount <= Math.max(catalog * 1.25, catalog + 3));
}

function walmartPair(benefit: BenefitRow, charge: Txn, credit: Txn) {
  return walmartBenefit(benefit) && /^walmart\b/i.test(charge.merchant) && /^walmart\b/i.test(credit.merchant) && membershipPrice(benefit, Math.abs(charge.amount));
}

function eligibleCharge(benefit: BenefitRow, charge: Txn, merchantPatterns: RegExp[]) {
  if (matches(merchantPatterns, charge)) return true;
  return walmartBenefit(benefit) && /^walmart\b/i.test(charge.merchant) && membershipPrice(benefit, Math.abs(charge.amount));
}

function attributionDate(benefit: BenefitRow, credit: Txn, charges: Txn[], merchantPatterns: RegExp[]) {
  const candidates = charges.filter((charge) =>
    eligibleCharge(benefit, charge, merchantPatterns)
    && diffDays(charge.txn_date, credit.txn_date) >= 0
    && diffDays(charge.txn_date, credit.txn_date) <= 14,
  );
  candidates.sort((a, b) => Math.abs(Math.abs(a.amount) - Math.abs(credit.amount)) - Math.abs(Math.abs(b.amount) - Math.abs(credit.amount)) || b.txn_date.localeCompare(a.txn_date));
  return candidates[0]?.txn_date ?? credit.txn_date;
}

function assignCredits(cardBenefits: BenefitRow[], txns: Txn[], accountId: string) {
  const credits = txns.filter((txn) => txn.account_id === accountId && txn.amount > 0);
  const charges = txns.filter((txn) => txn.account_id === accountId && txn.amount < 0);
  const claims = new Map<string, { benefit: BenefitRow; score: number }[]>();
  for (const benefit of cardBenefits) {
    const merchantPatterns = compile(asList(benefit.merchant_patterns));
    for (const credit of credits) {
      const score = descriptorHit(benefit, credit);
      if (score > 0) claims.set(credit.transaction_id, [...(claims.get(credit.transaction_id) ?? []), { benefit, score: score + 100 }]);
      if (benefit.period !== "monthly") continue;
      const paired = charges.some((charge) =>
        eligibleCharge(benefit, charge, merchantPatterns)
        && Math.abs(Math.abs(charge.amount) - Math.abs(credit.amount)) < 0.01
        && Math.abs(diffDays(charge.txn_date, credit.txn_date)) <= 3
        && (sameMerchant(charge, credit) || matches(merchantPatterns, credit) || walmartPair(benefit, charge, credit)),
      );
      if (paired) claims.set(credit.transaction_id, [...(claims.get(credit.transaction_id) ?? []), { benefit, score: 50 }]);
    }
  }
  const assigned = new Map<string, Txn[]>();
  for (const credit of credits) {
    const options = claims.get(credit.transaction_id) ?? [];
    if (!options.length) continue;
    options.sort((a, b) => b.score - a.score || a.benefit.benefit_id.localeCompare(b.benefit.benefit_id));
    const winner = options[0].benefit.benefit_id;
    assigned.set(winner, [...(assigned.get(winner) ?? []), credit]);
  }
  return assigned;
}

function anniversary(reset: string | null, year: number) {
  if (!reset) return `${year}-01-01`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(reset)) return `${year}-${reset.slice(5)}`;
  if (/^\d{2}-\d{2}$/.test(reset)) return `${year}-${reset}`;
  return `${year}-01-01`;
}

export function benefitPeriods(period: BenefitPeriod, year: number, reset: string | null) {
  if (period === "monthly") {
    return Array.from({ length: 12 }, (_, i) => {
      const start = `${year}-${String(i + 1).padStart(2, "0")}-01`;
      return { start, end: monthEnd(start) };
    });
  }
  if (period === "quarterly") {
    return [0, 3, 6, 9].map((month) => {
      const start = `${year}-${String(month + 1).padStart(2, "0")}-01`;
      return { start, end: addDays(addMonths(start, 3), -1) };
    });
  }
  if (period === "semiannual") {
    return [
      { start: `${year}-01-01`, end: `${year}-06-30` },
      { start: `${year}-07-01`, end: `${year}-12-31` },
    ];
  }
  if (period === "annual" || period === "one_time" || period === "per_purchase" || period === "always") return [{ start: `${year}-01-01`, end: `${year}-12-31` }];
  if (period === "every_4_years") {
    const anchor = anniversary(reset, year);
    const anchorYear = /^\d{4}-\d{2}-\d{2}$/.test(reset ?? "") ? Number((reset ?? "").slice(0, 4)) : year;
    const startYear = anchorYear + Math.floor((year - anchorYear) / 4) * 4;
    const start = `${startYear}${anchor.slice(4)}`;
    return [{ start, end: addDays(addMonths(start, 48), -1) }];
  }
  const start = anniversary(reset, year);
  const end = addDays(addMonths(start, 12), -1);
  const previousStart = anniversary(reset, year - 1);
  const previousEnd = addDays(start, -1);
  return previousEnd >= `${year}-01-01` ? [{ start: previousStart, end: previousEnd }, { start, end }] : [{ start, end }];
}

function statusOf(used: number, available: number, unknown: boolean): BenefitStatus {
  if (unknown) return "unknown";
  if (available > 0 && used >= available) return "used";
  if (used > 0) return "partially_used";
  return "unused";
}

function annualValue(benefit: Pick<BenefitRow, "amount" | "period" | "period_amount">) {
  if (SIDE_PERIODS.has(benefit.period)) return 0;
  const fromPeriods = round2(benefit.period_amount * PERIODS_PER_YEAR[benefit.period]);
  return benefit.amount > fromPeriods ? benefit.amount : fromPeriods || benefit.amount;
}

export async function putCardBenefitCatalog(body: { cards?: CatalogCard[] | null }) {
  if (!Array.isArray(body.cards)) throw badRequest("Send cards: [...]");
  const cards = body.cards.map((card) => {
    if (!card.account_id) throw badRequest("Each card needs an account_id");
    const benefits = (card.benefits ?? []).map((benefit, index) => {
      const period = (benefit.period ?? "annual") as BenefitPeriod;
      if (!BENEFIT_PERIODS.includes(period)) throw badRequest(`Unknown period: ${benefit.period}`);
      const credit = asList(benefit.credit_descriptor_patterns).map(cleanPattern).filter(Boolean);
      const merchants = asList(benefit.merchant_patterns).map(cleanPattern).filter(Boolean);
      compile(credit);
      compile(merchants);
      const id = String(benefit.id ?? benefit.benefit_id ?? `${card.account_id}-${index + 1}`);
      const amount = Number(benefit.amount ?? 0);
      const divisor = PERIODS_PER_YEAR[period] || 1;
      const periodAmount = Number(benefit.period_amount ?? (divisor === 1 ? amount : amount / divisor));
      const raw = benefit as CatalogBenefit & { inAppOnly?: unknown; in_app?: unknown };
      const kind = String(benefit.kind ?? "credit").trim().toLowerCase().replace(/\s+/g, "_") || "credit";
      const detectable = String(benefit.detectable ?? (flag(raw.in_app_only) || flag(raw.inAppOnly) || flag(raw.in_app) ? "in_app" : kind === "credit" ? "statement" : "none"));
      const extras = Object.fromEntries(Object.entries(benefit).filter(([key]) => !KNOWN_FIELDS.has(key)));
      return {
        benefit_id: id,
        name: String(benefit.name ?? id),
        amount,
        period,
        original_period: String(benefit.period ?? period),
        period_amount: round2(periodAmount || 0),
        eligible_merchants: asList(benefit.eligible_merchants),
        enrollment_required: flag(benefit.enrollment_required),
        credit_descriptor_patterns: credit,
        merchant_patterns: merchants,
        reset: benefit.reset ?? null,
        notes: benefit.notes ?? null,
        source_url: benefit.source_url ?? null,
        uncertain: flag(benefit.uncertain),
        in_app_only: flag(raw.in_app_only) || flag(raw.inAppOnly) || flag(raw.in_app),
        kind,
        how_to_use: benefit.how_to_use ?? benefit.howToUse ?? benefit.notes ?? null,
        detectable,
        extras,
      };
    });
    return {
      account_id: card.account_id,
      name: card.name ?? null,
      mask: card.mask == null ? null : String(card.mask),
      product: card.product ?? null,
      annual_fee: Number(card.annual_fee ?? 0) || 0,
      earn_rates: Array.isArray(card.earn_rates) ? card.earn_rates : card.earn_rates ? [card.earn_rates] : [],
      benefits,
    };
  });

  await withTx(async (q) => {
    const keepCards = cards.map((c) => c.account_id);
    const keepBenefits = cards.flatMap((c) => c.benefits.map((b) => b.benefit_id));
    if (keepCards.length) {
      await q("delete from card_benefit_catalog where not (account_id = any($1::varchar[]))", [keepCards]);
    } else {
      await q("delete from card_benefit_catalog");
    }
    if (keepBenefits.length) {
      await q("delete from card_benefits where not (benefit_id = any($1::text[]))", [keepBenefits]);
    } else {
      await q("delete from card_benefits");
    }
    for (const card of cards) {
      await q(
        `insert into card_benefit_catalog (account_id, name, mask, product, annual_fee, earn_rates, updated_at)
         values ($1, $2, $3, $4, $5, $6::jsonb, now())
         on conflict (account_id) do update set name = excluded.name, mask = excluded.mask, product = excluded.product,
           annual_fee = excluded.annual_fee, earn_rates = excluded.earn_rates, updated_at = now()`,
        [card.account_id, card.name, card.mask, card.product, card.annual_fee, JSON.stringify(card.earn_rates)],
      );
      for (const benefit of card.benefits) {
        await q(
          `insert into card_benefits (benefit_id, account_id, name, amount, period, period_amount, eligible_merchants,
             enrollment_required, credit_descriptor_patterns, merchant_patterns, reset, notes, source_url, uncertain, in_app_only, original_period, kind, how_to_use, detectable, extras)
           values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9::jsonb,$10::jsonb,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb)
           on conflict (benefit_id) do update set account_id = excluded.account_id, name = excluded.name, amount = excluded.amount,
             period = excluded.period, period_amount = excluded.period_amount, eligible_merchants = excluded.eligible_merchants,
             enrollment_required = excluded.enrollment_required, credit_descriptor_patterns = excluded.credit_descriptor_patterns,
             merchant_patterns = excluded.merchant_patterns, reset = excluded.reset, notes = excluded.notes,
             source_url = excluded.source_url, uncertain = excluded.uncertain, in_app_only = excluded.in_app_only,
             original_period = excluded.original_period, kind = excluded.kind, how_to_use = excluded.how_to_use,
             detectable = excluded.detectable, extras = excluded.extras`,
          [benefit.benefit_id, card.account_id, benefit.name, benefit.amount, benefit.period, benefit.period_amount,
            JSON.stringify(benefit.eligible_merchants), benefit.enrollment_required, JSON.stringify(benefit.credit_descriptor_patterns),
            JSON.stringify(benefit.merchant_patterns), benefit.reset, benefit.notes, benefit.source_url, benefit.uncertain, benefit.in_app_only,
            benefit.original_period, benefit.kind, benefit.how_to_use, benefit.detectable, JSON.stringify(benefit.extras)],
        );
      }
    }
  });
  return { stored_cards: cards.length, stored_benefits: cards.reduce((s, c) => s + c.benefits.length, 0) };
}

async function loadBenefits() {
  return sql<BenefitRow>(
    `select b.benefit_id, b.account_id, b.name, b.amount, b.period, b.period_amount, b.eligible_merchants,
       b.enrollment_required, b.credit_descriptor_patterns, b.merchant_patterns, b.reset, b.notes, b.source_url,
       b.uncertain, b.in_app_only, b.original_period, b.kind, b.how_to_use, b.detectable, b.extras, s.manual_used, s.snoozed_until, coalesce(s.dont_care, false) as dont_care
     from card_benefits b left join card_benefit_state s on s.benefit_id = b.benefit_id
     order by b.account_id, b.name`,
  );
}

const CSR_SOURCE = "https://creditcards.chase.com/rewards-credit-cards/sapphire/reserve";

/** Attach the Sapphire Reserve catalog to the Chase card already in accounts. Does not replace other cards. */
export async function ensureCsrCatalog() {
  const cards = await sql<{ account_id: string; last4: string | null; name: string }>(
    `select a.account_id, a.last4, coalesce(p.nickname, a.account_name, a.institution, a.account_id) as name
     from accounts a left join account_profiles p on p.account_id = a.account_id
     where lower(coalesce(a.institution, '') || ' ' || coalesce(a.account_name, '') || ' ' || coalesce(p.nickname, '')) like '%sapphire%'
        or lower(coalesce(a.account_name, '') || ' ' || coalesce(p.nickname, '')) like '%reserve%'`,
  );
  const card = cards.find((row) => /sapphire|reserve/i.test(row.name)) ?? cards[0];
  if (!card) return;
  const [existing] = await sql("select account_id from card_benefit_catalog where account_id = $1", [card.account_id]);
  if (existing) return;
  await sql(
    `insert into card_benefit_catalog (account_id, name, mask, product, annual_fee)
     values ($1, $2, $3, 'Chase Sapphire Reserve', 795)`,
    [card.account_id, card.name, card.last4],
  );
  const benefits: [string, string, number, string, number, string, string[], boolean, string | null][] = [
    ["travel", "Travel credit", 300, "account_year", 300, "statement", ["travel credit", "sapphire travel"], false, "Resets on the account anniversary. The anniversary date is not stored, so the calendar year is used until it is."],
    ["edit", "The Edit hotel credit", 500, "annual", 500, "statement", ["the edit", "edit hotel"], false, "Up to $250 per prepaid stay, two stays a year, two-night minimum. Calendar year."],
    ["edit-2026", "2026 Chase Travel hotel credit", 250, "one_time", 250, "statement", [], true, "Reported by The Points Guy for 2026 only. Not listed on the Chase page checked for this catalog."],
    ["dining", "Sapphire Reserve Exclusive Tables", 300, "semiannual", 150, "statement", ["exclusive tables", "opentable"], false, null],
    ["stubhub", "StubHub and viagogo", 300, "semiannual", 150, "statement", ["stubhub", "viagogo"], false, "Activation required. Through Dec 31, 2027."],
    ["apple", "Apple TV and Apple Music", 324, "annual", 324, "none", ["apple tv", "apple music"], false, "Complimentary subscriptions after activation, through June 22, 2027."],
    ["lyft", "Lyft", 120, "monthly", 10, "in_app", ["lyft"], false, "Up to $10 in monthly in-app credit through Sep 30, 2027."],
    ["peloton", "Peloton", 120, "monthly", 10, "statement", ["peloton"], false, "Up to $10 a month through Dec 31, 2027. Activation required."],
    ["doordash", "DoorDash promos", 420, "monthly", 35, "in_app", ["doordash"], false, "One $15 restaurant promo and two $10 non-restaurant promos each month, through Dec 31, 2029."],
    ["dashpass", "DashPass", 120, "annual", 120, "none", ["dashpass"], false, "Complimentary membership after activation."],
    ["global-entry", "Global Entry, TSA PreCheck, or NEXUS", 120, "every_4_years", 120, "statement", ["global entry", "tsa precheck", "tsa pre", "nexus"], false, "One credit every four years."],
    ["ihg", "IHG One Rewards Platinum Elite", 0, "annual", 0, "none", [], false, "Through Dec 31, 2027."],
    ["lounge", "Sapphire Lounge and Priority Pass", 0, "annual", 0, "none", [], false, null],
    ["spend-southwest", "Southwest credit after $75,000 spend", 500, "annual", 500, "statement", ["southwest"], true, "Requires $75,000 calendar-year spend. Confirm before counting it."],
    ["spend-shops", "Shops at Chase credit after $75,000 spend", 250, "annual", 250, "statement", ["shops at chase"], true, "Requires $75,000 calendar-year spend. Confirm before counting it."],
  ];
  for (const [id, name, amount, period, periodAmount, detectable, patterns, uncertain, notes] of benefits) {
    await sql(
      `insert into card_benefits (benefit_id, account_id, name, amount, period, period_amount, credit_descriptor_patterns, merchant_patterns, notes, source_url, uncertain, in_app_only, original_period, kind, how_to_use, detectable)
       values ($1,$2,$3,$4,$5,$6,$7::jsonb,$7::jsonb,$8,$9,$10,$11,$5,$12,$8,$13)
       on conflict (benefit_id) do nothing`,
      [`csr-${id}`, card.account_id, name, amount, period, periodAmount, JSON.stringify(patterns), notes, CSR_SOURCE, uncertain, detectable === "in_app", amount > 0 ? "credit" : "perk", detectable],
    );
  }
}

export async function getCardBenefits(year?: number) {
  await ensureCsrCatalog();
  const today = await getToday();
  const useYear = year ?? Number(today.slice(0, 4));
  const cards = await sql<{ account_id: string; name: string | null; mask: string | null; product: string | null; annual_fee: number; earn_rates: unknown }>(
    "select account_id, name, mask, product, annual_fee, earn_rates from card_benefit_catalog order by name, account_id",
  );
  const benefits = await loadBenefits();
  const ticks = await sql<{ benefit_id: string; period_start: string; manual_status: ManualStatus }>(
    "select benefit_id, period_start, manual_status from card_benefit_ticks",
  );
  const txns = await sql<Txn>(
    `select transaction_id, account_id, txn_date, merchant, merchant_raw, amount
     from transactions where not excluded and txn_date >= $1 and txn_date <= $2
     order by txn_date, transaction_id`,
    [`${useYear - 1}-01-01`, `${useYear + 1}-12-31`],
  );

  const shaped = cards.map((card) => {
    const cardRows = benefits.filter((b) => b.account_id === card.account_id);
    const assigned = assignCredits(cardRows, txns, card.account_id);
    const cardBenefits = cardRows.map((benefit) => {
      const merchantPatterns = compile(asList(benefit.merchant_patterns));
      const windows = benefitPeriods(benefit.period, useYear, benefit.reset);
      const accountCharges = txns.filter((t) => t.account_id === card.account_id && t.amount < 0);
      const attributed = (assigned.get(benefit.benefit_id) ?? []).map((credit) => ({
        credit,
        date: attributionDate(benefit, credit, accountCharges, merchantPatterns),
      }));
      const buckets = windows.map((window) => attributed.filter((row) => row.date >= window.start && row.date <= window.end));
      for (let i = 0; i < windows.length; i++) {
        const cap = benefit.period_amount || benefit.amount || 0;
        if (cap <= 0) continue;
        let total = round2(buckets[i].reduce((sum, row) => sum + Math.abs(row.credit.amount), 0));
        if (i > 0) {
          const priorCap = benefit.period_amount || benefit.amount || 0;
          let priorTotal = round2(buckets[i - 1].reduce((sum, row) => sum + Math.abs(row.credit.amount), 0));
          const late = buckets[i].filter((row) => row.credit.txn_date > windows[i - 1].end && diffDays(windows[i - 1].end, row.credit.txn_date) <= 7);
          for (const row of late) {
            if (priorTotal >= priorCap) break;
            if (row.date >= windows[i].start && total <= cap) continue;
            buckets[i] = buckets[i].filter((item) => item !== row);
            buckets[i - 1].push(row);
            priorTotal = round2(priorTotal + Math.abs(row.credit.amount));
            total = round2(total - Math.abs(row.credit.amount));
          }
        }
      }
      let carry: { credit: Txn; date: string }[] = [];
      const periods = windows.map((window, index) => {
        const incoming = [...carry, ...buckets[index]];
        carry = [];
        const charges = accountCharges.filter((t) => t.txn_date >= window.start && t.txn_date <= window.end && eligibleCharge(benefit, t, merchantPatterns));
        const catalogAvailable = benefit.period_amount || benefit.amount || 0;
        const nearCatalog = (amount: number) => catalogAvailable <= 0 || (amount > catalogAvailable && amount <= Math.max(catalogAvailable * 1.25, catalogAvailable + 3));
        const chargeCap = benefit.period === "monthly" ? charges.reduce((max, t) => nearCatalog(Math.abs(t.amount)) ? Math.max(max, Math.abs(t.amount)) : max, 0) : 0;
        const creditCap = benefit.period === "monthly" ? incoming.reduce((max, row) => Math.max(max, Math.abs(row.credit.amount)), 0) : 0;
        const available = round2(Math.max(catalogAvailable, chargeCap, creditCap > catalogAvailable && nearCatalog(creditCap) ? creditCap : 0));
        const kept: typeof incoming = [];
        let matched = 0;
        for (const row of incoming) {
          const amount = Math.abs(row.credit.amount);
          if (available > 0 && matched + amount > available + 0.001 && index < windows.length - 1) carry.push(row);
          else {
            kept.push(row);
            matched = round2(matched + amount);
          }
        }
        if (carry.length && index === windows.length - 1) {
          kept.push(...carry);
          matched = round2(matched + carry.reduce((sum, row) => sum + Math.abs(row.credit.amount), 0));
          carry = [];
        }
        const credits = kept.map((row) => row.credit);
        const current = today >= window.start && today <= window.end;
        const tick = ticks.find((row) => row.benefit_id === benefit.benefit_id && row.period_start === window.start);
        const manualUsed = tick?.manual_status === "used" || tick?.manual_status === "active";
        const used = round2(manualUsed ? Math.max(available, matched) : current && benefit.manual_used != null ? Math.max(matched, benefit.manual_used) : matched);
        const last = credits[credits.length - 1] ?? null;
        const detected = statusOf(used, available, (benefit.in_app_only || benefit.detectable === "in_app" || benefit.detectable === "none" || benefit.kind !== "credit") && !manualUsed);
        const status = tick?.manual_status === "unused" ? "unused" : tick?.manual_status === "unknown" ? "unknown" : manualUsed ? "used" : detected;
        return {
          start: window.start,
          end: window.end,
          used,
          available,
          remaining: round2(Math.max(0, available - used)),
          status,
          manual_status: tick?.manual_status ?? null,
          days_left: today < window.start ? diffDays(today, window.end) : Math.max(0, diffDays(today, window.end)),
          last_credit: last ? { transaction_id: last.transaction_id, date: last.txn_date, amount: Math.abs(last.amount), merchant: last.merchant } : null,
          matched_transaction_ids: credits.map((t) => t.transaction_id),
          charges: charges.map((t) => ({ transaction_id: t.transaction_id, date: t.txn_date, amount: Math.abs(t.amount), merchant: t.merchant })),
        };
      });
      const current = periods.find((p) => today >= p.start && today <= p.end) ?? periods[periods.length - 1];
      const usedYtd = round2(periods.filter((p) => p.start <= today || useYear < Number(today.slice(0, 4))).reduce((s, p) => s + p.used, 0));
      const other = otherPerk(benefit) || benefit.kind !== "credit";
      const tick = current ? ticks.find((row) => row.benefit_id === benefit.benefit_id && row.period_start === current.start) : undefined;
      const check = checkIcon(benefit, current?.status ?? "unused", tick?.manual_status ?? null);
      return {
        benefit_id: benefit.benefit_id,
        name: benefit.name,
        amount: benefit.amount,
        period: benefit.period,
        original_period: benefit.original_period ?? benefit.period,
        kind: benefit.kind ?? "credit",
        how_to_use: benefit.how_to_use ?? benefit.notes,
        detectable: benefit.detectable ?? (benefit.in_app_only ? "in_app" : benefit.kind === "credit" ? "statement" : "none"),
        extras: benefit.extras ?? {},
        cadence: cadenceOf(benefit),
        check,
        manual_status: tick?.manual_status ?? null,
        period_amount: benefit.period_amount,
        annual_value: other ? 0 : annualValue(benefit),
        eligible_merchants: asList(benefit.eligible_merchants),
        enrollment_required: benefit.enrollment_required,
        notes: benefit.notes,
        source_url: benefit.source_url,
        uncertain: benefit.uncertain,
        in_app_only: benefit.in_app_only,
        dont_care: Boolean(benefit.dont_care),
        other_perk: other,
        snoozed_until: benefit.snoozed_until,
        used: current?.used ?? 0,
        available: current?.available ?? 0,
        status: tick?.manual_status === "used" || tick?.manual_status === "active" ? "used" : (benefit.in_app_only || benefit.detectable === "in_app" || benefit.detectable === "none" || benefit.kind !== "credit") && !tick ? "unknown" : (current?.status ?? "unused"),
        used_ytd: usedYtd,
        current,
        periods,
      };
    });
    const counted = cardBenefits.filter((b) => !b.other_perk);
    const annualCredit = round2(counted.reduce((s, b) => s + b.annual_value, 0));
    const usedYtd = round2(counted.reduce((s, b) => s + b.used_ytd, 0));
    const monthly = cardBenefits.filter((b) => b.kind === "credit" && b.period === "monthly" && !b.dont_care && !b.in_app_only);
    const checklist = (["Monthly", "Quarterly", "Semiannual", "Annual", "Always-on"] as const).map((group) => ({
      group,
      items: cardBenefits.filter((b) => b.cadence === group),
    })).filter((group) => group.items.length > 0);
    return {
      account_id: card.account_id,
      name: card.name,
      mask: card.mask,
      product: card.product,
      annual_fee: Number(card.annual_fee),
      earn_rates: card.earn_rates,
      annual_credit_value: annualCredit,
      used_ytd: usedYtd,
      net_of_fee: round2(annualCredit - Number(card.annual_fee)),
      benefits: cardBenefits,
      checklist,
      this_month: {
        captured: monthly.filter((b) => b.status === "used").length,
        total: monthly.length,
      },
    };
  });

  const expiring = shaped.flatMap((card) => card.benefits.flatMap((benefit) => {
    if (benefit.other_perk || benefit.dont_care || benefit.in_app_only || !benefit.current) return [];
    if (benefit.snoozed_until && benefit.snoozed_until >= today) return [];
    if (benefit.current.days_left > 30 || benefit.current.remaining <= 0) return [];
    if (benefit.current.status === "used" || benefit.current.status === "unknown") return [];
    return [{
      account_id: card.account_id,
      card_name: card.name,
      benefit_id: benefit.benefit_id,
      name: benefit.name,
      remaining: benefit.current.remaining,
      days_left: benefit.current.days_left,
      period_end: benefit.current.end,
    }];
  })).sort((a, b) => b.remaining - a.remaining || a.days_left - b.days_left);

  const recurring = (await listRecurrings("active")).items.filter((i) => i.item_type !== "income");
  const routing = [];
  for (const series of recurring) {
    const text = `${series.name} ${series.merchant_match ?? ""}`;
    for (const card of shaped) {
      if (card.account_id === series.account_id) continue;
      for (const benefit of card.benefits) {
        if (benefit.dont_care || benefit.other_perk) continue;
        const patterns = compile(benefits.find((b) => b.benefit_id === benefit.benefit_id)?.merchant_patterns ?? []);
        if (!patterns.some((pattern) => pattern.test(text))) continue;
        routing.push({
          recurring_id: series.recurring_id,
          series_name: series.name,
          charged_account_id: series.account_id,
          charged_account_name: series.account_name,
          better_account_id: card.account_id,
          better_card_name: card.name,
          benefit_id: benefit.benefit_id,
          benefit_name: benefit.name,
          recoverable_annual: round2(Math.min(series.annual_amount, benefit.annual_value)),
        });
      }
    }
  }

  const missingCredits = [];
  const seenMissing = new Set<string>();
  for (const benefit of benefits) {
    const detectable = benefit.detectable ?? (benefit.in_app_only ? "in_app" : "statement");
    const shapedBenefit = shaped.flatMap((card) => card.benefits).find((b) => b.benefit_id === benefit.benefit_id);
    if (!shapedBenefit || shapedBenefit.other_perk || shapedBenefit.annual_value <= 0) continue;
    if (benefit.in_app_only || detectable === "in_app" || benefit.dont_care || benefit.kind !== "credit") continue;
    if (detectable !== "statement") continue;
    if (/apple\s*(tv|music)/i.test(benefit.name)) continue;
    const merchantPatterns = compile(asList(benefit.merchant_patterns));
    if (!merchantPatterns.length && !walmartBenefit(benefit)) continue;
    const charges = txns.filter((t) => t.account_id === benefit.account_id && t.amount < 0 && t.txn_date.startsWith(String(useYear)) && eligibleCharge(benefit, t, merchantPatterns));
    for (const charge of charges) {
      const period = shapedBenefit.periods.find((p) => charge.txn_date >= p.start && charge.txn_date <= p.end);
      if (!period || period.status !== "unused" || period.remaining <= 0) continue;
      const credit = txns.find((t) =>
        t.account_id === benefit.account_id
        && t.amount > 0
        && period.matched_transaction_ids.includes(t.transaction_id)
        && Math.abs(diffDays(charge.txn_date, t.txn_date)) <= 10,
      );
      if (credit) continue;
      const key = `${benefit.benefit_id}|${period.start}`;
      if (seenMissing.has(key)) continue;
      seenMissing.add(key);
      missingCredits.push({
        benefit_id: benefit.benefit_id,
        benefit_name: benefit.name,
        account_id: benefit.account_id,
        transaction_id: charge.transaction_id,
        date: charge.txn_date,
        merchant: charge.merchant,
        amount: Math.abs(charge.amount),
        period_start: period.start,
        period_end: period.end,
        charge: { transaction_id: charge.transaction_id, date: charge.txn_date, merchant: charge.merchant, amount: Math.abs(charge.amount) },
        enrollment_required: benefit.enrollment_required,
        reason: benefit.enrollment_required ? "possibly_not_enrolled" : "no_matching_credit",
      });
    }
  }

  return {
    year: useYear,
    cards: shaped,
    expiring,
    routing: routing.sort((a, b) => b.recoverable_annual - a.recoverable_annual),
    missing_credits: missingCredits.sort((a, b) => a.date.localeCompare(b.date)),
    totals: {
      annual_credit_value: round2(shaped.reduce((s, c) => s + c.annual_credit_value, 0)),
      used_ytd: round2(shaped.reduce((s, c) => s + c.used_ytd, 0)),
      annual_fees: round2(shaped.reduce((s, c) => s + c.annual_fee, 0)),
      net_of_fee: round2(shaped.reduce((s, c) => s + c.net_of_fee, 0)),
      monthly_captured: shaped.reduce((s, c) => s + c.this_month.captured, 0),
      monthly_total: shaped.reduce((s, c) => s + c.this_month.total, 0),
    },
  };
}

function cadenceOf(benefit: Pick<BenefitRow, "kind" | "period">) {
  if (benefit.kind !== "credit" || benefit.period === "always") return "Always-on";
  if (benefit.period === "monthly") return "Monthly";
  if (benefit.period === "quarterly") return "Quarterly";
  if (benefit.period === "semiannual") return "Semiannual";
  return "Annual";
}

function checkIcon(benefit: Pick<BenefitRow, "dont_care" | "in_app_only" | "kind">, status: string, manual: ManualStatus | null): CheckIcon {
  if (benefit.dont_care || manual === "na") return "na";
  if (manual === "used" || manual === "active" || status === "used") return "used";
  if (manual === "unknown" || status === "unknown" || benefit.in_app_only) return "unknown";
  if (benefit.kind !== "credit" && !manual) return "unknown";
  return "unused";
}

function periodStartFor(period: string, windows: { start: string; end: string }[]) {
  const key = period.slice(0, 10);
  const hit = windows.find((window) => window.start === key || window.start.startsWith(period.slice(0, 7)) || (key >= window.start && key <= window.end));
  if (!hit) throw badRequest(`No period matches ${period}`);
  return hit.start;
}

export async function patchCardBenefit(id: string, input: {
  manual_used?: number | null;
  snoozed_until?: string | null;
  dont_care?: boolean;
  note?: string | null;
  period?: string;
  manual_status?: string | null;
}) {
  const [benefit] = await sql<BenefitRow>("select benefit_id, period, reset from card_benefits where benefit_id = $1", [id]);
  if (!benefit) throw notFound("Card benefit");
  if (input.manual_status !== undefined) {
    if (!input.period) throw badRequest("Send period with manual_status");
    if (input.manual_status !== null && !MANUAL_STATUSES.includes(input.manual_status as ManualStatus)) throw badRequest(`Unknown manual_status: ${input.manual_status}`);
    const today = await getToday();
    const start = periodStartFor(input.period, benefitPeriods(benefit.period, Number(today.slice(0, 4)), benefit.reset));
    if (input.manual_status === null) await sql("delete from card_benefit_ticks where benefit_id = $1 and period_start = $2", [id, start]);
    else {
      await sql(
        `insert into card_benefit_ticks (benefit_id, period_start, manual_status) values ($1, $2, $3)
         on conflict (benefit_id, period_start) do update set manual_status = excluded.manual_status`,
        [id, start, input.manual_status],
      );
    }
  }
  await sql(
    `insert into card_benefit_state (benefit_id, manual_used, snoozed_until, dont_care, note)
     values ($1, $2, $3, coalesce($4, false), $5)
     on conflict (benefit_id) do update set
       manual_used = case when $6 then $2 else card_benefit_state.manual_used end,
       snoozed_until = case when $7 then $3 else card_benefit_state.snoozed_until end,
       dont_care = case when $8 then coalesce($4, false) else card_benefit_state.dont_care end,
       note = case when $9 then $5 else card_benefit_state.note end`,
    [id, input.manual_used ?? null, input.snoozed_until ?? null, input.dont_care ?? null, input.note ?? null,
      input.manual_used !== undefined, input.snoozed_until !== undefined, input.dont_care !== undefined, input.note !== undefined],
  );
  const year = Number((await getToday()).slice(0, 4));
  const data = await getCardBenefits(year);
  return data.cards.flatMap((c) => c.benefits).find((b) => b.benefit_id === id);
}

