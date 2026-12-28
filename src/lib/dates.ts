/** Calendar-date helpers. Every date is a YYYY-MM-DD string; UTC is only the arithmetic. */

const DAY = 86_400_000;
const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

export function isDate(d: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = ms(d);
  return !Number.isNaN(t) && iso(t) === d;
}

export function todayIn(timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date());
  } catch {
    return iso(Date.now());
  }
}

export const addDays = (d: string, n: number) => iso(ms(d) + n * DAY);
export const diffDays = (from: string, to: string) => Math.round((ms(to) - ms(from)) / DAY);
export const daysInMonth = (d: string) =>
  new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 0)).getUTCDate();
export const monthStart = (d: string) => `${d.slice(0, 7)}-01`;
export const monthEnd = (d: string) => `${d.slice(0, 7)}-${String(daysInMonth(d)).padStart(2, "0")}`;
export const dayOfMonth = (d: string) => Number(d.slice(8, 10));

/** Adds months, keeping `anchorDay` when the target month has it (Jan 31 -> Feb 28 -> Mar 31). */
export function addMonths(d: string, n: number, anchorDay = dayOfMonth(d)): string {
  const index = Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1 + n;
  const first = `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}-01`;
  return `${first.slice(0, 7)}-${String(Math.min(anchorDay, daysInMonth(first))).padStart(2, "0")}`;
}

export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = monthStart(from); m <= to; m = addMonths(m, 1)) out.push(m);
  return out;
}

/** The next time a day-of-month comes round, today included. */
export function nextDayOfMonth(today: string, day: number): string {
  const inMonth = `${today.slice(0, 7)}-${String(Math.min(day, daysInMonth(today))).padStart(2, "0")}`;
  return inMonth >= today ? inMonth : addMonths(monthStart(today), 1, day);
}

const fmt = (o: Intl.DateTimeFormatOptions) => {
  const f = new Intl.DateTimeFormat("en-US", { ...o, timeZone: "UTC" });
  return (d: string) => f.format(ms(d));
};
export const formatShort = fmt({ month: "short", day: "numeric" });
export const formatFull = fmt({ month: "short", day: "numeric", year: "numeric" });
export const formatMonth = fmt({ month: "long", year: "numeric" });
export const formatMonthShort = fmt({ month: "short" });
export const formatWeekday = fmt({ weekday: "long", month: "long", day: "numeric" });

export type Range = "1M" | "3M" | "6M" | "YTD" | "1Y" | "ALL";
export const RANGES: Range[] = ["1M", "3M", "6M", "YTD", "1Y", "ALL"];

export function rangeStart(range: Range, today: string): string | null {
  if (range === "ALL") return null;
  if (range === "YTD") return `${today.slice(0, 4)}-01-01`;
  return addMonths(today, -{ "1M": 1, "3M": 3, "6M": 6, "1Y": 12 }[range]);
}
