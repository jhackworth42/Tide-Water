import { addDays, addMonths, diffDays, monthEnd } from "@/lib/dates";
import { sql, withTx } from "./db";
import { badRequest, notFound } from "./errors";
import { getToday, round2 } from "./settings";
import { listRecurrings } from "./recurring";

export const BENEFIT_PERIODS = ["monthly", "quarterly", "semiannual", "annual", "account_year"] as const;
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
};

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
  monthly: 12, quarterly: 4, semiannual: 2, annual: 1, account_year: 1,
};

function asList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

function compile(patterns: string[]) {
  return patterns.map((pattern) => {
    try {
      return new RegExp(pattern, "i");
    } catch {
      throw badRequest(`Invalid regex: ${pattern}`);
    }
  });
}

function matches(patterns: RegExp[], txn: Txn) {
  const text = `${txn.merchant} ${txn.merchant_raw ?? ""}`;
  return patterns.some((pattern) => pattern.test(text));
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
  if (period === "annual") return [{ start: `${year}-01-01`, end: `${year}-12-31` }];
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
      const credit = asList(benefit.credit_descriptor_patterns);
      const merchants = asList(benefit.merchant_patterns);
      compile(credit);
      compile(merchants);
      const id = String(benefit.id ?? benefit.benefit_id ?? `${card.account_id}-${index + 1}`);
      const amount = Number(benefit.amount ?? 0);
      const periodAmount = Number(benefit.period_amount ?? (period === "annual" || period === "account_year" ? amount : amount / PERIODS_PER_YEAR[period]));
      return {
        benefit_id: id,
        name: String(benefit.name ?? id),
        amount,
        period,
        period_amount: round2(periodAmount || 0),
        eligible_merchants: asList(benefit.eligible_merchants),
        enrollment_required: Boolean(benefit.enrollment_required),
        credit_descriptor_patterns: credit,
        merchant_patterns: merchants,
        reset: benefit.reset ?? null,
        notes: benefit.notes ?? null,
        source_url: benefit.source_url ?? null,
        uncertain: Boolean(benefit.uncertain),
        in_app_only: Boolean(benefit.in_app_only),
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
             enrollment_required, credit_descriptor_patterns, merchant_patterns, reset, notes, source_url, uncertain, in_app_only)
           values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9::jsonb,$10::jsonb,$11,$12,$13,$14,$15)
           on conflict (benefit_id) do update set account_id = excluded.account_id, name = excluded.name, amount = excluded.amount,
             period = excluded.period, period_amount = excluded.period_amount, eligible_merchants = excluded.eligible_merchants,
             enrollment_required = excluded.enrollment_required, credit_descriptor_patterns = excluded.credit_descriptor_patterns,
             merchant_patterns = excluded.merchant_patterns, reset = excluded.reset, notes = excluded.notes,
             source_url = excluded.source_url, uncertain = excluded.uncertain, in_app_only = excluded.in_app_only`,
          [benefit.benefit_id, card.account_id, benefit.name, benefit.amount, benefit.period, benefit.period_amount,
            JSON.stringify(benefit.eligible_merchants), benefit.enrollment_required, JSON.stringify(benefit.credit_descriptor_patterns),
            JSON.stringify(benefit.merchant_patterns), benefit.reset, benefit.notes, benefit.source_url, benefit.uncertain, benefit.in_app_only],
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
       b.uncertain, b.in_app_only, s.manual_used, s.snoozed_until, coalesce(s.dont_care, false) as dont_care
     from card_benefits b left join card_benefit_state s on s.benefit_id = b.benefit_id
     order by b.account_id, b.name`,
  );
}

export async function getCardBenefits(year?: number) {
  const today = await getToday();
  const useYear = year ?? Number(today.slice(0, 4));
  const cards = await sql<{ account_id: string; name: string | null; mask: string | null; product: string | null; annual_fee: number; earn_rates: unknown }>(
    "select account_id, name, mask, product, annual_fee, earn_rates from card_benefit_catalog order by name, account_id",
  );
  const benefits = await loadBenefits();
  const txns = await sql<Txn>(
    `select transaction_id, account_id, txn_date, merchant, merchant_raw, amount
     from transactions where not excluded and txn_date >= $1 and txn_date <= $2
     order by txn_date, transaction_id`,
    [`${useYear - 1}-01-01`, `${useYear + 1}-12-31`],
  );

  const shaped = cards.map((card) => {
    const cardBenefits = benefits.filter((b) => b.account_id === card.account_id).map((benefit) => {
      const creditPatterns = compile(asList(benefit.credit_descriptor_patterns));
      const merchantPatterns = compile(asList(benefit.merchant_patterns));
      const periods = benefitPeriods(benefit.period, useYear, benefit.reset).map((window) => {
        const credits = txns.filter((t) =>
          t.account_id === card.account_id
          && t.amount > 0
          && t.txn_date >= window.start && t.txn_date <= window.end
          && matches(creditPatterns, t),
        );
        const charges = txns.filter((t) =>
          t.account_id === card.account_id
          && t.amount < 0
          && t.txn_date >= window.start && t.txn_date <= window.end
          && matches(merchantPatterns, t),
        );
        const matched = round2(credits.reduce((s, t) => s + Math.abs(t.amount), 0));
        const current = today >= window.start && today <= window.end;
        const used = round2(Math.min(benefit.period_amount || benefit.amount, current && benefit.manual_used != null ? Math.max(matched, benefit.manual_used) : matched));
        const available = benefit.period_amount || benefit.amount;
        const last = credits[credits.length - 1] ?? null;
        return {
          start: window.start,
          end: window.end,
          used,
          available,
          remaining: round2(Math.max(0, available - used)),
          status: statusOf(used, available, benefit.in_app_only),
          days_left: today < window.start ? diffDays(today, window.end) : Math.max(0, diffDays(today, window.end)),
          last_credit: last ? { transaction_id: last.transaction_id, date: last.txn_date, amount: Math.abs(last.amount), merchant: last.merchant } : null,
          charges: charges.map((t) => ({ transaction_id: t.transaction_id, date: t.txn_date, amount: Math.abs(t.amount), merchant: t.merchant })),
        };
      });
      const current = periods.find((p) => today >= p.start && today <= p.end) ?? periods[periods.length - 1];
      const usedYtd = round2(periods.filter((p) => p.start <= today || useYear < Number(today.slice(0, 4))).reduce((s, p) => s + p.used, 0));
      return {
        benefit_id: benefit.benefit_id,
        name: benefit.name,
        amount: benefit.amount,
        period: benefit.period,
        period_amount: benefit.period_amount,
        annual_value: annualValue(benefit),
        eligible_merchants: asList(benefit.eligible_merchants),
        enrollment_required: benefit.enrollment_required,
        notes: benefit.notes,
        source_url: benefit.source_url,
        uncertain: benefit.uncertain,
        in_app_only: benefit.in_app_only,
        dont_care: Boolean(benefit.dont_care),
        snoozed_until: benefit.snoozed_until,
        used_ytd: usedYtd,
        current,
        periods,
      };
    });
    const annualCredit = round2(cardBenefits.reduce((s, b) => s + b.annual_value, 0));
    const usedYtd = round2(cardBenefits.reduce((s, b) => s + b.used_ytd, 0));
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
    };
  });

  const expiring = shaped.flatMap((card) => card.benefits.flatMap((benefit) => {
    if (benefit.dont_care || benefit.in_app_only || !benefit.current) return [];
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
        if (benefit.dont_care) continue;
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
  for (const benefit of benefits) {
    if (benefit.in_app_only || benefit.dont_care) continue;
    const merchantPatterns = compile(asList(benefit.merchant_patterns));
    const creditPatterns = compile(asList(benefit.credit_descriptor_patterns));
    if (!merchantPatterns.length) continue;
    const charges = txns.filter((t) => t.account_id === benefit.account_id && t.amount < 0 && t.txn_date.startsWith(String(useYear)) && matches(merchantPatterns, t));
    for (const charge of charges) {
      const credit = txns.find((t) =>
        t.account_id === benefit.account_id
        && t.amount > 0
        && matches(creditPatterns, t)
        && diffDays(charge.txn_date, t.txn_date) >= 0
        && diffDays(charge.txn_date, t.txn_date) <= 7,
      );
      if (!credit) {
        missingCredits.push({
          benefit_id: benefit.benefit_id,
          benefit_name: benefit.name,
          account_id: benefit.account_id,
          transaction_id: charge.transaction_id,
          date: charge.txn_date,
          merchant: charge.merchant,
          amount: Math.abs(charge.amount),
          enrollment_required: benefit.enrollment_required,
          reason: benefit.enrollment_required ? "possibly_not_enrolled" : "no_matching_credit",
        });
      }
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
    },
  };
}

export async function patchCardBenefit(id: string, input: {
  manual_used?: number | null;
  snoozed_until?: string | null;
  dont_care?: boolean;
  note?: string | null;
}) {
  const [benefit] = await sql("select benefit_id from card_benefits where benefit_id = $1", [id]);
  if (!benefit) throw notFound("Card benefit");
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

