const usd0 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const usd2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const usdSmall = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2, maximumSignificantDigits: 4, roundingPriority: "morePrecision" });
const compact = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1,
});
const qty = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });

const minus = (s: string) => s.replace("-", "\u2212");
const clean = (n: number) => (Object.is(n, -0) || Math.abs(n) < 0.005 ? 0 : n);

export const money = (n: number | null | undefined) => minus(usd2.format(clean(n ?? 0)));
export const money0 = (n: number | null | undefined) => {
  const r = Math.round(n ?? 0);
  return minus(usd0.format(r === 0 ? 0 : r));
};
/** A unit price. Cents hide what a token worth a fraction of one costs. */
export const price = (n: number) =>
  n !== 0 && Math.abs(n) < 1 ? minus(usdSmall.format(n)) : money(n);
export const moneyCompact = (n: number) => minus(compact.format(clean(n)));
export const signed = (n: number) => (clean(n) > 0 ? `+${money(n)}` : money(n));
export const signed0 = (n: number) => (Math.round(n) > 0 ? `+${money0(n)}` : money0(n));
export const percent = (n: number | null | undefined, digits = 1) =>
  n == null || !Number.isFinite(n) ? "\u2013" : minus(`${(n * 100).toFixed(digits)}%`);
export const signedPercent = (n: number | null | undefined, digits = 1) =>
  n != null && n > 0 ? `+${percent(n, digits)}` : percent(n, digits);
export const quantity = (n: number | null | undefined) => (n == null ? "\u2013" : minus(qty.format(n)));
export const titleCase = (s: string) =>
  s.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
