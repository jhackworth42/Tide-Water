import { addDays, addMonths, dayOfMonth, daysInMonth, diffDays, monthEnd, monthStart } from "@/lib/dates";
import { deleteAccounts, saveProfile } from "./accounts";
import { insertRows, sql, withTx, type Query } from "./db";
import { badRequest } from "./errors";
import { linkRecurring, syncDetected } from "./recurring";
import { getSetting, getToday, round2, setSetting, stableHash } from "./settings";
import { LEDGER, nowUtc } from "./sync";

/**
 * Invented demo data. The people, institutions, account numbers and balances here are
 * made up. Every row is marked with source "sample" or is_sample so it can be removed
 * without touching anything real.
 */
const SAMPLE = "sample";
const DAYS = 400;

function random(seed: number) {
  let s = seed;
  const next = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    between: (lo: number, hi: number) => round2(lo + next() * (hi - lo)),
    chance: (p: number) => next() < p,
    pick: <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)],
    normal: () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next()),
  };
}

const ACCOUNTS = [
  { id: "sample-checking", inst: "Harbor Bank", name: "Everyday Checking", type: "checking", last4: "4021", kind: "cash" },
  { id: "sample-savings", inst: "Summit Savings", name: "High-Yield Savings", type: "savings", last4: "7730", kind: "cash" },
  { id: "sample-vacation", inst: "Summit Savings", name: "Vacation Fund", type: "savings", last4: "7748", kind: "cash" },
  { id: "sample-voyager", inst: "Meridian Card", name: "Voyager Reserve", type: "credit card", last4: "1009", kind: "credit",
    credit_limit: 22000, apr: 21.49, annual_fee: 550, statement_day: 12, due_day: 7 },
  { id: "sample-everyday", inst: "Harbor Bank", name: "Everyday Cash Back", type: "credit card", last4: "5518", kind: "credit",
    credit_limit: 12000, apr: 19.99, annual_fee: 0, statement_day: 20, due_day: 15 },
  { id: "sample-skyline", inst: "Skyline Card Co.", name: "Skyline Miles", type: "credit card", last4: "8842", kind: "credit",
    credit_limit: 6500, apr: 23.24, annual_fee: 95, statement_day: 3, due_day: 28 },
  { id: "sample-brokerage", inst: "Atlas Brokerage", name: "Individual Brokerage", type: "brokerage", last4: "3306", kind: "investment" },
  { id: "sample-401k", inst: "Fieldstone Retirement", name: "Employer 401(k)", type: "401k", last4: "9154", kind: "investment" },
  { id: "sample-roth", inst: "Atlas Brokerage", name: "Roth IRA", type: "roth ira", last4: "3319", kind: "investment" },
  { id: "sample-crypto", inst: "Coldwater Exchange", name: "Crypto Wallet", type: "crypto", last4: "c4e1", kind: "crypto" },
  { id: "sample-auto-loan", inst: "Harbor Bank", name: "Auto Loan", type: "auto loan", last4: "6675", kind: "loan", apr: 5.24, due_day: 18 },
  { id: "sample-student-loan", inst: "Beacon Loan Servicing", name: "Student Loan", type: "student loan", last4: "2087", kind: "loan", apr: 4.5, due_day: 24 },
] as const;
type Id = (typeof ACCOUNTS)[number]["id"];
const LIABILITY = new Set<string>(ACCOUNTS.filter((a) => a.kind === "credit" || a.kind === "loan").map((a) => a.id));

/** Price today, yearly growth and daily volatility used to draw a price history. */
const ASSETS = {
  VTI: { name: "Vanguard Total Stock Market ETF", cls: "ETF", price: 312.4, growth: 0.14, vol: 0.009 },
  VXUS: { name: "Vanguard Total International Stock ETF", cls: "ETF", price: 71.85, growth: 0.1, vol: 0.009 },
  BND: { name: "Vanguard Total Bond Market ETF", cls: "Bond", price: 74.2, growth: 0.02, vol: 0.003 },
  AAPL: { name: "Apple Inc.", cls: "Stock", price: 248.1, growth: 0.16, vol: 0.015 },
  MSFT: { name: "Microsoft Corp.", cls: "Stock", price: 471.3, growth: 0.12, vol: 0.014 },
  NVDA: { name: "NVIDIA Corp.", cls: "Stock", price: 168.75, growth: 0.32, vol: 0.026 },
  COST: { name: "Costco Wholesale Corp.", cls: "Stock", price: 921.6, growth: -0.06, vol: 0.012 },
  "TDF-2055": { name: "Target Date 2055 Fund", cls: "Fund", price: 58.32, growth: 0.13, vol: 0.008 },
  "LCI-500": { name: "Large Cap Index Fund", cls: "Fund", price: 142.9, growth: 0.15, vol: 0.009 },
  BTC: { name: "Bitcoin", cls: "Crypto", price: 91250, growth: 0.18, vol: 0.026 },
  ETH: { name: "Ethereum", cls: "Crypto", price: 3180, growth: -0.08, vol: 0.033 },
  SOL: { name: "Solana", cls: "Crypto", price: 146.5, growth: -0.15, vol: 0.042 },
  CASH: { name: "Settlement cash sweep", cls: "Cash", price: 1, growth: 0, vol: 0 },
} as const;
type Asset = keyof typeof ASSETS;

type Txn = {
  account: Id; date: string; merchant: string; raw?: string; amount: number; category: string | null;
  tags?: string[]; notes?: string; excluded?: boolean; key?: string;
};

function build(today: string) {
  const r = random(20240611);
  const start = addDays(today, -DAYS);
  const days = Array.from({ length: DAYS + 1 }, (_, i) => addDays(start, i));

  // Walk each price backwards from today's, so the latest value is always the listed one.
  const prices = {} as Record<Asset, Record<string, number>>;
  for (const [asset, a] of Object.entries(ASSETS) as [Asset, (typeof ASSETS)[Asset]][]) {
    let p: number = a.price;
    prices[asset] = {};
    for (const d of days.toReversed()) {
      prices[asset][d] = p;
      p /= Math.exp(a.growth / 365 + a.vol * r.normal());
    }
  }

  const txns: Txn[] = [];
  const trades: Record<string, unknown>[] = [];
  const flows: Record<string, unknown>[] = [];
  const snapshots: Record<string, unknown>[] = [];
  const balances: Record<string, unknown>[] = [];

  const held: Record<string, Partial<Record<Asset, { qty: number; cost: number }>>> = {
    "sample-brokerage": {
      VTI: { qty: 118, cost: 27850 }, VXUS: { qty: 160, cost: 9720 }, BND: { qty: 95, cost: 7310 },
      AAPL: { qty: 42, cost: 7056 }, MSFT: { qty: 15, cost: 5115 }, NVDA: { qty: 60, cost: 4980 },
      COST: { qty: 5, cost: 4710 }, CASH: { qty: 1840, cost: 1840 },
    },
    "sample-401k": { "TDF-2055": { qty: 1240, cost: 57200 }, "LCI-500": { qty: 210, cost: 23700 } },
    "sample-roth": { VTI: { qty: 74, cost: 16900 }, VXUS: { qty: 120, cost: 6900 }, CASH: { qty: 260, cost: 260 } },
    "sample-crypto": { BTC: { qty: 0.118, cost: 7400 }, ETH: { qty: 1.65, cost: 5520 }, SOL: { qty: 14, cost: 2380 } },
  };
  const account = (id: string) => ACCOUNTS.find((a) => a.id === id)!;
  const stamp = (d: string, hour: number) =>
    `${d} ${String(hour).padStart(2, "0")}:${String(Math.floor(r.next() * 60)).padStart(2, "0")}:00`;

  const trade = (id: Id, date: string, asset: Asset, side: "buy" | "sell", usd: number, sweep = false) => {
    const price = prices[asset][date];
    const crypto = ASSETS[asset].cls === "Crypto";
    const quantity = Number((usd / price).toFixed(crypto ? 6 : 4));
    const position = (held[id][asset] ??= { qty: 0, cost: 0 });
    if (side === "buy") {
      position.qty += quantity;
      position.cost += usd;
    } else {
      position.cost *= 1 - quantity / position.qty;
      position.qty -= quantity;
    }
    const a = account(id);
    const ts = stamp(date, crypto ? 3 + Math.floor(r.next() * 18) : 14 + Math.floor(r.next() * 6));
    trades.push({
      trade_key: stableHash(SAMPLE, id, ts, asset, side, quantity, trades.length), source: SAMPLE, account_id: id,
      institution: a.inst, account_name: a.name, trade_date: date, trade_ts_utc: ts, asset,
      asset_name: ASSETS[asset].name, asset_class: ASSETS[asset].cls, side, quantity,
      price: Number(price.toFixed(4)), notional_usd: round2(usd), fee: crypto ? round2(usd * 0.004) : 0, fee_asset: "USD",
      order_id: `SAMPLE-${String(trades.length + 1).padStart(5, "0")}`, tx_hash: null,
      raw_type: sweep ? "CASH SWEEP" : crypto ? "ADVANCED TRADE FILL" : side === "buy" ? "YOU BOUGHT" : "YOU SOLD",
      is_cash_sweep: sweep,
    });
  };
  const flow = (id: Id, date: string, flow_type: string, amount: number, notes: string, asset = "USD") => {
    const a = account(id);
    flows.push({
      flow_key: stableHash(SAMPLE, id, date, flow_type, amount, flows.length), source: SAMPLE, account_id: id,
      institution: a.inst, account_name: a.name, flow_date: date, flow_ts_utc: stamp(date, 13), flow_type, asset,
      amount: round2(amount), currency: "USD", notes,
    });
  };
  const add = (t: Txn) => txns.push({ ...t, amount: round2(t.amount) });

  const owed: Record<string, number> = {
    "sample-checking": 6480, "sample-savings": 14200, "sample-vacation": 1900, "sample-voyager": 1420,
    "sample-everyday": 610, "sample-skyline": 1880, "sample-auto-loan": 18960, "sample-student-loan": 21450,
  };
  const statements: Record<string, number> = { "sample-voyager": 1420, "sample-everyday": 610, "sample-skyline": 1880 };

  const payday = addDays(today, -((diffDays("2024-01-05", today) % 14) + 14 * 28));
  const tripStart = addDays(today, -68);
  const flights = addDays(today, -104);
  const V: Id = "sample-voyager";
  const E: Id = "sample-everyday";
  const S: Id = "sample-skyline";
  const C: Id = "sample-checking";

  for (const [i, d] of days.entries()) {
    const dom = dayOfMonth(d);
    const weekday = new Date(`${d}T00:00:00Z`).getUTCDay();
    const weekend = weekday === 0 || weekday === 6;
    const onTrip = d >= tripStart && d <= addDays(tripStart, 6);
    const from = txns.length;
    const on = (day: number) => dom === Math.min(day, daysInMonth(d));
    const month = Number(d.slice(5, 7));

    if (diffDays(payday, d) >= 0 && diffDays(payday, d) % 14 === 0) {
      add({ account: C, date: d, merchant: "Brightwater Labs Payroll", raw: "BRIGHTWATER LABS DES:PAYROLL PPD", amount: 3482.16, category: "paycheck" });
      flow("sample-401k", d, "contribution", 620, "Payroll deferral and match");
      trade("sample-401k", d, "TDF-2055", "buy", 460);
      trade("sample-401k", d, "LCI-500", "buy", 160);
    }
    if (on(1)) add({ account: C, date: d, merchant: "Maple Court Apartments", raw: "MAPLE COURT APTS WEB PMT", amount: -2350, category: "rent" });
    if (on(3)) {
      add({ account: C, date: d, merchant: "Transfer to High-Yield Savings", raw: "ONLINE TRANSFER TO SAV ...7730", amount: -600, category: "transfer" });
      add({ account: "sample-savings", date: d, merchant: "Transfer from Everyday Checking", raw: "ACH CREDIT HARBOR BANK", amount: 600, category: "transfer" });
      add({ account: C, date: d, merchant: "Transfer to Vacation Fund", raw: "ONLINE TRANSFER TO SAV ...7748", amount: -150, category: "transfer" });
      add({ account: "sample-vacation", date: d, merchant: "Transfer from Everyday Checking", raw: "ACH CREDIT HARBOR BANK", amount: 150, category: "transfer" });
    }
    if (on(6)) {
      add({ account: C, date: d, merchant: "Atlas Brokerage", raw: "ATLAS BROKERAGE ACH DEBIT", amount: -750, category: "investing" });
      flow("sample-brokerage", d, "deposit", 500, "Recurring deposit");
      flow("sample-roth", d, "deposit", 250, "Recurring deposit");
      trade("sample-brokerage", d, "CASH", "buy", 500, true);
      trade("sample-brokerage", addDays(d, 1) <= today ? addDays(d, 1) : d, "CASH", "sell", 480, true);
      trade("sample-brokerage", addDays(d, 1) <= today ? addDays(d, 1) : d, r.pick(["VTI", "VTI", "VXUS", "NVDA", "AAPL"] as const), "buy", 480);
      trade("sample-roth", d, "VTI", "buy", 240);
      trade("sample-roth", d, "CASH", "buy", 10, true);
    }
    if (on(9)) {
      add({ account: C, date: d, merchant: "Coldwater Exchange", raw: "COLDWATER EXCH FUNDING", amount: -150, category: "investing" });
      flow("sample-crypto", d, "funding", 150, "Card and ACH funding");
      trade("sample-crypto", d, "BTC", "buy", 100);
      trade("sample-crypto", d, r.pick(["ETH", "SOL"] as const), "buy", 50);
    }
    if (on(28) && month % 3 === 0) {
      const brokerage = r.between(118, 154);
      flow("sample-brokerage", d, "dividend", brokerage, "Quarterly dividend", "VTI");
      flow("sample-roth", d, "dividend", r.between(58, 79), "Quarterly dividend", "VTI");
      flow("sample-brokerage", d, "fee", -4.95, "Paper statement fee");
      trade("sample-brokerage", d, "CASH", "buy", brokerage, true);
    }
    if (d === addDays(today, -150)) trade("sample-brokerage", d, "MSFT", "sell", 1410);
    if (d === addDays(today, -96)) trade("sample-brokerage", d, "NVDA", "sell", 1820);
    if (d === addDays(today, -95)) flow("sample-brokerage", d, "withdrawal", -1500, "Withdrawal to checking");
    if (d === addDays(today, -95)) add({ account: C, date: d, merchant: "Atlas Brokerage", raw: "ATLAS BROKERAGE ACH CREDIT", amount: 1500, category: "investing" });
    if (d === addDays(today, -40)) trade("sample-crypto", d, "SOL", "sell", 420);

    if (on(8)) add({ account: E, date: d, merchant: "Pine Valley Electric", raw: "PINE VALLEY ELEC AUTOPAY", amount: -r.between(68, 74) - (month < 4 || month === 12 ? 9 : month > 6 && month < 10 ? 12 : 0), category: "utilities" });
    if (on(14)) add({ account: E, date: d, merchant: "City Water & Waste", raw: "CITY WATER WASTE BILLPAY", amount: -r.between(41, 48), category: "utilities" });
    if (on(11)) add({ account: E, date: d, merchant: "Fiberline Internet", raw: "FIBERLINE INTERNET 800-555-0142", amount: -75, category: "internet-phone" });
    if (on(16)) add({ account: E, date: d, merchant: "Clearwave Mobile", raw: "CLEARWAVE MOBILE AUTOPAY", amount: -85, category: "internet-phone" });
    if (on(18)) {
      add({ account: C, date: d, merchant: "Harbor Bank Auto Loan", raw: "HARBOR BANK AUTO LN PMT", amount: -412.5, category: "auto" });
      owed["sample-auto-loan"] -= 412.5 - (owed["sample-auto-loan"] * 0.0524) / 12;
    }
    if (on(24)) {
      add({ account: C, date: d, merchant: "Beacon Loan Servicing", raw: "BEACON LOAN SVC STUDENT LN", amount: -238.4, category: "loan-payment" });
      owed["sample-student-loan"] -= 238.4 - (owed["sample-student-loan"] * 0.045) / 12;
    }
    if (on(21)) add({ account: E, date: d, merchant: "Lakeside Insurance", raw: "LAKESIDE INS AUTO PREM", amount: -142, category: "auto" });

    if (on(5)) add({ account: V, date: d, merchant: "Netflix", raw: "NETFLIX.COM", amount: d >= addMonths(monthStart(today), -2) ? -17.99 : -15.49, category: "subscriptions" });
    if (on(12)) add({ account: V, date: d, merchant: "Spotify", raw: "SPOTIFY USA", amount: -11.99, category: "subscriptions" });
    if (on(15)) add({ account: V, date: d, merchant: "iCloud+", raw: "APPLE.COM/BILL ICLOUD", amount: -2.99, category: "subscriptions" });
    if (on(17)) add({ account: V, date: d, merchant: "The Daily Ledger", raw: "DAILY LEDGER DIGITAL SUB", amount: -17, category: "subscriptions" });
    if (on(20)) add({ account: V, date: d, merchant: "ChatGPT Plus", raw: "OPENAI *CHATGPT SUBSCR", amount: -20, category: "subscriptions" });
    if (on(22)) add({ account: V, date: d, merchant: "Dropbox", raw: "DROPBOX*PLUS", amount: -11.99, category: "subscriptions" });
    if (on(2)) add({ account: E, date: d, merchant: "Ironwood Gym", raw: "IRONWOOD GYM MEMBERSHIP", amount: -54, category: "fitness" });
    if (on(25)) add({ account: E, date: d, merchant: "Skillpath", raw: "SKILLPATH LEARNING", amount: -29, category: "education" });
    if (d === addDays(today, -210)) add({ account: E, date: d, merchant: "Amazon Prime", raw: "AMAZON PRIME*MEMBERSHIP", amount: -139, category: "subscriptions" });
    if (d === addDays(today, -285)) add({ account: V, date: d, merchant: "Voyager Reserve Annual Fee", raw: "ANNUAL MEMBERSHIP FEE", amount: -550, category: "fees" });

    if (onTrip) {
      if (d === tripStart) add({ account: V, date: d, merchant: "Hotel Miramar", raw: "HOTEL MIRAMAR LISBOA", amount: -1184.6, category: "travel", tags: ["lisbon"] });
      add({ account: V, date: d, merchant: r.pick(["Tasca do Chico", "Cervejaria Ramiro", "Time Out Market"]), amount: -r.between(38, 94), category: "restaurants", tags: ["lisbon"] });
      if (r.chance(0.7)) add({ account: V, date: d, merchant: r.pick(["Metro Lisboa", "Bolt", "CP Comboios"]), amount: -r.between(6, 24), category: "rideshare", tags: ["lisbon"] });
      if (r.chance(0.5)) add({ account: V, date: d, merchant: r.pick(["Museu do Azulejo", "Jeronimos Monastery"]), amount: -r.between(12, 30), category: "entertainment", tags: ["lisbon"] });
    } else {
      if (weekday === 0 || (weekday === 3 && r.chance(0.55))) {
        const store = r.pick(["Trader Joe's", "Whole Foods", "Safeway", "Trader Joe's"]);
        add({ account: E, date: d, merchant: store, raw: `${store.toUpperCase()} #${100 + Math.floor(r.next() * 800)}`, amount: -r.between(48, 122), category: "groceries" });
      }
      if (r.chance(weekend ? 0.62 : 0.24)) {
        const place = r.pick(["Chipotle", "Sweetgreen", "Osteria Nove", "Banh Mi Corner", "Golden Lotus", "Taqueria El Sol", "DoorDash", "Uber Eats"]);
        add({ account: V, date: d, merchant: place, raw: place === "Uber Eats" ? "UBER *EATS 8005928996" : `SQ *${place.toUpperCase()}`, amount: -r.between(14, weekend ? 78 : 38), category: "restaurants" });
      }
      if (!weekend && r.chance(0.36)) {
        const cafe = r.pick(["Blue Bottle Coffee", "Starbucks", "Corner Press Coffee"]);
        add({ account: V, date: d, merchant: cafe, raw: `TST* ${cafe.toUpperCase()}`, amount: -r.between(4.5, 11.8), category: "coffee" });
      }
      if (weekday === 5 && r.chance(0.45)) add({ account: V, date: d, merchant: r.pick(["The Copper Still", "Night Heron Bar"]), amount: -r.between(22, 64), category: "bars" });
      if (i % 9 === 4) add({ account: E, date: d, merchant: r.pick(["Shell", "Chevron"]), raw: "SERVICE STATION FUEL", amount: -r.between(34, 56), category: "gas" });
      if (r.chance(0.13)) add({ account: V, date: d, merchant: r.pick(["Lyft", "Uber"]), raw: "RIDE TRIP HELP.RIDE.COM", amount: -r.between(11, 34), category: "rideshare" });
      if (r.chance(month === 12 ? 0.22 : 0.15)) {
        add({ account: V, date: d, merchant: "Amazon", raw: `AMZN Mktp US*${stableHash(d).slice(0, 6).toUpperCase()}`, amount: -r.between(12, 96), category: "shopping" });
      }
      if (r.chance(0.045)) add({ account: E, date: d, merchant: r.pick(["Uniqlo", "Everlane", "Nordstrom Rack"]), amount: -r.between(38, 165), category: "clothing" });
      if (r.chance(0.05)) add({ account: E, date: d, merchant: r.pick(["Target", "IKEA", "Home Depot"]), amount: -r.between(24, 140), category: "home-goods" });
      if (weekend && r.chance(0.2)) add({ account: V, date: d, merchant: r.pick(["Grand Lake Cinema", "Ticketmaster", "Steam"]), amount: -r.between(15, 88), category: "entertainment" });
      if (r.chance(0.022)) add({ account: E, date: d, merchant: r.pick(["Walgreens", "Eastside Dental", "CVS Pharmacy"]), amount: -r.between(12, 120), category: "medical" });
      if (i % 33 === 12) add({ account: E, date: d, merchant: "Northside Barbers", amount: -42, category: "personal-care" });
      if (r.chance(month === 12 ? 0.09 : 0.02)) add({ account: E, date: d, merchant: r.pick(["Etsy", "Paper Lantern Gifts", "Local Food Bank"]), amount: -r.between(25, 110), category: "gifts" });
    }
    if (d === flights) add({ account: S, date: d, merchant: "Skyline Airlines", raw: "SKYLINE AIR 0062417788", amount: -1268.4, category: "travel", tags: ["lisbon"], notes: "Round trip to Lisbon" });
    if (d === addDays(today, -33)) add({ account: S, date: d, merchant: "Skyline Airlines", raw: "SKYLINE AIR 0062419102", amount: -486.2, category: "travel" });
    if (d === addDays(today, -47)) add({ account: S, date: d, merchant: "Harborview Hotel", raw: "HARBORVIEW HOTEL SEATTLE", amount: -612.8, category: "travel", tags: ["work", "reimbursable"], notes: "Conference stay, expensed", excluded: true });
    if (d === addDays(today, -26)) add({ account: C, date: d, merchant: "Brightwater Labs Expenses", raw: "BRIGHTWATER LABS EXP REIMB", amount: 612.8, category: "other-income", tags: ["work", "reimbursable"], excluded: true });
    if (d === addDays(today, -62)) add({ account: C, date: d, merchant: "Marketplace Sale", raw: "ZELLE FROM R ELLISON", amount: 240, category: "other-income", notes: "Sold the old desk" });
    if (d === addDays(today, -58)) add({ account: E, date: d, merchant: "Uniqlo", raw: "UNIQLO RETURN", amount: 49.9, category: "clothing", notes: "Refund" });

    // Hand-placed recent activity gives the review queue and insights something to find.
    if (d === addDays(today, -4)) add({ account: V, date: d, merchant: "Amazon", raw: "AMZN Mktp US*2R81K", amount: -249.99, category: "shopping" });
    if (d === addDays(today, -3)) add({ account: V, date: d, merchant: "Sweetgreen", raw: "SQ *SWEETGREEN", amount: -27.45, category: "restaurants", key: "duplicate-a" });
    if (d === addDays(today, -2)) add({ account: V, date: d, merchant: "Sweetgreen", raw: "SQ *SWEETGREEN", amount: -27.45, category: "restaurants", key: "duplicate-b" });
    if (d === addDays(today, -6)) add({ account: E, date: d, merchant: "Costco", raw: "COSTCO WHSE #0482", amount: -212.36, category: "groceries", key: "split" });
    if (d === addDays(today, -5)) add({ account: E, date: d, merchant: "SP Kestrel Goods", raw: "SP KESTREL GOODS", amount: -64, category: null });
    if (d === addDays(today, -1)) add({ account: V, date: d, merchant: "PY Rowan Studio", raw: "PY *ROWAN STUDIO", amount: -45, category: null });

    if (on(28)) {
      for (const [id, rate] of [["sample-savings", 0.0425], ["sample-vacation", 0.0425]] as const) {
        add({ account: id, date: d, merchant: "Interest Payment", raw: "INTEREST PAID", amount: (owed[id] * rate) / 12, category: "interest-dividends" });
      }
    }
    for (const a of ACCOUNTS) {
      if (a.kind !== "credit") continue;
      if (on(a.due_day) && statements[a.id] > 0) {
        const pay = round2(a.id === S ? Math.min(260, statements[a.id]) : statements[a.id]);
        add({ account: C, date: d, merchant: `${a.name} Payment`, raw: `${a.inst.toUpperCase()} EPAYMENT`, amount: -pay, category: "card-payment" });
        add({ account: a.id, date: d, merchant: "Payment Thank You", raw: "PAYMENT THANK YOU - WEB", amount: pay, category: "card-payment" });
        if (a.id === S) add({ account: S, date: d, merchant: "Interest Charge", raw: "INTEREST CHARGE ON PURCHASES", amount: -(owed[S] * 0.2324) / 12, category: "fees" });
      }
    }
    for (const t of txns.slice(from)) owed[t.account] += LIABILITY.has(t.account) ? -t.amount : t.amount;
    for (const a of ACCOUNTS) if (a.kind === "credit" && on(a.statement_day)) statements[a.id] = round2(Math.max(0, owed[a.id]));

    for (const a of ACCOUNTS) {
      const positions = held[a.id];
      const balance = positions
        ? Object.entries(positions).reduce((s, [k, p]) => s + p.qty * prices[k as Asset][d], 0)
        : owed[a.id];
      balances.push({ account_id: a.id, balance_date: d, balance: round2(balance), source: SAMPLE });
      if (positions && (d === today || (diffDays(d, today) % 7 === 0 && diffDays(d, today) <= 180))) {
        for (const [asset, p] of Object.entries(positions) as [Asset, { qty: number; cost: number }][]) {
          if (p.qty <= 0) continue;
          snapshots.push({
            snapshot_key: stableHash(SAMPLE, a.id, d, asset), snapshot_date: d, source: SAMPLE, account_id: a.id,
            institution: a.inst, account_name: a.name, asset, asset_name: ASSETS[asset].name,
            quantity: Number(p.qty.toFixed(6)), price: Number(prices[asset][d].toFixed(4)),
            value_usd: round2(p.qty * prices[asset][d]), cost_basis_usd: round2(p.cost),
          });
        }
      }
    }
  }
  return { txns, trades, flows, snapshots, balances, statements };
}

const RULES = [
  { rule_id: "sample-rule-1", name: "Amazon marketplace", pattern: "AMZN", rename_to: "Amazon", set_category_id: "shopping" },
  { rule_id: "sample-rule-2", name: "Uber Eats is dining", pattern: "uber *eats", rename_to: "Uber Eats", set_category_id: "restaurants", priority: 50 },
  { rule_id: "sample-rule-3", name: "Coffee shops", match_type: "regex", pattern: "coffee|starbucks|espresso", set_category_id: "coffee", add_tags: ["treat"], max_amount: 25 },
  { rule_id: "sample-rule-4", name: "Card payments", pattern: "PAYMENT THANK YOU", set_category_id: "card-payment", mark_reviewed: true },
];

const RECURRING = [
  ["Rent", "bill", "Maple Court", "rent", "sample-checking", 2350, "monthly", 1],
  ["Harbor Auto Loan", "bill", "Harbor Bank Auto Loan", "auto", "sample-checking", 412.5, "monthly", 18],
  ["Student Loan", "bill", "Beacon Loan", "loan-payment", "sample-checking", 238.4, "monthly", 24],
  ["Lakeside Car Insurance", "bill", "Lakeside Insurance", "auto", "sample-everyday", 142, "monthly", 21],
  ["Clearwave Mobile", "bill", "Clearwave", "internet-phone", "sample-everyday", 85, "monthly", 16],
  ["Fiberline Internet", "bill", "Fiberline", "internet-phone", "sample-everyday", 75, "monthly", 11],
  ["Pine Valley Electric", "bill", "Pine Valley", "utilities", "sample-everyday", 78, "monthly", 8],
  ["City Water & Waste", "bill", "City Water", "utilities", "sample-everyday", 45, "monthly", 14],
  ["Netflix", "subscription", "Netflix", "subscriptions", "sample-voyager", 17.99, "monthly", 5],
  ["Spotify", "subscription", "Spotify", "subscriptions", "sample-voyager", 11.99, "monthly", 12],
  ["iCloud+", "subscription", "iCloud", "subscriptions", "sample-voyager", 2.99, "monthly", 15],
  ["The Daily Ledger", "subscription", "Daily Ledger", "subscriptions", "sample-voyager", 17, "monthly", 17],
  ["ChatGPT Plus", "subscription", "ChatGPT", "subscriptions", "sample-voyager", 20, "monthly", 20],
  ["Ironwood Gym", "subscription", "Ironwood Gym", "fitness", "sample-everyday", 54, "monthly", 2],
] as const;

const BUDGETS: [string, number, boolean][] = [
  ["rent", 2350, false], ["groceries", 620, false], ["restaurants", 460, false], ["auto", 555, false],
  ["travel", 550, true], ["shopping", 340, false], ["utilities", 130, false], ["internet-phone", 160, false],
  ["loan-payment", 240, false], ["gas", 180, false], ["rideshare", 130, false], ["subscriptions", 85, false],
  ["entertainment", 120, false], ["clothing", 160, true], ["coffee", 80, false], ["fitness", 55, false],
  ["medical", 60, true], ["gifts", 80, true],
];

async function insertSample(q: Query) {
  const today = await getToday(q);
  const data = build(today);
  // Sample rows the owner edited are theirs now, and categories can be deleted. A reload works around both.
  const kept = "on conflict do nothing";
  const live = new Set((await q<{ category_id: string }>("select category_id from categories")).map((c) => c.category_id));
  const category = (id: string | null) => (id !== null && live.has(id) ? id : null);
  await insertRows(q, "accounts", LEDGER.accounts.columns, ACCOUNTS.map((a) => ({
    account_id: a.id, institution: a.inst, account_name: a.name, account_type: a.type, last4: a.last4, source: SAMPLE, active: true,
  })));
  for (const a of ACCOUNTS) {
    const { id, inst: _inst, name, type, last4: _last4, ...profile } = a;
    const statement = data.statements[id];
    await saveProfile(q, { account_id: id, account_name: name, account_type: type }, {
      ...profile, ...(statement === undefined ? {} : { statement_balance: statement, minimum_payment: Math.min(statement, 40) }),
    });
  }
  await insertRows(q, "balance_history", ["account_id", "balance_date", "balance", "source"], data.balances);
  const at = nowUtc();
  await insertRows(q, "trades", LEDGER.trades.columns, data.trades.map((t) => ({ ...t, ingested_at: at })));
  await insertRows(q, "cash_flows", LEDGER.cash_flows.columns, data.flows.map((t) => ({ ...t, ingested_at: at })));
  await insertRows(q, "positions_snapshots", LEDGER.positions_snapshots.columns, data.snapshots.map((t) => ({ ...t, ingested_at: at })));
  await insertRows(q, "asset_meta", ["asset", "asset_class", "is_sample"],
    Object.entries(ASSETS).map(([asset, a]) => ({ asset, asset_class: a.cls, is_sample: true })), kept);

  await insertRows(q, "category_rules",
    ["rule_id", "name", "priority", "enabled", "match_type", "pattern", "max_amount", "set_category_id", "add_tags", "rename_to", "mark_reviewed", "is_sample"],
    RULES.filter((r) => live.has(r.set_category_id))
      .map((r) => ({ priority: 100, enabled: true, match_type: "contains", add_tags: [], mark_reviewed: false, ...r, is_sample: true })), kept);

  const recurring = [
    ...RECURRING.map(([name, item_type, merchant_match, category_id, account_id, amount, cadence, day], i) => {
      const this_month = `${today.slice(0, 7)}-${String(Math.min(day, daysInMonth(today))).padStart(2, "0")}`;
      return { recurring_id: `sample-rec-${i + 1}`, name, item_type, merchant_match, category_id, account_id, amount, cadence,
        next_due_date: this_month >= today ? this_month : addMonths(monthStart(today), 1, day), status: "active", is_sample: true };
    }),
    { recurring_id: "sample-rec-pay", name: "Brightwater Labs Paycheck", item_type: "income", merchant_match: "Brightwater Labs Payroll",
      category_id: "paycheck", account_id: "sample-checking", amount: 3482.16, cadence: "biweekly",
      next_due_date: addDays(today, 14 - (diffDays("2024-01-05", today) % 14)), status: "active", is_sample: true },
    { recurring_id: "sample-rec-prime", name: "Amazon Prime", item_type: "subscription", merchant_match: "Amazon Prime",
      category_id: "subscriptions", account_id: "sample-everyday", amount: 139, cadence: "annual", next_due_date: addDays(today, 155),
      status: "active", is_sample: true },
    { recurring_id: "sample-rec-skillpath", name: "Skillpath", item_type: "subscription", merchant_match: "Skillpath",
      category_id: "education", account_id: "sample-everyday", amount: 29, cadence: "monthly",
      next_due_date: addMonths(monthStart(today), 1, 25), status: "paused", notes: "Paused until spring", is_sample: true },
    { recurring_id: "sample-rec-meal", name: "FreshBox Meals", item_type: "subscription", merchant_match: "FreshBox",
      category_id: "groceries", account_id: "sample-everyday", amount: 71.94, cadence: "weekly", next_due_date: addDays(today, 5),
      status: "canceled", notes: "Canceled after the free trial", is_sample: true },
  ];
  await insertRows(q, "recurring_items",
    ["recurring_id", "name", "item_type", "merchant_match", "category_id", "account_id", "amount", "cadence", "next_due_date", "status", "notes", "is_sample"],
    recurring.map((r) => ({ ...r, category_id: category(r.category_id) })), kept);

  await insertRows(q, "transactions",
    ["transaction_id", "account_id", "txn_date", "merchant", "merchant_raw", "amount", "currency", "status", "category_id",
      "category_source", "tags", "notes", "reviewed", "excluded", "source"],
    data.txns.map((t, i) => {
      const age = diffDays(t.date, today);
      return {
        transaction_id: `sample-txn-${t.key ?? String(i + 1).padStart(5, "0")}`, account_id: t.account, txn_date: t.date,
        merchant: t.merchant, merchant_raw: t.raw ?? t.merchant.toUpperCase(), amount: t.amount, currency: "USD",
        status: age <= 1 && t.category !== "transfer" ? "pending" : "posted", category_id: category(t.category),
        category_source: category(t.category) ? "auto" : "none", tags: t.tags ?? [], notes: t.notes ?? null,
        reviewed: age > 7, excluded: t.excluded ?? false, source: SAMPLE,
      };
    }));
  await insertRows(q, "transaction_splits", ["split_id", "transaction_id", "category_id", "amount", "notes", "position"], [
    { split_id: "sample-split-1", transaction_id: "sample-txn-split", category_id: "groceries", amount: -138.4, notes: null, position: 0 },
    { split_id: "sample-split-2", transaction_id: "sample-txn-split", category_id: "home-goods", amount: -48.97, notes: "Storage bins", position: 1 },
    { split_id: "sample-split-3", transaction_id: "sample-txn-split", category_id: "clothing", amount: -24.99, notes: null, position: 2 },
  ].map((s) => ({ ...s, category_id: category(s.category_id) })));
  await linkRecurring(q);

  const from = addMonths(monthStart(today), -5);
  await insertRows(q, "budgets", ["budget_id", "category_id", "month", "amount", "rollover", "is_sample"],
    BUDGETS.filter(([id]) => live.has(id)).map(([category_id, amount, rollover]) => ({
      budget_id: `sample-budget-${category_id}`, category_id, month: from, amount, rollover, is_sample: true,
    })), kept);

  const quarter = addMonths(monthStart(today), -((Number(today.slice(5, 7)) - 1) % 3));
  const half = Number(today.slice(5, 7)) <= 6 ? `${today.slice(0, 4)}-01-01` : `${today.slice(0, 4)}-07-01`;
  const year = `${today.slice(0, 4)}-01-01`;
  const credit = (id: number, account_id: Id, name: string, category: string, amount_total: number, amount_used: number, cadence: string, period_start: string, expires_on: string, notes: string | null = null) =>
    ({ credit_id: `sample-credit-${id}`, account_id, name, category, amount_total, amount_used, cadence, period_start, expires_on, auto_renew: cadence !== "one_time", notes, is_sample: true });
  await insertRows(q, "card_credits",
    ["credit_id", "account_id", "name", "category", "amount_total", "amount_used", "cadence", "period_start", "expires_on", "auto_renew", "notes", "is_sample"], [
      credit(1, "sample-voyager", "Travel credit", "travel", 300, 300, "annual", addDays(today, -285), addDays(today, 79), "Applies to any travel purchase"),
      credit(2, "sample-voyager", "Hotel credit", "hotel", 150, 0, "semiannual", half, addDays(addMonths(half, 6), -1), "Book through the card's travel portal"),
      credit(3, "sample-voyager", "Dining credit", "dining", 25, 11.5, "monthly", monthStart(today), monthEnd(today), "Partner restaurants only"),
      credit(4, "sample-voyager", "Shopping credit", "shopping", 50, 20, "quarterly", quarter, addDays(addMonths(quarter, 3), -1)),
      credit(5, "sample-voyager", "Airline fee credit", "airline", 200, 65, "annual", year, `${today.slice(0, 4)}-12-31`, "Bags and seat fees on one chosen airline"),
      credit(6, "sample-skyline", "Companion flight discount", "airline", 125, 0, "one_time", addDays(today, -60), addDays(today, 305), "Earned by spending $10,000 in a year"),
      credit(7, "sample-everyday", "Streaming credit", "entertainment", 7, 7, "monthly", monthStart(today), monthEnd(today)),
    ]);

  await insertRows(q, "ingest_runs", ["run_id", "started_at", "source", "rows_read", "rows_inserted", "status", "notes"],
    [22, 15, 8, 1].map((ago, i) => ({
      run_id: `sample-${addDays(today, -ago).replaceAll("-", "")}T110000-${stableHash(ago).slice(0, 6)}`,
      started_at: `${addDays(today, -ago)} 11:00:00`, source: SAMPLE, rows_read: [412, 398, 405, 421][i],
      rows_inserted: [31, 27, 29, 34][i], status: "success", notes: "Sample run: invented to show what sync history looks like",
    })));
  await setSetting("sample_state", "loaded", q);
}

async function removeSample(q: Query) {
  const ids = (await q<{ account_id: string }>("select account_id from accounts where source = $1", [SAMPLE])).map((a) => a.account_id);
  await deleteAccounts(q, ids);
  for (const table of ["transactions", "balance_history", "positions_snapshots", "trades", "cash_flows", "ingest_runs"]) {
    await q(`delete from ${table} where source = $1`, [SAMPLE]);
  }
  for (const table of ["budgets", "category_rules", "recurring_items", "card_credits", "asset_meta"]) {
    await q(`delete from ${table} where is_sample`);
  }
}

const LOCK = "select pg_advisory_xact_lock(7272742)";
const flag = globalThis as unknown as { sampleReady?: Promise<void> };

/** Fills a brand-new database with sample data once. Clearing the sample never brings it back. */
export function ensureSeeded(): Promise<void> {
  flag.sampleReady ??= (async () => {
    if (await getSetting("sample_state")) return;
    let seeded = false;
    await withTx(async (q) => {
      await q(LOCK);
      if (await getSetting("sample_state", q)) return;
      const [{ n }] = await q<{ n: number }>("select count(*) as n from accounts");
      if (n > 0) await setSetting("sample_state", "cleared", q);
      else {
        await insertSample(q);
        seeded = true;
      }
    });
    if (seeded) {
      await syncDetected();
    }
  })().catch((e: unknown) => {
    flag.sampleReady = undefined;
    throw e;
  });
  return flag.sampleReady;
}

export async function getDataStatus() {
  const [row] = await sql<Record<string, number>>(
    `select (select count(*) from accounts) as accounts, (select count(*) from transactions) as transactions,
       (select count(*) from trades where not coalesce(excluded, false)) as trades, (select count(*) from cash_flows) as cash_flows,
       (select count(*) from positions_snapshots) as positions, (select count(*) from balance_history) as balances,
       (select count(*) from accounts where source = $1) as sample_accounts,
       (select count(*) from transactions where source = $1) as sample_transactions`,
    [SAMPLE],
  );
  return { ...row, has_sample: row.sample_accounts > 0 || row.sample_transactions > 0 };
}

export async function clearSample() {
  await withTx(async (q) => {
    await q(LOCK);
    await removeSample(q);
    await setSetting("sample_state", "cleared", q);
  });
  return getDataStatus();
}

export async function reloadSample() {
  await withTx(async (q) => {
    await q(LOCK);
    await removeSample(q);
    await insertSample(q);
  });
  return getDataStatus();
}

export const ERASE_PHRASE = "erase everything";

/** Deletes all financial data, real and sample. Categories and settings stay. */
export async function eraseAll(confirm: string) {
  if (confirm !== ERASE_PHRASE) throw badRequest(`Send confirm: "${ERASE_PHRASE}" to delete all data`);
  await withTx(async (q) => {
    await q(LOCK);
    for (const table of [
      "transactions", "balance_history", "positions_snapshots", "trades", "cash_flows", "card_credits", "category_rules",
      "card_offers", "card_benefit_ticks", "card_benefit_state", "card_benefits", "card_benefit_catalog", "reimbursements", "opportunities", "budgets", "recurring_items", "goals", "asset_meta", "ingest_runs", "wallets", "accounts",
    ]) await q(`delete from ${table}`);
    await setSetting("sample_state", "cleared", q);
  });
  return getDataStatus();
}

