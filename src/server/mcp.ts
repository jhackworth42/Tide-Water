import { z } from "zod";
import { addDays, monthStart } from "@/lib/dates";
import * as s from "./api/schemas";
import { readJson, toApiError } from "./api/handle";
import { listAccounts, KINDS } from "./accounts";
import { getBankAlerts, updateBankAlertSettings } from "./bank-alerts";
import { authorize } from "./auth";
import { getBudgetStatus } from "./budgets";
import { spendingByCategory, topMerchants } from "./cashflow";
import { listCategories } from "./categories";
import { getCardBenefits, patchCardBenefit, putCardBenefitCatalog } from "./card-benefits";
import { listCardOffers, patchCardOffer, putCardOffers } from "./card-offers";
import { getCardCredits } from "./credits";
import { badRequest } from "./errors";
import { getHoldings, getPortfolio, listTrades } from "./investments";
import { syncKraken } from "./kraken";
import { COMPARE, getCounterfactual, getPerformance, getSecurity, listLots, listSecurities, PERIODS } from "./securities";
import { getNetWorth } from "./networth";
import { createOpportunity, listOpportunities, patchOpportunity } from "./opportunities";
import { detectAndSave, listRecurrings, patchRecurring, upcomingFrom } from "./recurring";
import { listReimbursements, matchReimbursements, patchReimbursement } from "./reimbursements";
import { applyRules, createRule } from "./rules";
import { restoreRetiredAccounts } from "./holdings-repair";
import { ensureSeeded } from "./seed";
import { ensureHyperliquidDedupe } from "./trade-dedupe";
import { getToday } from "./settings";
import { syncBatch } from "./sync";
import { listTransactions, updateTransaction } from "./transactions";
import { addWallet, listWallets, syncWallet, syncWallets } from "./wallets";

type Tool = {
  name: string;
  title: string;
  description: string;
  input: z.ZodType;
  write?: boolean;
  /** It talks to servers outside the app. */
  open?: boolean;
  run: (args: never) => Promise<unknown>;
};
const tools: Tool[] = [];
function tool<T extends z.ZodType>(t: Omit<Tool, "input" | "run"> & { input: T; run: (args: z.output<T>) => Promise<unknown> }) {
  tools.push(t as unknown as Tool);
}

const SIGNS = "Amounts are signed: negative is money out, positive is money in.";
const thin = <T,>(points: T[], keep: number) => {
  const step = Math.max(1, Math.ceil(points.length / keep));
  return points.filter((_, i) => (points.length - 1 - i) % step === 0);
};

tool({ name: "get_net_worth", title: "Net worth",
  description: "Current net worth, assets, liabilities, totals by account group, and the trend over a range.",
  input: z.object({ range: s.range.optional() }),
  run: async ({ range }) => {
    const n = await getNetWorth(range ?? "6M");
    return { ...n, points: thin(n.points, 30) };
  } });
tool({ name: "list_accounts", title: "Accounts",
  description: "Accounts with balances, institution, last4, and card limits, utilization and due dates. For credit cards and loans, balance is the amount owed.",
  input: z.object({ kind: z.enum(KINDS).optional(), include_inactive: z.boolean().optional() }),
  run: async (a) => ({ accounts: await listAccounts(a) }) });
tool({ name: "query_transactions", title: "Transactions",
  description: `Search transactions by text, account, category, date, amount, status or review state. ${SIGNS} Returns totals for every match and up to 200 rows. Also lists the category ids.`,
  input: z.object({
    search: z.string().max(200).optional(), account_id: z.array(z.string()).max(50).optional(),
    category_id: z.array(z.string()).max(50).optional().describe('Category ids. "none" finds uncategorized.'),
    from: s.date.optional(), to: s.date.optional(),
    min_amount: z.number().min(0).optional().describe("Smallest amount, ignoring sign"),
    max_amount: z.number().min(0).optional().describe("Largest amount, ignoring sign"),
    status: z.enum(["posted", "pending"]).optional(), recurring: z.boolean().optional(),
    reviewed: z.boolean().optional().describe("false returns the review queue"),
    excluded: z.boolean().optional(), tag: z.string().max(60).optional(),
    kind: z.enum(["expense", "income", "transfer"]).optional(),
    sort: z.string().max(200).optional().describe("For example date:desc or amount:asc"),
    limit: z.number().int().min(1).max(200).optional(), offset: z.number().int().min(0).optional(),
  }),
  run: async (a) => {
    const [t, categories] = await Promise.all([listTransactions({ ...a, limit: a.limit ?? 50 }), listCategories()]);
    return { ...t, categories: categories.map((c) => ({ category_id: c.category_id, name: c.name, kind: c.kind })) };
  } });
tool({ name: "get_budget_status", title: "Budget status",
  description: "Budget, spending, remaining and pace for a month, by category. Defaults to this month.",
  input: z.object({ month: s.month.optional() }), run: ({ month }) => getBudgetStatus(month) });
tool({ name: "get_spending_breakdown", title: "Spending breakdown",
  description: "Spending by category and top merchants for a date range, next to the same number of days before it. Defaults to this month.",
  input: z.object({ from: s.date.optional(), to: s.date.optional() }),
  run: async (a) => {
    const today = await getToday();
    const from = a.from ?? monthStart(today);
    const to = a.to ?? today;
    const [spending, merchants] = await Promise.all([spendingByCategory(from, to), topMerchants(from, to, { limit: 15 })]);
    return { ...spending, merchants };
  } });
tool({ name: "list_recurring", title: "Recurring",
  description: "Recurring bills, subscriptions and income, monthly and yearly totals, and what is due soon.",
  input: z.object({ upcoming_days: z.number().int().min(1).max(366).optional(), status: z.enum(["active", "stopped", "all"]).optional() }),
  run: async (a) => {
    const r = await listRecurrings(a.status ?? "active");
    return { ...r, upcoming: upcomingFrom(r.items, a.upcoming_days ?? 30) };
  } });
tool({ name: "list_bank_alerts", title: "Upcoming card payments",
  description: "Upcoming cash bills and card payments against recorded bank balances. Card due dates are estimated from the stored due day. Does not send notifications.",
  input: z.object({}), run: () => getBankAlerts() });
tool({ name: "update_bank_alert_settings", title: "Upcoming card payment settings",
  description: "Save the checking buffer, transfer lead in business days, or which bank account funds a card.",
  input: z.object({
    buffer: z.number().min(0).max(100000).optional(),
    lead_business_days: z.number().int().min(3).max(14).optional(),
    card: z.object({ card_id: z.string(), funding_account_id: z.string().nullable(), basis: z.enum(["statement", "minimum", "recurring"]), handled_date: s.date.nullable() }).optional(),
  }),
  run: (a) => updateBankAlertSettings(a) });
tool({ name: "list_card_credits", title: "Card credits",
  description: "Card perks and statement credits with used and remaining amounts and expiry dates.",
  input: z.object({ account_id: z.string().optional() }), run: ({ account_id }) => getCardCredits(account_id) });
tool({ name: "get_tax_harvest", title: "Tax-loss harvest",
  description: "Estimate, not tax advice. Harvestable losses as of a date, with wash-sale flags.",
  input: z.object({ as_of: s.date.optional(), method: z.enum(["fifo", "hifo", "specific"]).optional() }),
  run: (a) => import("./tlh").then((m) => m.getTaxHarvest({ asOf: a.as_of, method: a.method })) });
tool({ name: "get_portfolio_holdings", title: "Portfolio",
  description: "Investment value, cost basis, unrealized gains, allocation and every current position.",
  input: z.object({ account_id: z.string().optional(), asset_class: z.string().optional() }),
  run: async (a) => {
    const [{ points: _points, ...portfolio }, holdings] = await Promise.all([getPortfolio("1M"), getHoldings(a)]);
    return { ...portfolio, holdings };
  } });
tool({ name: "query_trades", title: "Trades",
  description: "Search the per-trade ledger. Defaults to the last 365 days. Cash sweeps are left out unless asked for.",
  input: z.object({
    account_id: z.string().optional(), asset: z.string().optional(), side: z.string().optional(),
    asset_class: z.string().optional(), from: s.date.optional(), to: s.date.optional(), search: z.string().max(200).optional(),
    include_cash_sweeps: z.boolean().optional(), limit: z.number().int().min(1).max(500).optional(),
    offset: z.number().int().min(0).optional(),
  }),
  run: async (a) => listTrades({ ...a, from: a.from ?? addDays(await getToday(), -365) }) });
tool({ name: "list_securities", title: "Securities",
  description: "Each security consolidated across accounts: shares, average cost, market value, unrealized and realized gain, total return, and share of the portfolio. History is partial when buys are missing.",
  input: z.object({ account_id: z.string().optional() }),
  run: ({ account_id }) => listSecurities(account_id) });
tool({ name: "list_security_lots", title: "Security lots",
  description: "Every recorded buy and sell for one ticker, or for every ticker when symbol is left out. Does not invent trades.",
  input: z.object({ symbol: z.string().max(40).optional(), account_id: z.string().optional(), side: z.enum(["buy", "sell"]).optional() }),
  run: ({ symbol, account_id, side }) => listLots(symbol, { account_id, side }) });
tool({ name: "get_investment_performance", title: "Investment performance",
  description: "Defaults to calendar 2026 versus SPY. Returns, monthly grid, contributors, benchmark attribution in dollars and basis points, and what the same buys and sells would be worth in the benchmark. Opening values with no trade history are labeled starting buys.",
  input: z.object({
    period: z.enum(PERIODS).optional(),
    account_id: z.string().optional(),
    benchmark: z.enum(COMPARE).optional(),
    symbol: z.string().max(40).optional().describe("When set, returns that security's detail, price history and trade markers."),
  }),
  run: ({ period, account_id, benchmark, symbol }) => symbol
    ? getSecurity(symbol, period ?? "2026", benchmark ?? "SPY")
    : getPerformance(period ?? "2026", account_id, benchmark ?? "SPY") });
tool({ name: "get_investment_counterfactual", title: "Benchmark counterfactual",
  description: "Replay every recorded buy and sell into SPY, or another benchmark, at the same dates and dollar amounts. Defaults to calendar 2026 and SPY. Returns the portfolio comparison, each security, and the timeline. Does not invent trades.",
  input: z.object({
    period: z.enum(PERIODS).optional(),
    account_id: z.string().optional(),
    benchmark: z.enum(COMPARE).optional(),
  }),
  run: ({ period, account_id, benchmark }) => getCounterfactual(benchmark ?? "SPY", period ?? "2026", account_id) });
tool({ name: "upsert_sync_batch", title: "Sync data in", write: true,
  description: `Upsert accounts, balances, transactions, trades, cash_flows and positions in one all-or-nothing call. Safe to repeat: rows are keyed on account_id, transaction_id, trade_key, flow_key and snapshot_key, and a stable key is derived when one is left out. Trades and cash flows already stored are not changed unless update is true. ${SIGNS}`,
  input: s.syncBatchBody, run: (a) => syncBatch(a) });
tool({ name: "update_transaction", title: "Edit a transaction", write: true,
  description: "Change a transaction's category, name, tags, notes, reviewed or excluded flag. Tags replace the current ones.",
  input: z.object({
    transaction_id: s.id, category_id: s.id.nullable().optional(), merchant: z.string().min(1).max(300).optional(),
    tags: z.array(z.string().min(1).max(60)).max(30).optional(), notes: z.string().max(2000).nullable().optional(),
    reviewed: z.boolean().optional(), excluded: z.boolean().optional(),
  }),
  run: ({ transaction_id, ...changes }) => updateTransaction(transaction_id, changes) });
tool({ name: "create_category_rule", title: "Add a rule", write: true,
  description: "Create an auto-categorization rule for new transactions. Set apply_to_existing to also run it over recorded ones; categories picked by hand stay.",
  input: s.ruleBody.extend({ apply_to_existing: z.boolean().optional() }),
  run: async ({ apply_to_existing, ...rule }) => {
    const created = await createRule({ ...rule, add_tags: rule.add_tags ?? [] });
    return { rule: created, applied: apply_to_existing ? await applyRules({ rule_id: created.rule_id }) : null };
  } });

tool({ name: "list_wallets", title: "Crypto wallets",
  description: "Tracked EVM, Solana and Hyperliquid wallets with value, last sync time, status and any error.",
  input: z.object({}), run: () => listWallets() });
tool({ name: "add_wallet", title: "Track a wallet", write: true, open: true,
  description: "Track a crypto wallet by its public address and load its balances, positions and Hyperliquid trades. Never send a private key or recovery phrase.",
  input: s.walletCreate,
  run: async (a) => syncWallet((await addWallet(a)).id) });
tool({ name: "sync_exchanges", title: "Sync exchanges", write: true, open: true,
  description: "Refresh Kraken balances, ledger entries and trades when the read-only key is set. Stays idle when the key is missing.",
  input: z.object({}),
  run: () => syncKraken(true) });
tool({ name: "sync_wallets", title: "Sync wallets", write: true, open: true,
  description: "Refresh one wallet, or every enabled wallet when wallet_id is left out. Safe to repeat. Check last_sync_status and last_sync_error: a chain that fails keeps its last known balance.",
  input: z.object({ wallet_id: s.id.optional() }),
  run: ({ wallet_id }) => (wallet_id ? syncWallet(wallet_id) : syncWallets()) });
tool({ name: "update_recurring", title: "Update recurring", write: true,
  description: "Track, ignore, or rename a recurring series.",
  input: z.object({ recurring_id: z.string(), action: z.enum(["track", "ignore"]).optional(), name: z.string().min(1).max(100).optional() }),
  run: ({ recurring_id, ...body }) => patchRecurring(recurring_id, body) });
tool({ name: "detect_recurring", title: "Detect recurring", write: true,
  description: "Rerun deterministic recurring detection and save the series.",
  input: z.object({}),
  run: () => detectAndSave() });
tool({ name: "list_reimbursements", title: "Reimbursements",
  description: "Employer reimbursement items and outstanding totals.",
  input: z.object({ status: z.enum(["due", "submitted", "reimbursed", "written_off"]).optional() }),
  run: ({ status }) => listReimbursements(status) });
tool({ name: "update_reimbursement", title: "Update reimbursement", write: true,
  description: "Mark a reimbursement due, submitted, reimbursed, or written off.",
  input: z.object({
    reimbursement_id: z.string(),
    status: z.enum(["due", "submitted", "reimbursed", "written_off"]).optional(),
    note: z.string().max(2000).nullable().optional(),
    report_id: z.string().max(100).nullable().optional(),
    deposit_transaction_id: z.string().nullable().optional(),
  }),
  run: ({ reimbursement_id, ...body }) => patchReimbursement(reimbursement_id, body) });
tool({ name: "match_reimbursements", title: "Match reimbursements", write: true,
  description: "Match submitted reimbursements to an incoming deposit.",
  input: z.object({ deposit_transaction_id: z.string().optional(), reimbursement_ids: z.array(z.string()).optional() }),
  run: (body) => matchReimbursements(body) });
tool({ name: "list_opportunities", title: "Savings opportunities",
  description: "Detected savings flags and tips pushed by an assistant.",
  input: z.object({ status: z.enum(["open", "done", "dismissed"]).optional() }),
  run: ({ status }) => listOpportunities(status) });
tool({ name: "create_opportunity", title: "Add savings opportunity", write: true,
  description: "Store a researched savings tip for a recurring series.",
  input: z.object({
    series_id: z.string().nullable().optional(),
    title: z.string().min(1).max(200),
    detail: z.string().max(2000).nullable().optional(),
    est_monthly_savings: z.number().min(0).optional(),
    action_url: z.string().max(500).nullable().optional(),
    status: z.enum(["open", "done", "dismissed"]).optional(),
  }),
  run: (body) => createOpportunity(body) });
tool({ name: "update_opportunity", title: "Update savings opportunity", write: true,
  description: "Mark a savings opportunity done or dismissed, or edit its details.",
  input: z.object({
    opportunity_id: z.string(),
    title: z.string().min(1).max(200).optional(),
    detail: z.string().max(2000).nullable().optional(),
    est_monthly_savings: z.number().min(0).optional(),
    action_url: z.string().max(500).nullable().optional(),
    status: z.enum(["open", "done", "dismissed"]).optional(),
    series_id: z.string().nullable().optional(),
  }),
  run: ({ opportunity_id, ...body }) => patchOpportunity(opportunity_id, body) });
tool({ name: "put_card_benefit_catalog", title: "Load card benefit catalog", write: true,
  description: "Replace the stored card benefit catalog. Usage is computed from transactions.",
  input: z.object({ cards: z.array(z.record(z.string(), z.unknown())) }).passthrough(),
  run: (body) => putCardBenefitCatalog(body as { cards?: never[] }) });
tool({ name: "list_card_benefits", title: "Card benefits",
  description: "Card benefit usage, expiring credits, routing suggestions, and charges with no matching credit.",
  input: z.object({ year: z.number().int().min(2000).max(2100).optional() }),
  run: ({ year }) => getCardBenefits(year) });
tool({ name: "update_card_benefit", title: "Update card benefit", write: true,
  description: "Mark manual usage, snooze a benefit, or mark it don't care.",
  input: z.object({
    benefit_id: z.string(),
    manual_used: z.number().min(0).nullable().optional(),
    snoozed_until: s.date.nullable().optional(),
    dont_care: z.boolean().optional(),
    note: z.string().max(2000).nullable().optional(),
    period: z.string().max(10).optional(),
    manual_status: z.enum(["used", "active", "unused", "unknown", "na"]).nullable().optional(),
  }),
  run: ({ benefit_id, ...body }) => patchCardBenefit(benefit_id, body) });
tool({ name: "put_card_offers", title: "Load card offers", write: true,
  description: "Upsert Amex and Chase offers by issuer and offer id. Missing offers for those issuers are marked expired.",
  input: z.object({ offers: z.array(z.record(z.string(), z.unknown())) }),
  run: (body) => putCardOffers(body as { offers: never[] }) });
tool({ name: "list_card_offers", title: "Card offers",
  description: "Card offers, redeemed matches, and offers at merchants from the last 90 days.",
  input: z.object({ status: z.enum(["available", "added", "redeemed", "expired"]).optional() }),
  run: ({ status }) => listCardOffers(status) });
tool({ name: "set_balance_override", title: "Balance override", write: true,
  description: "Set a manual balance for an account. It wins over the stored balance until a Plaid sync dated after as_of arrives.",
  input: z.object({ account_id: s.id, balance: z.number(), as_of: s.date, note: z.string().max(500).nullable().optional() }),
  run: async ({ account_id, ...body }) => {
    const override = await import("./balance-overrides").then((m) => m.setBalanceOverride(account_id, body));
    return { override, account: await listAccounts({ include_inactive: true }).then((items) => items.find((item) => item.account_id === account_id)) };
  } });
tool({ name: "get_investing_contributions", title: "Investing contributions",
  description: "Money put into investing for one year, by month and platform, split into automatic, manual, and unclassified.",
  input: z.object({ year: z.number().int().optional() }),
  run: ({ year }) => import("./investing-contributions").then((m) => m.getInvestingContributions(year ?? 2026)) });
tool({ name: "save_investing_contribution", title: "Save investing contribution", write: true,
  description: "Add or update a Roth IRA, 401(k), or other contribution that Plaid does not send.",
  input: z.object({
    entry_id: z.string().max(80).optional(),
    account: z.enum(["roth_ira", "401k", "other"]),
    year: z.number().int(),
    month: z.number().int().min(1).max(12).nullable().optional(),
    amount: z.number().positive(),
    automatic: z.boolean(),
    note: z.string().max(500).nullable().optional(),
  }),
  run: (body) => import("./investing-contributions").then((m) => m.saveManualContribution(body)) });
tool({ name: "get_capital_flows", title: "Capital flows",
  description: "Contributions, withdrawals, opening balance, current value, and return for each investment platform. XIRR is omitted when history is incomplete.",
  input: z.object({}),
  run: () => import("./capital").then((m) => m.getCapitalFlows()) });
tool({ name: "set_capital_override", title: "Reclassify capital flow", write: true,
  description: "Mark one bank transaction as a capital contribution to a destination, or put it back in spending.",
  input: z.object({ transaction_id: s.id, treat_as: z.enum(["capital", "spending"]), destination_id: z.string().max(40).nullable().optional() }),
  run: (a) => import("./capital").then((m) => m.setCapitalOverride(a.transaction_id, a)) });
tool({ name: "list_grok_savings", title: "Grok savings",
  description: "Running tally of money saved or earned by acting on a suggestion, with one-time total, annual run-rate, month, and year-to-date.",
  input: z.object({}),
  run: () => import("./grok-savings").then((m) => m.listGrokSavings()) });
tool({ name: "create_grok_savings", title: "Add Grok savings", write: true,
  description: "Record an action that was actually taken. Type is subscription, yield, refund, tax, or spending. Status is estimate or confirmed.",
  input: z.object({
    date: s.date, action: z.string().min(1).max(500), annual_value_usd: z.number().optional(), one_time_value_usd: z.number().optional(),
    basis: z.string().min(1).max(1000), status: z.enum(["estimate", "confirmed"]).optional(),
    type: z.enum(["subscription", "yield", "refund", "tax", "spending"]),
    category: z.string().max(80).nullable().optional(), replaced_by_tidewater: z.boolean().optional(),
  }),
  run: (a) => import("./grok-savings").then((m) => m.createGrokSavings(a)) });
tool({ name: "update_grok_savings", title: "Update Grok savings", write: true,
  description: "Change a savings entry, including flipping an estimate to confirmed with the real number.",
  input: z.object({
    entry_id: z.string(), date: s.date.optional(), action: z.string().min(1).max(500).optional(),
    annual_value_usd: z.number().optional(), one_time_value_usd: z.number().optional(), basis: z.string().min(1).max(1000).optional(),
    status: z.enum(["estimate", "confirmed"]).optional(), type: z.enum(["subscription", "yield", "refund", "tax", "spending"]).optional(),
    category: z.string().max(80).nullable().optional(), replaced_by_tidewater: z.boolean().optional(),
  }),
  run: ({ entry_id, ...body }) => import("./grok-savings").then((m) => m.updateGrokSavings(entry_id, body)) });
tool({ name: "update_card_offer", title: "Update card offer", write: true,
  description: "Mark a card offer enrolled, redeemed, or expired.",
  input: z.object({
    offer_id: z.string(),
    enrolled: z.boolean().optional(),
    status: z.enum(["available", "added", "redeemed", "expired"]).optional(),
    account_id: z.string().nullable().optional(),
  }),
  run: ({ offer_id, ...body }) => patchCardOffer(offer_id, body) });
tool({ name: "list_money_findings", title: "Money-back findings",
  description: "Scan transactions for duplicate charges, refunds not received after 14 days, and return windows closing within 7 days.",
  input: z.object({}),
  run: () => import("./money-back").then((m) => m.scanMoneyBack()) });
tool({ name: "update_money_finding", title: "Update money-back finding", write: true,
  description: "Set a finding to open, dismissed, claimed, or recovered. A recovered amount is recorded once as a refund in Grok savings.",
  input: z.object({ finding_id: z.string(), status: z.enum(["open", "dismissed", "claimed", "recovered"]).optional(), recovered: z.number().min(0).optional() }),
  run: ({ finding_id, ...body }) => import("./money-back").then((m) => m.patchFinding(finding_id, body)) });
tool({ name: "mark_expected_refund", title: "Mark expected refund", write: true,
  description: "Record a return or refund that should post as a credit. It becomes a finding if no matching credit arrives within 14 days.",
  input: z.object({ merchant: z.string().min(1).max(200), amount: z.number().positive(), marked_on: s.date.optional(), note: z.string().max(500).nullable().optional(), transaction_id: s.id.nullable().optional() }),
  run: (body) => import("./money-back").then((m) => m.markExpectedRefund(body)) });
tool({ name: "save_duplicate_rule", title: "Never a duplicate", write: true,
  description: "Mark a merchant as never a duplicate, or clear that rule. Open duplicate findings for the merchant are dismissed.",
  input: z.object({ merchant: z.string().min(1).max(200), never_duplicate: z.boolean() }),
  run: (body) => import("./money-back").then((m) => m.saveDuplicateRule(body)) });
tool({ name: "list_return_windows", title: "Return windows",
  description: "Merchant return-window days. The default is 30 when a merchant is not listed.",
  input: z.object({}),
  run: () => import("./money-back").then((m) => m.listReturnWindows()) });
tool({ name: "save_return_window", title: "Save return window", write: true,
  description: "Set how many days a merchant allows for returns.",
  input: z.object({ merchant: z.string().min(1).max(80), days: z.number().int().positive() }),
  run: ({ merchant, days }) => import("./money-back").then((m) => m.saveReturnWindow(merchant, days)) });
tool({ name: "list_trials", title: "Free trials",
  description: "Tracked free trials. Active trials ending within 3 days are flagged.",
  input: z.object({}),
  run: () => import("./money-back").then((m) => m.listTrials()) });
tool({ name: "save_trial", title: "Save free trial", write: true,
  description: "Add or update a trial parsed from email. A later charge from the same merchant marks an active trial converted.",
  input: z.object({
    trial_id: z.string().max(80).optional(), service: z.string().min(1).max(200), started_on: s.date.nullable().optional(),
    ends_on: s.date, price_after: z.number().min(0).nullable().optional(), card: z.string().max(80).nullable().optional(),
    status: z.enum(["active", "canceled", "converted"]).optional(), note: z.string().max(500).nullable().optional(),
  }),
  run: (body) => import("./money-back").then((m) => m.saveTrial(body)) });
tool({ name: "list_price_watches", title: "Price watch",
  description: "Watched purchases and flights, with the latest checked price, potential savings, and the action for that type.",
  input: z.object({}),
  run: () => import("./money-back").then((m) => m.listPriceWatches()) });
tool({ name: "save_price_watch", title: "Save price watch", write: true,
  description: "Watch a recent purchase or a booked flight. This only records the watch.",
  input: z.object({
    watch_id: z.string().max(80).optional(), kind: z.enum(["purchase", "flight"]), item: z.string().max(200).nullable().optional(),
    merchant: z.string().max(200).nullable().optional(), airline: z.string().max(80).nullable().optional(), confirmation: z.string().max(40).nullable().optional(),
    route: z.string().max(80).nullable().optional(), depart_on: s.date.nullable().optional(), return_on: s.date.nullable().optional(),
    fare_brand: z.string().max(80).nullable().optional(), price_paid: z.number().positive(), url: z.string().max(500).nullable().optional(),
    return_by: s.date.nullable().optional(), refundable: z.boolean().nullable().optional(), changeable: z.boolean().nullable().optional(), basic_economy: z.boolean().optional(),
  }),
  run: (body) => import("./money-back").then((m) => m.savePriceWatch(body)) });
tool({ name: "check_price_watch", title: "Check price watch", write: true,
  description: "Store a newly observed price and append it to the watch history.",
  input: z.object({ watch_id: z.string(), price: z.number().min(0) }),
  run: ({ watch_id, price }) => import("./money-back").then((m) => m.checkPrice(watch_id, price)) });
tool({ name: "list_settlements", title: "Settlements",
  description: "Class-action settlement candidates and their status.",
  input: z.object({}),
  run: () => import("./money-back").then((m) => m.listSettlements()) });
tool({ name: "save_settlement", title: "Save settlement", write: true,
  description: "Add or update a settlement. Status is candidate, filed, paid, or dismissed. This does not file a claim.",
  input: z.object({
    settlement_id: z.string().max(80).optional(), name: z.string().min(1).max(200), url: z.string().max(500).nullable().optional(),
    deadline: s.date.nullable().optional(), eligibility: z.string().max(1000).nullable().optional(), proof_needed: z.string().max(500).nullable().optional(),
    estimated_payout: z.number().min(0).nullable().optional(), status: z.enum(["candidate", "filed", "paid", "dismissed"]).optional(),
  }),
  run: (body) => import("./money-back").then((m) => m.saveSettlement(body)) });

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const descriptors = tools.map((t) => {
  const { $schema: _drop, ...inputSchema } = z.toJSONSchema(t.input, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  return {
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema,
    annotations: { readOnlyHint: !t.write, destructiveHint: false, idempotentHint: !["create_category_rule", "add_wallet"].includes(t.name), openWorldHint: t.open ?? false },
  };
});

const message = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
});
type Reply = { jsonrpc: "2.0"; id: string | number | null; result?: unknown; error?: { code: number; message: string } };

async function dispatch(raw: unknown): Promise<Reply | null> {
  const parsed = message.safeParse(raw);
  if (!parsed.success) return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Not a JSON-RPC 2.0 message" } };
  const { id, method, params = {} } = parsed.data;
  // Notifications and responses from the client get no reply.
  if (id === undefined || id === null || !method) return null;
  const ok = (result: unknown): Reply => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, text: string): Reply => ({ jsonrpc: "2.0", id, error: { code, message: text } });
  switch (method) {
    case "initialize": {
      const asked = String(params.protocolVersion ?? "");
      return ok({
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "personal-finance", title: "Personal finance", version: "1.0.0" },
        instructions: `Reads and updates one person's finances. ${SIGNS} Balances of credit cards and loans are the amount owed. Rows whose source is "sample" are invented demo data.`,
      });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: descriptors });
    case "tools/call": {
      const t = tools.find((x) => x.name === params.name);
      if (!t) return fail(-32602, `Unknown tool: ${String(params.name)}`);
      try {
        const result = await t.run(t.input.parse(params.arguments ?? {}) as never);
        return ok({ content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result });
      } catch (error) {
        const e = toApiError(error);
        return ok({ content: [{ type: "text", text: `${e.message}${e.details ? ` ${JSON.stringify(e.details)}` : ""}` }], isError: true });
      }
    }
    default:
      return fail(-32601, `Unknown method: ${method}`);
  }
}

/** Streamable HTTP without sessions: every POST is answered with plain JSON. */
export async function handleMcp(request: Request): Promise<Response> {
  const headers = { "cache-control": "private, no-store" };
  try {
    await authorize(request);
    if (request.method !== "POST") {
      return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Use POST" } }, { status: 405, headers: { ...headers, allow: "POST" } });
    }
    const body = await readJson(request);
    await ensureSeeded();
    await restoreRetiredAccounts();
    await ensureHyperliquidDedupe();
    if (Array.isArray(body)) {
      if (body.length === 0 || body.length > 20) throw badRequest("Send 1 to 20 messages in a batch");
      const replies: Reply[] = [];
      for (const m of body) {
        const reply = await dispatch(m);
        if (reply) replies.push(reply);
      }
      return replies.length ? Response.json(replies, { headers }) : new Response(null, { status: 202, headers });
    }
    const reply = await dispatch(body);
    return reply ? Response.json(reply, { headers }) : new Response(null, { status: 202, headers });
  } catch (error) {
    const e = toApiError(error);
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: e.status === 401 ? -32001 : -32000, message: e.message } },
      { status: e.status, headers: e.status === 401 ? { ...headers, "www-authenticate": "Bearer" } : headers });
  }
}
