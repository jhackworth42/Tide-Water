# Copilot Money parity

Checked against Copilot's public help center (Dashboard, Accounts, Transactions, Cash Flow, Investments, Recurrings, Goals, Budgets, Settings) and Tidewater as of this change. Status is **done**, **partial**, or **gap**.

Tidewater does not link banks. Data arrives by hand, CSV, the DuckDB push, the REST API, MCP, or a tracked crypto wallet. Anything that needs a live bank connection is listed as out of scope rather than faked.

## Dashboard / home

| Copilot | Tidewater before | Gap |
| --- | --- | --- |
| Month spending chart, ideal pace as a dotted line, Free to Spend | Net worth chart, budget pace numbers, no spending line | Spending pace chart and Free to Spend |
| Recurring charges left out of that chart | Not applicable | Exclude transactions already tied to a recurring item |
| To Review, mark reviewed, open the transaction | Present | None |
| Trending budget categories | Top three flexible categories | None |
| Upcoming recurrings, horizontal | List of the next three weeks | Horizontal upcoming strip |
| Net this month vs the same days last month | Month-to-date income and spending, no comparison | Compare with last month to date |
| Referral free months | Not a product feature | Out of scope |

## Accounts and net worth

| Copilot | Tidewater before | Gap |
| --- | --- | --- |
| Net worth chart on Accounts, timeframe changes every account's percent | Net worth chart only on Overview; account rows always say "in 30 days" | Chart on Accounts; change follows the selected range |
| Combine or split assets and debt | Overview shows both totals under one net line | Toggle on the Accounts chart |
| Sections: cards, cash, investments, loans, other, with section totals | Grouped by kind with a section total | Other/property already grouped; keep it |
| Credit utilization, green at or below 33% | Utilization percent, no color | Color the utilization |
| Connections needing attention | No bank connections | Show wallet sync errors instead |
| Exclude an account from the chart | `include_in_net_worth` already | None |

## Transactions

| Copilot | Tidewater before | Gap |
| --- | --- | --- |
| Search by merchant or word | Present | None |
| Filters, export | Present, plus amount, tag, excluded, recurring | Reviewed filter is only "needs review" |
| Edit name, date, category, type | Name, category, notes, tags, reviewed, excluded | Date edit is not on the detail form |
| Split | Present | Per-part notes are stored and not editable |
| Mark as recurring from the detail | Badge only | Assign or clear a recurring item |
| Similar transactions and monthly total for that name | Missing | Similar list on the detail |
| Original bank description | Shown read-only | None |

## Categories and rules

| Copilot | Tidewater before | Gap |
| --- | --- | --- |
| Categories with groups, color, emoji, fixed | Present | None |
| Rules that rename, recategorize, tag, exclude, mark reviewed | Present | None |
| Rule order | Priority number | No drag reorder; priority is enough for now |
| Exclude a category from the budget | Unbudgeted categories simply have no amount | None |

## Budgets

| Copilot | Tidewater before | Gap |
| --- | --- | --- |
| Monthly amount per category, this month or ongoing | Present | None |
| Rollover per category | Present | None |
| Progress and pace | Present | None |
| Group totals | Categories have `group_name`, budgets list is flat | Show group subtotals |
| Suggest a budget from past spending | Missing | Offer the recent monthly average |
| Free to spend | Remaining is shown | Label it Free to spend on the dashboard |

## Recurrings

| Copilot | Tidewater before | Gap |
| --- | --- | --- |
| Detected bills to confirm | Top 5 suggestions | Show every suggestion |
| Paid vs left to pay this month | Next 30 days list | This-month paid and still due |
| Edit name, category, amount, cadence, match | Present | None |
| Price change | Shown when the last two payments differ | List every changed amount |
| Create from a transaction | Missing | Covered by the transaction recurring control |
| Matched transactions | Missing | List payments on the item |

## Cash flow and spending

| Copilot | Tidewater before | Gap |
| --- | --- | --- |
| Income, spending, net income | Present by month | None |
| Ranges: month to date, year to date, 3 months, 12 months, 4 weeks | 6, 12, 24 months | Add those ranges |
| Compare with the previous same-length period | Category list compares with the prior period | Show the comparison on the totals |
| Include excluded spend | Excluded is always left out | Toggle |
| Category and merchant drill-down | Present | None |

## Investments

| Copilot | Tidewater before | Gap |
| --- | --- | --- |
| Holdings, allocation, per account | Present | None |
| Returns vs balances | Balance history chart | Toggle |
| Benchmarks: VOO, VTI, VXUS, BND, EEM, QQQ, VNQ, EFA, BTC, ETH | Missing | Overlay a benchmark return |
| Top movers | Missing | Rank holdings by change since the prior snapshot |
| Hide an account from the tab | Account filter on holdings and trades | Filter the overview too |
| Live intraday estimates | Daily snapshots and wallet sync | Out of scope without a quote feed for every holding |

## Goals

| Copilot | Tidewater before | Gap |
| --- | --- | --- |
| Savings goals, target, progress, ready to spend, archive | No goals | Add goals, optionally tied to an account balance |

## Credit cards

| Copilot | Tidewater before | Gap |
| --- | --- | --- |
| Balance, utilization, statement and due dates | Present on Cards and the account | Color utilization |
| Card credits and perks | Present | None |
| Loans | On Accounts, not Cards | Leave loans on Accounts, matching Copilot |

## Settings and connections

| Copilot | Tidewater before | Gap |
| --- | --- | --- |
| Connected institutions, reverify | No aggregator | Connections card: API, CSV, DuckDB push, wallets, last sync |
| Timezone, export, import | Present | None |
| Feature toggles | Not needed | Out of scope |

## Data Jack may not have loaded

Bank and card transactions, budgets, and recurring bills can all be empty. Every screen above has to stay readable with no rows and with a chart that has fewer than two points.
