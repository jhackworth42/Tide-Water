# Copilot Money parity

Checked against Copilot's public help center (Dashboard, Accounts, Transactions, Cash Flow, Investments, Recurrings, Goals, Budgets, Settings) and Tidewater. Status is **done**, **partial**, or **gap**.

Tidewater does not link banks. Data arrives by hand, CSV, the DuckDB push, the REST API, MCP, or a tracked crypto wallet. Anything that needs a live bank connection is listed as out of scope rather than faked.

## Dashboard / home

| Copilot | Tidewater | Status |
| --- | --- | --- |
| Month spending chart, ideal pace as a dotted line, Free to Spend | Spending pace chart, dotted even pace, Free to Spend | done |
| Recurring charges left out of that chart | Pace leaves out transactions tied to a recurring item | done |
| To Review, mark reviewed, open the transaction | Present | done |
| Trending budget categories | Top three flexible categories | done |
| Upcoming recurrings, horizontal | Horizontal strip of the next three weeks | done |
| Net this month vs the same days last month | Month-to-date totals plus last month to date | done |
| Referral free months | Not a product feature | out of scope |

## Accounts and net worth

| Copilot | Tidewater | Status |
| --- | --- | --- |
| Net worth chart on Accounts, timeframe changes every account's change | Chart on Accounts; each row's change follows the selected range | done |
| Combine or split assets and debt | Net line, or assets with debt as a second line | done |
| Sections: cards, cash, investments, loans, other, with section totals | Grouped by kind with a section total | done |
| Credit utilization, green at or below 33% | Colored at 33% and 70% | done |
| Connections needing attention | Wallet sync errors on Settings, Connections | done |
| Exclude an account from the chart | `include_in_net_worth` | done |

## Transactions

| Copilot | Tidewater | Status |
| --- | --- | --- |
| Search by merchant or word | Present | done |
| Filters, export | Search, dates, accounts, categories, review, excluded, tags, export | done |
| Edit name, date, category, type | Name, date, category, notes, tags, reviewed, excluded | done |
| Split | Present, with a note on each part | done |
| Mark as recurring from the detail | Recurring picker on the detail | done |
| Similar transactions and monthly total for that name | Similar list and this month's total | done |
| Original bank description | Shown read-only | done |

## Categories and rules

| Copilot | Tidewater | Status |
| --- | --- | --- |
| Categories with groups, color, emoji, fixed | Present | done |
| Rules that rename, recategorize, tag, exclude, mark reviewed | Present | done |
| Rule order | Priority number | partial |
| Exclude a category from the budget | Unbudgeted categories simply have no amount | done |

## Budgets

| Copilot | Tidewater | Status |
| --- | --- | --- |
| Monthly amount per category, this month or ongoing | Present | done |
| Rollover per category | Present | done |
| Progress and pace | Present | done |
| Group totals | Subtotals by category group | done |
| Suggest a budget from past spending | Average of the last three full months | done |
| Free to spend | Remaining, labeled Free to spend on the dashboard | done |

## Recurrings

| Copilot | Tidewater | Status |
| --- | --- | --- |
| Detected bills to confirm | Every suggestion, not only the top five | done |
| Paid vs left to pay this month | This-month paid and still due | done |
| Edit name, category, amount, cadence, match | Present | done |
| Price change | Listed when the last two payments differ | done |
| Create from a transaction | Recurring control on the transaction | done |
| Matched transactions | Payments listed on the item | done |

## Cash flow and spending

| Copilot | Tidewater | Status |
| --- | --- | --- |
| Income, spending, net income | Present by month and by period | done |
| Ranges: month to date, year to date, 3 months, 12 months, 4 weeks | Those periods, plus the monthly chart | done |
| Compare with the previous same-length period | Shown on the period totals | done |
| Include excluded spend | Toggle | done |
| Category and merchant drill-down | Present | done |

## Investments

| Copilot | Tidewater | Status |
| --- | --- | --- |
| Holdings, allocation, per account | Present | done |
| Returns vs balances | Balance and return toggle | done |
| Benchmarks: SPY, VOO, VTI, VXUS, BND, EEM, QQQ, VNQ, EFA, BTC, ETH | Overlay, indexed to 100. A failed quote leaves the portfolio chart in place | done |
| Per-security lots, 2026 returns, contributors | Performance tab. Default window is calendar 2026 | done |
| Return versus a benchmark, and the same trades replayed into SPY | Attribution in dollars and basis points, plus a counterfactual chart. Missing buy history uses the opening value as a labeled starting buy | done |
| Top movers | Ranked by change since the prior snapshot | done |
| Hide an account from the tab | Account filter on the overview, holdings, and trades | done |
| Live intraday estimates | Daily snapshots and wallet sync | out of scope |

## Goals

| Copilot | Tidewater | Status |
| --- | --- | --- |
| Savings goals, target, progress, ready to spend, archive | Goals tab, optional account balance, ready and archived | done |

## Credit cards

| Copilot | Tidewater | Status |
| --- | --- | --- |
| Balance, utilization, statement and due dates | Present, utilization colored | done |
| Card credits and perks | Present | done |
| Loans | On Accounts | done |

## Settings and connections

| Copilot | Tidewater | Status |
| --- | --- | --- |
| Connected institutions, reverify | Connections tab: API, CSV, DuckDB push, wallets, last sync | done |
| Timezone, export, import | Present | done |
| Feature toggles | Not needed | out of scope |

## Still short of Copilot

- Rules are ordered by a priority number. There is no drag reorder.
- There is no bank aggregator, so a broken bank login cannot be reverified.
- Investment values move when a snapshot or wallet sync arrives, not during the trading day.

## Data Jack may not have loaded

Bank and card transactions, budgets, and recurring bills can all be empty. Screens stay readable with no rows. A chart with no points says there is nothing to chart yet.
