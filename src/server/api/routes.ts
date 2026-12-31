import { z } from "zod";
import { monthStart, rangeStart } from "@/lib/dates";
import * as accounts from "../accounts";
import { ask, EXAMPLES } from "../ask";
import type { Caller } from "../auth";
import { getBankAlerts, updateBankAlertSettings } from "../bank-alerts";
import * as budgets from "../budgets";
import { flowBetween, monthlyCashFlow, spendingByCategory, topMerchants } from "../cashflow";
import * as cardBenefits from "../card-benefits";
import * as cardOffers from "../card-offers";
import * as categories from "../categories";
import * as credits from "../credits";
import { badRequest } from "../errors";
import { exportTable, exportTransactions, EXPORTS, type ExportTable } from "../export";
import { getInsights } from "../insights";
import * as goals from "../goals";
import * as investments from "../investments";
import * as securities from "../securities";
import { getNetWorth } from "../networth";
import { getOverview } from "../overview";
import * as opportunities from "../opportunities";
import * as recurring from "../recurring";
import * as reimbursements from "../reimbursements";
import * as rules from "../rules";
import * as seed from "../seed";
import { getSetting, getToday, setSetting } from "../settings";
import { syncKraken } from "../kraken";
import { listRuns, syncBatch } from "../sync";
import * as transactions from "../transactions";
import * as wallets from "../wallets";
import * as s from "./schemas";

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type Args<Q, B> = { query: Q; body: B; params: Record<string, string>; caller: Caller };
export type Route = {
  method: Method;
  path: string;
  tag: string;
  summary: string;
  description?: string;
  query?: z.ZodType;
  body?: z.ZodType;
  csv?: boolean;
  form?: boolean;
  handler: (args: Args<never, never>) => Promise<unknown>;
};

export const routes: Route[] = [];

function route<Q extends z.ZodType, B extends z.ZodType>(
  spec: Omit<Route, "handler" | "query" | "body"> & {
    query?: Q;
    body?: B;
    handler: (args: Args<z.output<Q>, z.output<B>>) => Promise<unknown>;
  },
) {
  routes.push(spec as unknown as Route);
}

const none = z.object({});
const rangeQuery = z.object({ range: s.range.optional() });

/* ---- overview and analytics ---- */

route({ method: "GET", path: "/overview", tag: "Analytics", summary: "Everything on the dashboard", query: rangeQuery,
  handler: ({ query }) => getOverview(query.range ?? "6M") });
route({ method: "GET", path: "/net-worth", tag: "Analytics", summary: "Net worth, its history and totals by account group",
  query: rangeQuery, handler: ({ query }) => getNetWorth(query.range ?? "6M") });
route({ method: "GET", path: "/analytics/cash-flow", tag: "Analytics", summary: "Income, spending and savings rate by month",
  query: z.object({ months: s.int(1, 60).optional(), include_excluded: s.flag.optional() }),
  handler: async ({ query }) => ({ months: await monthlyCashFlow(query.months ?? 12, query.include_excluded ?? false) }) });
route({ method: "GET", path: "/analytics/spending", tag: "Analytics",
  summary: "Spending by category and merchant, next to the period before",
  query: z.object({ from: s.date.optional(), to: s.date.optional(), category_id: s.id.optional(), include_excluded: s.flag.optional() }),
  handler: async ({ query }) => {
    const today = await getToday();
    const from = query.from ?? monthStart(today);
    const to = query.to ?? today;
    if (from > to) throw badRequest("from is after to");
    const [spending, merchants, flow] = await Promise.all([
      spendingByCategory(from, to, undefined, query.include_excluded ?? false),
      topMerchants(from, to, { category_id: query.category_id, limit: 15, include_excluded: query.include_excluded ?? false }),
      flowBetween(from, to, query.include_excluded ?? false),
    ]);
    return { ...spending, merchants, income: flow.income, net: flow.net, excluded_spending: flow.excluded_spending };
  } });
route({ method: "GET", path: "/insights", tag: "Analytics",
  summary: "Spending anomalies, subscription changes, unused credits and savings", handler: () => getInsights() });
route({ method: "POST", path: "/ask", tag: "Analytics", summary: "Answer a plain-English question about the data",
  description: "Matches the question to a built-in query. No language model is involved.",
  body: z.object({ question: z.string().trim().min(1).max(300) }), handler: ({ body }) => ask(body.question) });
route({ method: "GET", path: "/ask/examples", tag: "Analytics", summary: "Questions to try", handler: async () => ({ examples: EXAMPLES }) });

/* ---- accounts ---- */
route({ method: "GET", path: "/bank-alerts", tag: "Accounts", summary: "Upcoming payment and checking balance alerts",
  handler: () => getBankAlerts() });
route({ method: "PATCH", path: "/bank-alerts/settings", tag: "Accounts", summary: "Set transfer lead time, cash buffer or card funding",
  body: z.object({
    buffer: z.number().min(0).max(100000).optional(),
    lead_business_days: z.number().int().min(3).max(14).optional(),
    card: z.object({ card_id: s.id, funding_account_id: s.id.nullable(), basis: z.enum(["statement", "minimum", "recurring"]),
      handled_date: s.date.nullable() }).optional(),
  }), handler: ({ body }) => updateBankAlertSettings(body) });

route({ method: "GET", path: "/accounts", tag: "Accounts", summary: "List accounts with balances",
  query: z.object({ kind: z.enum(accounts.KINDS).optional(), include_inactive: s.flag.optional(), range: s.range.optional() }),
  handler: async ({ query }) => {
    const today = await getToday();
    const since = query.range ? (rangeStart(query.range, today) ?? "0001-01-01") : undefined;
    const items = await accounts.listAccounts({ kind: query.kind, include_inactive: query.include_inactive, since });
    return { items: query.range ? items.map((a) => ({ ...a, change: a.change_30d, change_range: query.range })) : items };
  } });
route({ method: "POST", path: "/accounts", tag: "Accounts", summary: "Add an account", body: s.accountCreate,
  handler: ({ body }) => accounts.createAccount(body) });
route({ method: "GET", path: "/accounts/{account_id}", tag: "Accounts", summary: "One account with its balance history",
  handler: ({ params }) => accounts.getAccount(params.account_id) });
route({ method: "PATCH", path: "/accounts/{account_id}", tag: "Accounts", summary: "Edit an account or record today's balance",
  body: s.accountPatch, handler: ({ params, body }) => accounts.updateAccount(params.account_id, body) });
route({ method: "DELETE", path: "/accounts/{account_id}", tag: "Accounts",
  summary: "Delete an account and everything recorded against it",
  handler: ({ params }) => accounts.deleteAccount(params.account_id) });
route({ method: "POST", path: "/accounts/{account_id}/balance-override", tag: "Accounts", summary: "Set a manual balance override",
  description: "The override wins over the stored balance until a Plaid balance dated after as_of arrives.",
  body: z.object({ balance: z.number(), as_of: s.date, note: z.string().max(500).nullable().optional() }),
  handler: async ({ params, body }) => {
    const override = await import("../balance-overrides").then((m) => m.setBalanceOverride(params.account_id, body));
    return { override, account: await accounts.getAccount(params.account_id) };
  } });

/* ---- crypto wallets ---- */

route({ method: "GET", path: "/wallets", tag: "Wallets", summary: "Tracked crypto wallets with their value and last sync",
  handler: () => wallets.listWallets() });
route({ method: "POST", path: "/wallets", tag: "Wallets", summary: "Track a crypto wallet by its public address",
  description: "Adds it without loading anything. Call its sync endpoint next. Adding a wallet already on the list answers 409.",
  body: s.walletCreate, handler: ({ body }) => wallets.addWallet(body) });
route({ method: "POST", path: "/wallets/sync", tag: "Wallets", summary: "Sync every enabled wallet",
  description: "Answers 200 even when a wallet fails. Check last_sync_status and last_sync_error on each. Call it again when waiting is above 0.",
  body: none, handler: () => wallets.syncWallets() });
route({ method: "GET", path: "/wallets/{wallet_id}", tag: "Wallets", summary: "One wallet",
  handler: ({ params }) => wallets.getWallet(params.wallet_id) });
route({ method: "PATCH", path: "/wallets/{wallet_id}", tag: "Wallets", summary: "Change a wallet's label, chains or enabled flag",
  description: "New chains count from the next sync.",
  body: s.walletPatch, handler: ({ params, body }) => wallets.updateWallet(params.wallet_id, body) });
route({ method: "DELETE", path: "/wallets/{wallet_id}", tag: "Wallets",
  summary: "Stop tracking a wallet and delete its account, balances, positions and trades",
  handler: ({ params }) => wallets.removeWallet(params.wallet_id) });
route({ method: "POST", path: "/wallets/{wallet_id}/sync", tag: "Wallets", summary: "Read a wallet's balances, positions and trades now",
  description: "Answers 200 even when a blockchain server fails: last_sync_status is ok, partial or error, and last_sync_error says why. Whatever failed keeps its last known balance.",
  body: none, handler: ({ params }) => wallets.syncWallet(params.wallet_id) });

/* ---- transactions ---- */

route({ method: "GET", path: "/transactions", tag: "Transactions", summary: "Search and filter transactions",
  query: s.transactionQuery, handler: ({ query }) => transactions.listTransactions(query) });
route({ method: "GET", path: "/transactions/export.csv", tag: "Transactions", summary: "Download matching transactions as CSV",
  query: s.transactionQuery, csv: true, handler: ({ query }) => exportTransactions(query) });
route({ method: "POST", path: "/transactions", tag: "Transactions", summary: "Add a transaction", body: s.transactionCreate,
  handler: ({ body }) => transactions.createTransaction(body) });
route({ method: "POST", path: "/transactions/bulk", tag: "Transactions", summary: "Make the same change to many transactions",
  body: s.transactionBulk, handler: ({ body }) => transactions.updateTransactions(body.transaction_ids, body.changes) });
route({ method: "POST", path: "/transactions/bulk-delete", tag: "Transactions", summary: "Delete many transactions",
  body: z.object({ transaction_ids: z.array(s.id).min(1).max(5000) }),
  handler: ({ body }) => transactions.deleteTransactions(body.transaction_ids) });
route({ method: "GET", path: "/transactions/{transaction_id}", tag: "Transactions", summary: "One transaction",
  handler: ({ params }) => transactions.getTransaction(params.transaction_id) });
route({ method: "PATCH", path: "/transactions/{transaction_id}", tag: "Transactions", summary: "Edit a transaction",
  body: s.transactionPatch, handler: ({ params, body }) => transactions.updateTransaction(params.transaction_id, body) });
route({ method: "PUT", path: "/transactions/{transaction_id}/splits", tag: "Transactions",
  summary: "Split a transaction across categories", body: s.splitsBody,
  handler: ({ params, body }) => transactions.setSplits(params.transaction_id, body.splits) });
route({ method: "DELETE", path: "/transactions/{transaction_id}", tag: "Transactions", summary: "Delete a transaction",
  handler: async ({ params }) => {
    await transactions.getTransaction(params.transaction_id);
    return transactions.deleteTransactions([params.transaction_id]);
  } });
route({ method: "GET", path: "/tags", tag: "Transactions", summary: "Tags in use",
  handler: async () => ({ items: await transactions.listTags() }) });

/* ---- categories and rules ---- */

route({ method: "GET", path: "/categories", tag: "Categories", summary: "List categories",
  handler: async () => ({ items: await categories.listCategories() }) });
route({ method: "POST", path: "/categories", tag: "Categories", summary: "Add a category", body: s.categoryCreate,
  handler: ({ body }) => categories.createCategory(body) });
route({ method: "PATCH", path: "/categories/{category_id}", tag: "Categories", summary: "Edit a category",
  body: s.categoryPatch, handler: ({ params, body }) => categories.updateCategory(params.category_id, body) });
route({ method: "DELETE", path: "/categories/{category_id}", tag: "Categories",
  summary: "Delete a category, moving its transactions to another or leaving them uncategorized",
  query: z.object({ move_to: s.id.optional() }),
  handler: ({ params, query }) => categories.deleteCategory(params.category_id, query.move_to) });
route({ method: "GET", path: "/rules", tag: "Rules", summary: "List auto-categorization rules",
  handler: async () => ({ items: await rules.listRules() }) });
route({ method: "POST", path: "/rules", tag: "Rules", summary: "Add a rule",
  description: "New transactions run through it. Use the apply endpoint for ones already recorded.", body: s.ruleBody,
  handler: ({ body }) => rules.createRule({ ...body, add_tags: body.add_tags ?? [] }) });
route({ method: "POST", path: "/rules/apply", tag: "Rules", summary: "Apply every rule to recorded transactions",
  body: s.ruleApply, handler: ({ body }) => rules.applyRules(body) });
route({ method: "PATCH", path: "/rules/{rule_id}", tag: "Rules", summary: "Edit a rule", body: s.ruleBody,
  handler: ({ params, body }) => rules.updateRule(params.rule_id, body) });
route({ method: "DELETE", path: "/rules/{rule_id}", tag: "Rules", summary: "Delete a rule",
  handler: ({ params }) => rules.deleteRule(params.rule_id) });
route({ method: "POST", path: "/rules/{rule_id}/apply", tag: "Rules", summary: "Apply one rule to recorded transactions",
  body: s.ruleApply, handler: ({ params, body }) => rules.applyRules({ ...body, rule_id: params.rule_id }) });

/* ---- budgets, recurring, credits ---- */

route({ method: "GET", path: "/budgets", tag: "Budgets", summary: "Budget status for a month",
  query: z.object({ month: s.month.optional() }), handler: ({ query }) => budgets.getBudgetStatus(query.month) });
route({ method: "GET", path: "/budgets/suggestions", tag: "Budgets", summary: "Suggested monthly amounts from recent spending",
  handler: () => budgets.suggestBudgets() });
route({ method: "PUT", path: "/budgets", tag: "Budgets", summary: "Set a category's budget", body: s.budgetBody,
  handler: ({ body }) => budgets.setBudget(body) });
route({ method: "DELETE", path: "/budgets/{category_id}", tag: "Budgets", summary: "Remove a category's budget from a month on",
  query: z.object({ month: s.month.optional() }),
  handler: ({ params, query }) => budgets.deleteBudget(params.category_id, query.month) });

route({ method: "GET", path: "/recurring", tag: "Recurring", summary: "Recurring bills, subscriptions and income with totals",
  handler: () => recurring.getRecurring() });
route({ method: "GET", path: "/recurrings", tag: "Recurring", summary: "Detected recurring series",
  description: "Active, stopped, or all series. status defaults to active. Existing /recurring stays available.",
  query: z.object({ status: z.enum(["active", "stopped", "all"]).optional() }),
  handler: ({ query }) => recurring.listRecurrings(query.status ?? "active") });
route({ method: "POST", path: "/recurrings/detect", tag: "Recurring", summary: "Rerun recurring detection and save the series",
  description: "Deterministic merchant, amount, and cadence rules over the full transaction history. Safe to call again. The Recurring page reads the saved rows.",
  handler: () => recurring.detectAndSave() });
route({ method: "PATCH", path: "/recurrings/{recurring_id}", tag: "Recurring", summary: "Track, ignore, or rename a recurring series",
  body: z.object({
    action: z.enum(["track", "ignore"]).optional(),
    name: z.string().min(1).max(100).optional(),
    reimbursable: z.boolean().optional(),
    reimburser: z.string().max(100).nullable().optional(),
    unused: z.boolean().optional(),
  }),
  handler: ({ params, body }) => recurring.patchRecurring(params.recurring_id, body) });
route({ method: "GET", path: "/reimbursements", tag: "Recurring", summary: "Employer reimbursement items",
  query: z.object({ status: z.enum(["due", "submitted", "reimbursed", "written_off"]).optional() }),
  handler: ({ query }) => reimbursements.listReimbursements(query.status) });
route({ method: "POST", path: "/reimbursements/match", tag: "Recurring", summary: "Match reimbursement deposits",
  description: "Auto-matches submitted items to an incoming deposit, or links the given items to one deposit.",
  body: z.object({ deposit_transaction_id: z.string().optional(), reimbursement_ids: z.array(z.string()).optional() }),
  handler: ({ body }) => reimbursements.matchReimbursements(body) });
route({ method: "PATCH", path: "/reimbursements/{reimbursement_id}", tag: "Recurring", summary: "Update a reimbursement item",
  body: z.object({
    status: z.enum(["due", "submitted", "reimbursed", "written_off"]).optional(),
    note: z.string().max(2000).nullable().optional(),
    report_id: z.string().max(100).nullable().optional(),
    deposit_transaction_id: z.string().nullable().optional(),
  }),
  handler: ({ params, body }) => reimbursements.patchReimbursement(params.reimbursement_id, body) });
route({ method: "GET", path: "/opportunities", tag: "Recurring", summary: "Savings opportunities",
  query: z.object({ status: z.enum(["open", "done", "dismissed"]).optional() }),
  handler: ({ query }) => opportunities.listOpportunities(query.status) });
route({ method: "POST", path: "/opportunities", tag: "Recurring", summary: "Add a savings opportunity",
  body: z.object({
    series_id: z.string().nullable().optional(),
    title: z.string().min(1).max(200),
    detail: z.string().max(2000).nullable().optional(),
    est_monthly_savings: z.number().min(0).optional(),
    action_url: z.string().max(500).nullable().optional(),
    status: z.enum(["open", "done", "dismissed"]).optional(),
  }),
  handler: ({ body }) => opportunities.createOpportunity(body) });
route({ method: "PATCH", path: "/opportunities/{opportunity_id}", tag: "Recurring", summary: "Update a savings opportunity",
  body: z.object({
    title: z.string().min(1).max(200).optional(),
    detail: z.string().max(2000).nullable().optional(),
    est_monthly_savings: z.number().min(0).optional(),
    action_url: z.string().max(500).nullable().optional(),
    status: z.enum(["open", "done", "dismissed"]).optional(),
    series_id: z.string().nullable().optional(),
  }),
  handler: ({ params, body }) => opportunities.patchOpportunity(params.opportunity_id, body) });
route({ method: "GET", path: "/recurring/upcoming", tag: "Recurring", summary: "Due dates in the coming days",
  query: z.object({ days: s.int(1, 366).optional() }),
  handler: async ({ query }) => ({ items: recurring.upcomingFrom(await recurring.listRecurring("active"), query.days ?? 30) }) });
route({ method: "GET", path: "/recurring/suggestions", tag: "Recurring", summary: "Repeating charges that are not tracked yet",
  handler: async () => ({ items: await recurring.detectRecurring() }) });
route({ method: "GET", path: "/recurring/month", tag: "Recurring", summary: "Paid, still due, and price changes for this month",
  handler: () => recurring.recurringMonth() });
route({ method: "POST", path: "/recurring", tag: "Recurring", summary: "Track a recurring item", body: s.recurringCreate,
  handler: ({ body }) => recurring.saveRecurring(null, body) });
route({ method: "GET", path: "/recurring/{recurring_id}", tag: "Recurring", summary: "One recurring item",
  handler: ({ params }) => recurring.getRecurringItem(params.recurring_id) });
route({ method: "PATCH", path: "/recurring/{recurring_id}", tag: "Recurring", summary: "Edit, pause or cancel a recurring item",
  body: s.recurringPatch, handler: ({ params, body }) => recurring.saveRecurring(params.recurring_id, body) });
route({ method: "DELETE", path: "/recurring/{recurring_id}", tag: "Recurring", summary: "Stop tracking a recurring item",
  handler: ({ params }) => recurring.deleteRecurring(params.recurring_id) });

route({ method: "GET", path: "/card-credits", tag: "Card credits", summary: "Card perks with used and remaining amounts",
  query: z.object({ account_id: s.id.optional() }), handler: ({ query }) => credits.getCardCredits(query.account_id) });
route({ method: "POST", path: "/card-credits", tag: "Card credits", summary: "Track a card credit", body: s.creditCreate,
  handler: ({ body }) => credits.saveCardCredit(null, body) });
route({ method: "GET", path: "/card-credits/{credit_id}", tag: "Card credits", summary: "One card credit",
  handler: ({ params }) => credits.getCardCredit(params.credit_id) });
route({ method: "PATCH", path: "/card-credits/{credit_id}", tag: "Card credits", summary: "Edit a card credit or record its use",
  body: s.creditPatch, handler: ({ params, body }) => credits.saveCardCredit(params.credit_id, body) });
route({ method: "DELETE", path: "/card-credits/{credit_id}", tag: "Card credits", summary: "Stop tracking a card credit",
  handler: ({ params }) => credits.deleteCardCredit(params.credit_id) });
route({ method: "PUT", path: "/card-benefits/catalog", tag: "Card benefits", summary: "Replace the card benefit catalog",
  description: "Stores cards and benefits. Precomputed usage, misrouted, and expiring fields are ignored.",
  body: z.object({
    cards: z.array(z.object({
      account_id: z.union([z.string(), z.number()]).transform(String),
      name: z.string().nullable().optional(),
      mask: z.union([z.string(), z.number()]).nullable().optional().transform((v) => (v == null ? v : String(v))),
      product: z.string().nullable().optional(),
      annual_fee: z.union([z.number(), z.string()]).nullable().optional(),
      benefits: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
      earn_rates: z.unknown().optional(),
    }).passthrough()),
  }).passthrough(),
  handler: ({ body }) => cardBenefits.putCardBenefitCatalog(body) });
route({ method: "GET", path: "/card-benefits", tag: "Card benefits", summary: "Card benefit usage for a year",
  query: z.object({ year: s.int(2000, 2100).optional() }),
  handler: ({ query }) => cardBenefits.getCardBenefits(query.year) });
route({ method: "PATCH", path: "/card-benefits/{benefit_id}", tag: "Card benefits", summary: "Mark manual usage, snooze, or don't care",
  body: z.object({
    manual_used: z.number().min(0).nullable().optional(),
    snoozed_until: s.date.nullable().optional(),
    dont_care: z.boolean().optional(),
    note: z.string().max(2000).nullable().optional(),
    period: z.string().max(10).optional(),
    manual_status: z.enum(["used", "active", "unused", "unknown", "na"]).nullable().optional(),
  }),
  handler: ({ params, body }) => cardBenefits.patchCardBenefit(params.benefit_id, body) });
route({ method: "PUT", path: "/card-offers", tag: "Card offers", summary: "Replace the current card offers for each issuer",
  description: "Upserts by issuer and offer id. Offers missing from an issuer in this payload are marked expired.",
  body: z.object({
    offers: z.array(z.object({
      id: z.union([z.string(), z.number()]).optional(),
      offer_id: z.union([z.string(), z.number()]).optional(),
      account_id: z.string().nullable().optional(),
      issuer: z.string(),
      merchant: z.string().optional(),
      headline: z.string().optional(),
      spend_threshold: z.number().optional(),
      reward_amount: z.number().optional(),
      reward_type: z.string().optional(),
      expires_at: z.string().nullable().optional(),
      enrolled: z.boolean().optional(),
      status: z.enum(["available", "added", "redeemed", "expired"]).optional(),
      source: z.string().nullable().optional(),
    }).passthrough()),
  }).passthrough(),
  handler: ({ body }) => cardOffers.putCardOffers(body) });
route({ method: "GET", path: "/card-offers", tag: "Card offers", summary: "Card offers, with matches to recent spending",
  query: z.object({ status: z.enum(["available", "added", "redeemed", "expired"]).optional() }),
  handler: ({ query }) => cardOffers.listCardOffers(query.status) });
route({ method: "PATCH", path: "/card-offers/{offer_id}", tag: "Card offers", summary: "Update a card offer",
  body: z.object({
    enrolled: z.boolean().optional(),
    status: z.enum(["available", "added", "redeemed", "expired"]).optional(),
    account_id: z.string().nullable().optional(),
  }),
  handler: ({ params, body }) => cardOffers.patchCardOffer(params.offer_id, body) });

/* ---- investments ---- */

route({ method: "GET", path: "/investments/period", tag: "Investments", summary: "Period profit and loss from daily prices when they exist",
  query: z.object({ period: z.enum(["1D", "7D", "1M", "6M", "YTD", "ALL"]).optional(), account_id: s.id.optional() }),
  handler: ({ query }) => import("../period-pnl").then((m) => m.getPeriodPnl(query.period ?? "1M", query.account_id)) });
route({ method: "POST", path: "/import/cointracker", tag: "Investments", summary: "Import a CoinTracker transaction export",
  description: "Multipart field file. Optional wallet_prefix, default Coinbase,Kraken. Rebuilds open lots and holdings. Safe to re-run.",
  form: true,
  handler: ({ body }) => import("../cointracker").then((m) => m.importCointracker(body as { csv: string; wallet_prefix: string })) });
route({ method: "POST", path: "/import/holdings-snapshot", tag: "Investments", summary: "Set exact holdings from a broker snapshot",
  description: "Official quantities and cost basis win. CoinTracker lots keep their dates and are scaled to these totals. account_id may be kraken.",
  body: z.object({
    account_id: s.id,
    as_of: s.date,
    source: z.string().min(1).max(80),
    positions: z.array(z.object({
      asset: z.string().min(1).max(40),
      quantity: z.number(),
      cost_basis: z.number(),
      average_entry_price: z.number().optional(),
    })).min(1).max(500),
  }),
  handler: ({ body }) => import("../cointracker").then((m) => m.applyHoldingsSnapshot(body)) });
route({ method: "POST", path: "/investments/lots/import", tag: "Investments", summary: "Import Fidelity lot exports or Robinhood activity",
  body: z.object({ csv: z.string().min(1).max(2_000_000), account_id: s.id, filename: z.string().max(200).optional() }),
  handler: ({ body }) => import("../lot-import").then((m) => m.importLotCsv(body)) });
route({ method: "GET", path: "/investments/open-lots", tag: "Investments", summary: "Open lots for one holding",
  query: z.object({ asset: s.id.optional(), account_id: s.id.optional() }),
  handler: ({ query }) => query.asset ? import("../period-pnl").then((m) => m.openLots(query.asset!, query.account_id)) : Promise.resolve({ asset: null, price: null, items: [], covered: false }) });
route({ method: "GET", path: "/investments", tag: "Investments", summary: "Portfolio value, gains and allocation",
  query: z.object({ range: s.range.optional(), account_id: s.id.optional(), benchmark: z.enum(["SPY", "VOO", "VTI", "VXUS", "BND", "EEM", "QQQ", "VNQ", "EFA", "BTC", "ETH"]).optional() }),
  handler: ({ query }) => investments.getPortfolio(query.range ?? "6M", { account_id: query.account_id, benchmark: query.benchmark }) });
route({ method: "GET", path: "/investments/securities", tag: "Investments", summary: "Positions consolidated across accounts",
  query: z.object({ account_id: s.id.optional() }),
  handler: ({ query }) => securities.listSecurities(query.account_id) });
route({ method: "GET", path: "/investments/lots", tag: "Investments", summary: "Buy and sell lots across securities",
  query: z.object({ account_id: s.id.optional(), side: z.enum(["buy", "sell"]).optional(), search: z.string().max(200).optional() }),
  handler: ({ query }) => securities.listLots(undefined, query) });
route({ method: "GET", path: "/investments/securities/{symbol}", tag: "Investments", summary: "One security: position, lots, prices and benchmark counterfactual",
  query: z.object({ period: z.enum(securities.PERIODS).optional(), benchmark: z.enum(securities.COMPARE).optional() }),
  handler: ({ params, query }) => securities.getSecurity(params.symbol, query.period ?? "2026", query.benchmark ?? "SPY") });
route({ method: "GET", path: "/investments/securities/{symbol}/lots", tag: "Investments", summary: "Buy and sell history for one security",
  query: z.object({ account_id: s.id.optional(), side: z.enum(["buy", "sell"]).optional() }),
  handler: ({ params, query }) => securities.listLots(params.symbol, query) });
route({ method: "GET", path: "/investments/performance", tag: "Investments",
  summary: "2026 returns, contributors, benchmark attribution and the S&P counterfactual",
  description: "Defaults to calendar 2026 and SPY. Positions with no trade history use their opening value as a starting buy. That opening value is labeled and is not written as a trade.",
  query: z.object({
    period: z.enum(securities.PERIODS).optional(),
    account_id: s.id.optional(),
    benchmark: z.enum(securities.COMPARE).optional(),
  }),
  handler: ({ query }) => securities.getPerformance(query.period ?? "2026", query.account_id, query.benchmark ?? "SPY") });
route({ method: "GET", path: "/investments/counterfactual", tag: "Investments",
  summary: "Replay 2026 buys and sells into SPY or another benchmark",
  description: "Defaults to calendar 2026 and SPY. Same dates and dollar amounts. Opening values with no trade history are labeled starting buys and are not stored as trades.",
  query: z.object({
    period: z.enum(securities.PERIODS).optional(),
    account_id: s.id.optional(),
    benchmark: z.enum(securities.COMPARE).optional(),
  }),
  handler: ({ query }) => securities.getCounterfactual(query.benchmark ?? "SPY", query.period ?? "2026", query.account_id) });
route({ method: "GET", path: "/counterfactual", tag: "Investments",
  summary: "Replay buys and sells into a benchmark",
  query: z.object({
    period: z.enum(securities.PERIODS).optional(),
    account_id: s.id.optional(),
    benchmark: z.enum(securities.COMPARE).optional(),
  }),
  handler: ({ query }) => securities.getCounterfactual(query.benchmark ?? "SPY", query.period ?? "2026", query.account_id) });
route({ method: "GET", path: "/grok-savings", tag: "Savings", summary: "Money saved or earned by acting on a suggestion",
  description: "Headline is one-time total plus annual run-rate. Month value adds this month's one-time amounts and one twelfth of the annual run-rate. Year-to-date prorates each annual amount from the action date or January 1. by_type splits that headline by subscription, yield, refund, tax, and spending. replaced_apps sums subscription entries flagged replaced_by_tidewater.",
  handler: () => import("../grok-savings").then((m) => m.listGrokSavings()) });
route({ method: "POST", path: "/grok-savings", tag: "Savings", summary: "Add a savings entry",
  body: z.object({
    date: s.date,
    action: z.string().trim().min(1).max(500),
    annual_value_usd: z.number().optional(),
    one_time_value_usd: z.number().optional(),
    basis: z.string().trim().min(1).max(1000),
    status: z.enum(["estimate", "confirmed"]).optional(),
    type: z.enum(["subscription", "yield", "refund", "tax", "spending"]),
    category: z.string().max(80).nullable().optional(),
    replaced_by_tidewater: z.boolean().optional(),
  }),
  handler: ({ body }) => import("../grok-savings").then((m) => m.createGrokSavings(body)) });
route({ method: "PATCH", path: "/grok-savings/{entry_id}", tag: "Savings", summary: "Update a savings entry",
  body: z.object({
    date: s.date.optional(),
    action: z.string().trim().min(1).max(500).optional(),
    annual_value_usd: z.number().optional(),
    one_time_value_usd: z.number().optional(),
    basis: z.string().trim().min(1).max(1000).optional(),
    status: z.enum(["estimate", "confirmed"]).optional(),
    type: z.enum(["subscription", "yield", "refund", "tax", "spending"]).optional(),
    category: z.string().max(80).nullable().optional(),
    replaced_by_tidewater: z.boolean().optional(),
  }),
  handler: ({ params, body }) => import("../grok-savings").then((m) => m.updateGrokSavings(params.entry_id, body)) });
route({ method: "GET", path: "/investing-contributions", tag: "Investing", summary: "Investing deposits by month and platform",
  query: z.object({ year: z.coerce.number().int().optional() }),
  handler: ({ query }) => import("../investing-contributions").then((m) => m.getInvestingContributions(query.year ?? 2026)) });
route({ method: "POST", path: "/investing-contributions/manual", tag: "Investing", summary: "Add a retirement contribution Plaid does not send",
  body: z.object({
    account: z.enum(["roth_ira", "401k", "other"]),
    year: z.number().int(),
    month: z.number().int().min(1).max(12).nullable().optional(),
    amount: z.number().positive(),
    automatic: z.boolean(),
    note: z.string().max(500).nullable().optional(),
  }),
  handler: ({ body }) => import("../investing-contributions").then((m) => m.saveManualContribution(body)) });
route({ method: "PATCH", path: "/investing-contributions/manual", tag: "Investing", summary: "Update a manual investing contribution",
  body: z.object({
    entry_id: z.string().min(1).max(80),
    account: z.enum(["roth_ira", "401k", "other"]),
    year: z.number().int(),
    month: z.number().int().min(1).max(12).nullable().optional(),
    amount: z.number().positive(),
    automatic: z.boolean(),
    note: z.string().max(500).nullable().optional(),
  }),
  handler: ({ body }) => import("../investing-contributions").then((m) => m.saveManualContribution(body)) });
route({ method: "GET", path: "/money-back", tag: "Money back", summary: "Findings, trials, price watches, and settlements",
  handler: () => import("../money-back").then((m) => m.getMoneyBack()) });
route({ method: "GET", path: "/money-back/findings", tag: "Money back", summary: "Duplicate charges, missing refunds, and closing return windows",
  handler: () => import("../money-back").then((m) => m.scanMoneyBack()) });
route({ method: "PATCH", path: "/money-back/findings/{finding_id}", tag: "Money back", summary: "Dismiss, claim, or mark a finding recovered",
  body: z.object({ status: z.enum(["open", "dismissed", "claimed", "recovered"]).optional(), recovered: z.number().min(0).optional() }),
  handler: ({ params, body }) => import("../money-back").then((m) => m.patchFinding(params.finding_id, body)) });
route({ method: "POST", path: "/money-back/refunds", tag: "Money back", summary: "Mark a return or refund that should come back",
  body: z.object({ merchant: z.string().min(1).max(200), amount: z.number().positive(), marked_on: s.date.optional(), note: z.string().max(500).nullable().optional(), transaction_id: s.id.nullable().optional() }),
  handler: ({ body }) => import("../money-back").then((m) => m.markExpectedRefund(body)) });
route({ method: "GET", path: "/money-back/duplicate-rules", tag: "Money back", summary: "Merchants marked never a duplicate",
  handler: () => import("../money-back").then((m) => m.listDuplicateRules()) });
route({ method: "PATCH", path: "/money-back/duplicate-rules", tag: "Money back", summary: "Mark a merchant as never a duplicate",
  body: z.object({ merchant: z.string().min(1).max(200), never_duplicate: z.boolean() }),
  handler: ({ body }) => import("../money-back").then((m) => m.saveDuplicateRule(body)) });
route({ method: "GET", path: "/money-back/return-windows", tag: "Money back", summary: "Merchant return windows",
  handler: () => import("../money-back").then((m) => m.listReturnWindows()) });
route({ method: "PUT", path: "/money-back/return-windows", tag: "Money back", summary: "Set a merchant return window",
  body: z.object({ merchant: z.string().min(1).max(80), days: z.number().int().positive() }),
  handler: ({ body }) => import("../money-back").then((m) => m.saveReturnWindow(body.merchant, body.days)) });
route({ method: "GET", path: "/trials", tag: "Money back", summary: "Free trials",
  handler: () => import("../money-back").then((m) => m.listTrials()) });
route({ method: "POST", path: "/trials", tag: "Money back", summary: "Add a trial parsed from email",
  body: z.object({
    trial_id: z.string().max(80).optional(), service: z.string().min(1).max(200), started_on: s.date.nullable().optional(),
    ends_on: s.date, price_after: z.number().min(0).nullable().optional(), card: z.string().max(80).nullable().optional(),
    status: z.enum(["active", "canceled", "converted"]).optional(), note: z.string().max(500).nullable().optional(),
  }),
  handler: ({ body }) => import("../money-back").then((m) => m.saveTrial(body)) });
route({ method: "PATCH", path: "/trials/{trial_id}", tag: "Money back", summary: "Update a trial",
  body: z.object({
    service: z.string().min(1).max(200), started_on: s.date.nullable().optional(), ends_on: s.date,
    price_after: z.number().min(0).nullable().optional(), card: z.string().max(80).nullable().optional(),
    status: z.enum(["active", "canceled", "converted"]).optional(), note: z.string().max(500).nullable().optional(),
  }),
  handler: ({ params, body }) => import("../money-back").then((m) => m.saveTrial({ ...body, trial_id: params.trial_id })) });
route({ method: "GET", path: "/price-watch", tag: "Money back", summary: "Purchases and flights watched for a price drop",
  handler: () => import("../money-back").then((m) => m.listPriceWatches()) });
route({ method: "POST", path: "/price-watch", tag: "Money back", summary: "Watch a purchase or a booked flight",
  body: z.object({
    watch_id: z.string().max(80).optional(), kind: z.enum(["purchase", "flight"]), item: z.string().max(200).nullable().optional(),
    merchant: z.string().max(200).nullable().optional(), airline: z.string().max(80).nullable().optional(), confirmation: z.string().max(40).nullable().optional(),
    route: z.string().max(80).nullable().optional(), depart_on: s.date.nullable().optional(), return_on: s.date.nullable().optional(),
    fare_brand: z.string().max(80).nullable().optional(), price_paid: z.number().positive(), url: z.string().max(500).nullable().optional(),
    return_by: s.date.nullable().optional(), refundable: z.boolean().nullable().optional(), changeable: z.boolean().nullable().optional(), basic_economy: z.boolean().optional(),
  }),
  handler: ({ body }) => import("../money-back").then((m) => m.savePriceWatch(body)) });
route({ method: "POST", path: "/price-watch/{watch_id}/check", tag: "Money back", summary: "Record a newly observed price",
  body: z.object({ price: z.number().min(0) }),
  handler: ({ params, body }) => import("../money-back").then((m) => m.checkPrice(params.watch_id, body.price)) });
route({ method: "GET", path: "/settlements", tag: "Money back", summary: "Class-action settlements",
  handler: () => import("../money-back").then((m) => m.listSettlements()) });
route({ method: "POST", path: "/settlements", tag: "Money back", summary: "Add or update a settlement candidate",
  body: z.object({
    settlement_id: z.string().max(80).optional(), name: z.string().min(1).max(200), url: z.string().max(500).nullable().optional(),
    deadline: s.date.nullable().optional(), eligibility: z.string().max(1000).nullable().optional(), proof_needed: z.string().max(500).nullable().optional(),
    estimated_payout: z.number().min(0).nullable().optional(), status: z.enum(["candidate", "filed", "paid", "dismissed"]).optional(),
  }),
  handler: ({ body }) => import("../money-back").then((m) => m.saveSettlement(body)) });
route({ method: "GET", path: "/capital-flows", tag: "Capital", summary: "Where capital went, by platform and month",
  description: "Bank transfers to mapped platforms count as contributions or withdrawals, not spending. Opening balances count when known. Otherwise the return is versus cost basis and history is incomplete.",
  handler: () => import("../capital").then((m) => m.getCapitalFlows()) });
route({ method: "POST", path: "/capital-flows/override", tag: "Capital", summary: "Reclassify one transaction",
  body: z.object({
    transaction_id: s.id,
    treat_as: z.enum(["capital", "spending"]),
    destination_id: z.string().max(40).nullable().optional(),
  }),
  handler: ({ body }) => import("../capital").then((m) => m.setCapitalOverride(body.transaction_id, body)) });
route({ method: "POST", path: "/capital-destinations", tag: "Capital", summary: "Add or extend a destination mapping",
  body: z.object({ destination_id: z.string().max(40), label: z.string().trim().min(1).max(80), patterns: z.array(z.string().trim().min(1).max(80)).min(1).max(20) }),
  handler: ({ body }) => import("../capital").then((m) => m.addDestination(body)) });
route({ method: "GET", path: "/goals", tag: "Goals", summary: "Savings goals and progress", handler: () => goals.listGoals() });
route({ method: "POST", path: "/goals", tag: "Goals", summary: "Create a savings goal",
  body: z.object({
    name: z.string().trim().min(1).max(80), target_amount: z.number().positive(), saved_amount: z.number().min(0).optional(),
    target_date: s.date.nullable().optional(), account_id: s.id.nullable().optional(), notes: z.string().max(500).nullable().optional(),
  }),
  handler: ({ body }) => goals.saveGoal(null, body) });
route({ method: "PATCH", path: "/goals/{goal_id}", tag: "Goals", summary: "Edit a savings goal",
  body: z.object({
    name: z.string().trim().min(1).max(80).optional(), target_amount: z.number().positive().optional(), saved_amount: z.number().min(0).optional(),
    target_date: s.date.nullable().optional(), account_id: s.id.nullable().optional(),
    status: z.enum(["active", "ready", "archived"]).optional(), notes: z.string().max(500).nullable().optional(),
  }),
  handler: ({ params, body }) => goals.saveGoal(params.goal_id, body) });
route({ method: "DELETE", path: "/goals/{goal_id}", tag: "Goals", summary: "Delete a savings goal",
  handler: ({ params }) => goals.deleteGoal(params.goal_id) });
route({ method: "POST", path: "/exchanges/sync", tag: "Investments",
  summary: "Refresh the optional Kraken connector",
  description: "Reads Kraken balances, ledger entries and trades when KRAKEN_API_KEY and KRAKEN_API_SECRET are set. Does nothing when they are not.",
  body: none, handler: async () => ({ kraken: await syncKraken(true), coinbase: await (await import("../coinbase")).syncCoinbase(true) }) });
route({ method: "GET", path: "/holdings", tag: "Investments", summary: "Latest positions in every account",
  query: z.object({ account_id: s.id.optional(), asset_class: z.string().max(100).optional() }),
  handler: async ({ query }) => ({
    items: await investments.getHoldings(query),
    coverage: query.account_id ? (await investments.accountCoverage(query.account_id))[0] ?? null : undefined,
  }) });
route({ method: "GET", path: "/tax/harvest", tag: "Tax", summary: "Tax-loss harvest estimate for one date",
  description: "Estimate, not tax advice. Taxable accounts only. FIFO unless method is hifo or specific.",
  query: z.object({
    as_of: s.date.optional(),
    method: z.enum(["fifo", "hifo", "specific"]).optional(),
    threshold_usd: z.coerce.number().optional(),
    threshold_pct: z.coerce.number().optional(),
    st_rate: z.coerce.number().optional(),
    lt_rate: z.coerce.number().optional(),
    state_rate: z.coerce.number().optional(),
    crypto_wash_sale_rule: z.enum(["true", "false"]).optional(),
  }),
  handler: ({ query }) => import("../tlh").then((m) => m.getTaxHarvest({
    asOf: query.as_of, method: query.method, thresholdUsd: query.threshold_usd, thresholdPct: query.threshold_pct,
    stRate: query.st_rate, ltRate: query.lt_rate, stateRate: query.state_rate, cryptoWashSale: query.crypto_wash_sale_rule === "true",
  })) });
route({ method: "GET", path: "/investments/by-asset", tag: "Investments", summary: "Holdings grouped by asset across accounts",
  handler: () => import("../by-asset").then((m) => m.getByAsset()) });
route({ method: "POST", path: "/accounts/{account_id}/holdings", tag: "Investments", summary: "Save a manual holding and price it",
  body: z.object({ asset: z.string().trim().min(1).max(12), quantity: z.number().positive() }),
  handler: ({ params, body }) => import("../manual-holdings").then((m) => m.saveManualHolding(params.account_id, body)) });
route({ method: "GET", path: "/trades", tag: "Investments", summary: "The per-trade ledger", query: s.tradeQuery,
  handler: ({ query }) => investments.listTrades(query) });
route({ method: "GET", path: "/cash-flows", tag: "Investments",
  summary: "Investment deposits, withdrawals, dividends and fees", query: s.cashFlowQuery,
  handler: ({ query }) => investments.listCashFlows(query) });

/* ---- sync ---- */

const upserts = "Safe to repeat: rows are keyed on the primary key, and every call is logged to ingest_runs.";
route({ method: "POST", path: "/sync/accounts", tag: "Sync", summary: "Upsert accounts and balances", description: upserts,
  body: s.syncAccounts, handler: ({ body: { rows, ...o } }) => syncBatch({ ...o, accounts: rows }) });
route({ method: "POST", path: "/sync/transactions", tag: "Sync", summary: "Upsert bank and card transactions",
  description: `${upserts} Dates, amounts and status refresh. Categories, names, tags and notes edited in the app stay.`,
  body: s.syncTransactions, handler: ({ body: { rows, ...o } }) => syncBatch({ ...o, transactions: rows }) });
route({ method: "POST", path: "/sync/trades", tag: "Sync", summary: "Upsert trades", description: upserts,
  body: s.syncTrades, handler: ({ body: { rows, ...o } }) => syncBatch({ ...o, trades: rows }) });
route({ method: "POST", path: "/sync/cash-flows", tag: "Sync", summary: "Upsert investment cash flows", description: upserts,
  body: s.syncCashFlows, handler: ({ body: { rows, ...o } }) => syncBatch({ ...o, cash_flows: rows }) });
route({ method: "POST", path: "/sync/positions", tag: "Sync", summary: "Upsert position snapshots", description: upserts,
  body: s.syncPositions, handler: ({ body: { rows, ...o } }) => syncBatch({ ...o, positions: rows }) });
route({ method: "POST", path: "/sync/balances", tag: "Sync", summary: "Upsert daily account balances", description: upserts,
  body: s.syncBalances, handler: ({ body: { rows, ...o } }) => syncBatch({ ...o, balances: rows }) });
route({ method: "POST", path: "/sync/batch", tag: "Sync", summary: "Upsert several tables in one transaction",
  description: `${upserts} The batch lands whole or not at all.`, body: s.syncBatchBody, handler: ({ body }) => syncBatch(body) });
route({ method: "GET", path: "/sync/runs", tag: "Sync", summary: "Sync history, newest first",
  query: z.object({ limit: s.int(1, 500).optional() }), handler: async ({ query }) => ({ items: await listRuns(query.limit ?? 50) }) });

/* ---- data and settings ---- */

route({ method: "GET", path: "/export/{table}.csv", tag: "Data", csv: true,
  summary: `Download a table as CSV: ${Object.keys(EXPORTS).join(", ")}`,
  handler: async ({ params }) => {
    if (!Object.hasOwn(EXPORTS, params.table)) throw badRequest(`Pick one of ${Object.keys(EXPORTS).join(", ")}`);
    return exportTable(params.table as ExportTable);
  } });
route({ method: "GET", path: "/data", tag: "Data", summary: "Row counts and whether sample data is loaded",
  handler: () => seed.getDataStatus() });
route({ method: "POST", path: "/data/clear-sample", tag: "Data", summary: "Remove the sample data and keep everything else",
  body: none, handler: () => seed.clearSample() });
route({ method: "POST", path: "/data/reload-sample", tag: "Data", summary: "Replace the sample data with a fresh copy dated today",
  body: none, handler: () => seed.reloadSample() });
route({ method: "POST", path: "/data/erase", tag: "Data", summary: "Delete all financial data, real and sample",
  body: z.object({ confirm: z.string().describe(`Must be "${seed.ERASE_PHRASE}"`) }),
  handler: ({ body }) => seed.eraseAll(body.confirm) });

const settings = async () => ({
  timezone: await getSetting<string>("timezone"),
  share_with_viewers: (await getSetting<boolean>("share_with_viewers")) ?? false,
  today: await getToday(),
});
route({ method: "GET", path: "/settings", tag: "Data", summary: "App settings",
  handler: async ({ caller }) => ({
    ...(await settings()),
    viewer: caller.via === "session" ? caller.name : null,
    token_configured: Boolean(process.env.FINANCE_API_TOKEN?.trim()),
  }) });
route({ method: "PATCH", path: "/settings", tag: "Data", summary: "Change app settings",
  body: z.object({
    timezone: z.string().max(60).refine((tz) => {
      try {
        return Boolean(new Intl.DateTimeFormat("en", { timeZone: tz }));
      } catch {
        return false;
      }
    }, "Unknown timezone").optional(),
    share_with_viewers: z.boolean().optional()
      .describe("Let other people you gave access to the app see and edit this ledger"),
  }),
  handler: async ({ body }) => {
    for (const [k, v] of Object.entries(body)) if (v !== undefined) await setSetting(k, v);
    return settings();
  } });

