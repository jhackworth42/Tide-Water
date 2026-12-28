import type { Query } from "./db";

const KEYWORDS: [RegExp, string][] = [
  [/payment thank you|autopay|card payment|credit card pmt|epayment/i, "card-payment"],
  [/payroll|direct dep|salary|gusto/i, "paycheck"],
  [/interest (paid|payment|earned)|dividend/i, "interest-dividends"],
  [/transfer|zelle|ach (credit|debit)/i, "transfer"],
  [/starbucks|coffee|espresso|dunkin|peet'?s|blue bottle/i, "coffee"],
  [/whole foods|trader joe|safeway|kroger|aldi|publix|wegmans|instacart|grocer|market basket|h-?e-?b\b/i, "groceries"],
  [/uber ?eats|doordash|grubhub|chipotle|restaurant|pizza|sushi|taqueria|kitchen|grill|sweetgreen|cafe/i, "restaurants"],
  [/uber|lyft|transit|metro|amtrak|parking|caltrain|mta\b/i, "rideshare"],
  [/shell|chevron|exxon|\bbp\b|supercharg|chargepoint|fuel/i, "gas"],
  [/netflix|spotify|hulu|disney\+|youtube premium|icloud|apple\.com\/bill|openai|chatgpt|claude|patreon|audible/i, "subscriptions"],
  [/airbnb|airlines?|delta air|united air|marriott|hilton|hyatt|hotel|expedia|booking\.com/i, "travel"],
  [/cvs|walgreens|pharmacy|clinic|dental|medical|hospital/i, "medical"],
  [/gym|fitness|yoga|peloton|classpass|equinox/i, "fitness"],
  [/comcast|xfinity|verizon|at&t|t-mobile|fiber/i, "internet-phone"],
  [/electric|water (dept|util)|pg&e|con ?ed|gas co|utility/i, "utilities"],
  [/rent\b|mortgage|property mgmt/i, "rent"],
  [/amazon|target|walmart|costco|etsy|ebay/i, "shopping"],
  [/cinema|theat(er|re)|ticketmaster|steam|playstation|nintendo/i, "entertainment"],
  [/geico|state farm|progressive ins|allstate/i, "auto"],
  [/interest charge|annual fee|late fee|atm fee|service fee/i, "fees"],
];

/**
 * Picks a category for a new transaction that no rule matched: what this merchant was
 * last given, then a short keyword list. Returns null when neither knows.
 */
export async function guesser(q: Query, merchants: string[]) {
  const [learned, known] = await Promise.all([
    q<{ merchant: string; category_id: string }>(
      `select distinct on (lower(merchant)) lower(merchant) as merchant, category_id from transactions
       where category_id is not null and category_source in ('user', 'rule') and lower(merchant) = any($1::text[])
       order by lower(merchant), txn_date desc`,
      [merchants.map((m) => m.toLowerCase())],
    ),
    q<{ category_id: string }>("select category_id from categories where not archived"),
  ]);
  const history = new Map(learned.map((r) => [r.merchant, r.category_id]));
  const valid = new Set(known.map((c) => c.category_id));
  return (merchant: string, raw: string | null, amount: number): string | null => {
    const seen = history.get(merchant.toLowerCase());
    if (seen) return seen;
    const text = `${merchant} ${raw ?? ""}`;
    const hit = KEYWORDS.find(([re, id]) => valid.has(id) && re.test(text))?.[1];
    return hit && !(hit === "paycheck" && amount < 0) ? hit : null;
  };
}
