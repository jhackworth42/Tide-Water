import { RE2JS } from "re2js";
import { sql, withTx, type Query } from "./db";
import { badRequest, notFound } from "./errors";
import { newId } from "./settings";

export type Rule = {
  rule_id: string;
  name: string | null;
  priority: number;
  enabled: boolean;
  match_type: "contains" | "exact" | "regex";
  pattern: string;
  account_id: string | null;
  min_amount: number | null;
  max_amount: number | null;
  set_category_id: string | null;
  add_tags: string[];
  rename_to: string | null;
  set_excluded: boolean | null;
  mark_reviewed: boolean;
  is_sample: boolean;
};
export type RuleInput = Partial<Omit<Rule, "rule_id" | "is_sample">>;

export type Matchable = { merchant: string; merchant_raw: string | null; amount: number; account_id: string };
export type RuleOutcome = {
  rule_ids: string[];
  category_id?: string;
  merchant?: string;
  excluded?: boolean;
  reviewed?: boolean;
  tags: string[];
};

const FIELDS = [
  "name", "priority", "enabled", "match_type", "pattern", "account_id", "min_amount", "max_amount",
  "set_category_id", "add_tags", "rename_to", "set_excluded", "mark_reviewed",
] as const;

export const listRules = (q: Query = sql) =>
  q<Rule>(`select rule_id, ${FIELDS.join(", ")}, is_sample from category_rules order by priority, created_at, rule_id`);

/** RE2 runs in linear time, so no pattern someone saves can hang the server. */
function compile(rule: Pick<Rule, "match_type" | "pattern">): (text: string) => boolean {
  if (rule.pattern === "") return () => true;
  if (rule.match_type === "regex") {
    const re = RE2JS.compile(rule.pattern, RE2JS.CASE_INSENSITIVE);
    return (text) => re.matcher(text).find();
  }
  const needle = rule.pattern.toLowerCase();
  return rule.match_type === "exact" ? (t) => t.toLowerCase() === needle : (t) => t.toLowerCase().includes(needle);
}

/**
 * Builds a function that runs every enabled rule in priority order. The first rule to
 * set a field wins, and tags add up. Amount limits compare the size of the amount.
 */
export function ruleEngine(rules: Rule[]) {
  const active = rules
    .filter((r) => r.enabled)
    .flatMap((rule) => {
      try {
        return [{ rule, test: compile(rule) }];
      } catch {
        return [];
      }
    });
  return (t: Matchable): RuleOutcome => {
    const out: RuleOutcome = { rule_ids: [], tags: [] };
    const size = Math.abs(t.amount);
    for (const { rule, test } of active) {
      if (rule.account_id && rule.account_id !== t.account_id) continue;
      if (rule.min_amount != null && size < rule.min_amount) continue;
      if (rule.max_amount != null && size > rule.max_amount) continue;
      if (!test(t.merchant) && !(t.merchant_raw && test(t.merchant_raw))) continue;
      out.rule_ids.push(rule.rule_id);
      out.category_id ??= rule.set_category_id ?? undefined;
      out.merchant ??= rule.rename_to || undefined;
      out.excluded ??= rule.set_excluded ?? undefined;
      if (rule.mark_reviewed) out.reviewed = true;
      for (const tag of rule.add_tags) if (!out.tags.includes(tag)) out.tags.push(tag);
    }
    return out;
  };
}

function check(rule: Pick<Rule, "match_type" | "pattern"> & Partial<Rule>) {
  if (rule.match_type === "regex") {
    try {
      compile(rule);
    } catch (e) {
      throw badRequest(`"${rule.pattern}" is not a valid pattern: ${(e as Error).message}`);
    }
  }
  if (!rule.pattern && !rule.account_id && rule.min_amount == null && rule.max_amount == null) {
    throw badRequest("A rule needs a merchant pattern, an account or an amount range to match on");
  }
  if (rule.min_amount != null && rule.max_amount != null && rule.min_amount > rule.max_amount) {
    throw badRequest("The minimum amount is larger than the maximum");
  }
  if (
    !rule.set_category_id && !rule.rename_to && rule.set_excluded == null && !rule.mark_reviewed &&
    !rule.add_tags?.length
  ) {
    throw badRequest("A rule needs something to do: a category, tag, new name, exclude or mark reviewed");
  }
}

export async function getRule(id: string): Promise<Rule> {
  const rule = (await listRules()).find((r) => r.rule_id === id);
  if (!rule) throw notFound("Rule");
  return rule;
}

const DEFAULTS: Omit<Rule, "rule_id" | "is_sample"> = {
  name: null, priority: 100, enabled: true, match_type: "contains", pattern: "", account_id: null,
  min_amount: null, max_amount: null, set_category_id: null, add_tags: [], rename_to: null,
  set_excluded: null, mark_reviewed: false,
};

async function save(id: string, rule: Omit<Rule, "rule_id" | "is_sample">) {
  check(rule);
  await sql(
    `insert into category_rules (rule_id, ${FIELDS.join(", ")}, is_sample)
     values ($1, ${FIELDS.map((_, i) => `$${i + 2}`).join(", ")}, false)
     on conflict (rule_id) do update set ${FIELDS.map((f) => `${f} = excluded.${f}`).join(", ")}, is_sample = false`,
    [id, ...FIELDS.map((f) => rule[f])],
  );
  return getRule(id);
}

export const createRule = (input: RuleInput) => save(newId("rule"), { ...DEFAULTS, ...input });

export async function updateRule(id: string, input: RuleInput) {
  return save(id, { ...(await getRule(id)), ...input });
}

export async function deleteRule(id: string) {
  await getRule(id);
  await sql("delete from category_rules where rule_id = $1", [id]);
  return { deleted: id };
}

type TxnForRules = Matchable & {
  transaction_id: string;
  category_id: string | null;
  category_source: string;
  tags: string[];
  excluded: boolean;
  reviewed: boolean;
};

/**
 * Applies rules to transactions already recorded. A category someone picked by hand
 * stays unless `overwrite_manual` is set.
 */
export async function applyRules(opts: { rule_id?: string; dry_run?: boolean; overwrite_manual?: boolean }) {
  const rules = opts.rule_id ? [{ ...(await getRule(opts.rule_id)), enabled: true }] : await listRules();
  const run = ruleEngine(rules);
  return withTx(async (q) => {
    const txns = await q<TxnForRules>(
      `select transaction_id, merchant, merchant_raw, amount, account_id, category_id, category_source, tags,
              excluded, reviewed from transactions`,
    );
    let matched = 0;
    let kept_manual = 0;
    const changes: Record<string, unknown>[] = [];
    for (const t of txns) {
      const o = run(t);
      if (o.rule_ids.length === 0) continue;
      matched++;
      const manual = t.category_source === "user" && !opts.overwrite_manual;
      if (manual && o.category_id && o.category_id !== t.category_id) kept_manual++;
      const next = {
        transaction_id: t.transaction_id,
        merchant: o.merchant ?? t.merchant,
        category_id: manual ? t.category_id : (o.category_id ?? t.category_id),
        category_source: !manual && o.category_id && o.category_id !== t.category_id ? "rule" : t.category_source,
        tags: [...t.tags, ...o.tags.filter((x) => !t.tags.includes(x))],
        excluded: o.excluded ?? t.excluded,
        reviewed: o.reviewed ?? t.reviewed,
      };
      if (
        next.merchant !== t.merchant || next.category_id !== t.category_id || next.excluded !== t.excluded ||
        next.reviewed !== t.reviewed || next.tags.length !== t.tags.length
      ) {
        changes.push(next);
      }
    }
    if (!opts.dry_run && changes.length > 0) {
      await q(
        `update transactions t set merchant = n.merchant, category_id = n.category_id,
           category_source = n.category_source, tags = n.tags, excluded = n.excluded,
           reviewed = n.reviewed, updated_at = now()
         from jsonb_populate_recordset(null::transactions, $1::jsonb) n
         where t.transaction_id = n.transaction_id`,
        [JSON.stringify(changes)],
      );
    }
    return { matched, changed: changes.length, kept_manual, dry_run: Boolean(opts.dry_run) };
  });
}
