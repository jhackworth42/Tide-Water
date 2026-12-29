# Tidewater

A private personal finance app: net worth, accounts and cards, transactions, budgets, cash flow, recurring bills, investments, card credits and plain-language questions. Everything the screens do is also available over a REST API and an MCP server.

A new database starts with invented sample data. Clear, reset or erase it in **Settings > Data**.

## Run it

```bash
npm install
FINANCE_API_TOKEN=anything-for-local npm run dev    # http://localhost:3000
```

Without `DATABASE_URL`, development uses an embedded Postgres in `.pglite/` (one process at a time). With it, any Postgres works. The signed-in viewer is simulated in development by `cursor/identity.dev.ts`.

```bash
npm run typecheck && npm run lint && npm test
npm run build        # builds, then applies migrations/ to DATABASE_URL
```

Published migrations are never edited. Add a new numbered file instead.

## Who can get in

- **In the browser**, the host's own sign-in. The first person to open the app owns the ledger, and nobody else can read it unless the owner turns on sharing in Settings.
- **From programs**, `Authorization: Bearer $FINANCE_API_TOKEN`. While the app is published privately, each request also needs `x-cursor-app-token: <Grok Build API key>` to get past the host's sign-in. A client that can't send custom headers can't connect to a private app.

## API

Base path `/api/v1`, described by [OpenAPI 3.1](src/server/api/openapi.ts) at `/api/v1/openapi.json`. The document is generated from the same schemas that check requests.

```bash
curl "$APP/api/v1/net-worth?range=1Y" \
  -H "Authorization: Bearer $FINANCE_API_TOKEN" -H "x-cursor-app-token: $CURSOR_API_KEY"
```

Conventions:

- Transaction and cash flow amounts are signed: negative is money out.
- Credit card and loan balances are the amount owed, as a positive number.
- Dates are `YYYY-MM-DD`. Timestamps are UTC.

## Syncing

`POST /api/v1/sync/batch` takes any mix of `accounts`, `transactions`, `trades`, `cash_flows`, `positions`, `balances` and `ingest_runs`. Each also has its own endpoint, such as `/sync/trades`. A push is one transaction, is logged to `ingest_runs`, and can be repeated safely.

`accounts`, `trades`, `cash_flows`, `positions_snapshots` and `ingest_runs` have the columns and primary keys of the DuckDB ledger's `db.py`:

| Table | Key | When the key already exists |
| --- | --- | --- |
| `accounts` | `account_id` | refreshed |
| `positions_snapshots` | `snapshot_key` | refreshed |
| `trades` | `trade_key` | left alone |
| `cash_flows` | `flow_key` | left alone |

Send your own keys. A missing key is derived with the same `stable_hash` as `db.py`. One difference: when a row is refreshed, a column you leave out keeps its value, and `null` clears it. `db.py` always writes every column.

Changes made by hand to a transaction, such as its category, survive later syncs.

To push an existing ledger:

```bash
pip install duckdb
python clients/push_ledger.py ledger.duckdb --url "$APP"
```

It reads `FINANCE_API_TOKEN` and `CURSOR_API_KEY` from the environment.

## MCP

Streamable HTTP at `/api/mcp`, with the same two headers. Tools: `get_net_worth`, `list_accounts`, `query_transactions`, `get_budget_status`, `get_spending_breakdown`, `list_recurring`, `list_card_credits`, `get_portfolio_holdings`, `query_trades`, `upsert_sync_batch`, `update_transaction`, `create_category_rule`.

## Layout

| Path | What's there |
| --- | --- |
| `migrations/` | Database schema |
| `src/server/` | Queries and rules, one file per area |
| `src/server/api/` | Routes, request schemas, OpenAPI |
| `src/server/mcp.ts` | MCP server |
| `src/app/`, `src/components/` | Pages and interface |
| `src/lib/csv.ts` | CSV import |
| `clients/` | Script that pushes a DuckDB ledger |
| `tests/` | API, sync and import tests |

## Payment Watch (Flight Deck)

Payment Watch uses recorded cash account balances, active recurring cash bills and
scheduled credit card payments. Link each card to its actual paying bank account
in **Flight Deck > Bank accounts & cards > Alert settings**. A card counts toward
that account only when you select a funding account; unassigned cards are flagged.
Choose statement or minimum amount according to your actual payment plan. If you
already track the same card payment as a recurring cash bill, select **Tracked in
recurring** to avoid double counting. Mark a specific due date handled only after
you have verified it; it does not roll over to the next payment.

The default warning window is seven business days (five weekdays for transfer
time plus two weekdays of cushion), adjustable to 3–14 business days, and the
default checking buffer is $500. Holidays, bank cutoffs, expected income, pending
transfers, and untracked expenses are not modeled. Scheduled amounts and dates
are not proof of autopay or payment; confirm them. A balance with no date, a
future date, or a date more than one calendar day old is flagged for refresh.
The API is `GET /api/v1/bank-alerts` and config is saved on the server.

### Twice-daily refresh and reminders

Tidewater accepts pushed balance snapshots; it does **not** connect directly to
banks or fetch their latest balances. Run your existing bank importer at e.g.
8 AM and 6 PM local time and push current bank/date/balance rows using
`POST /api/v1/sync/batch` (the `balances` field) or today's account rows
(the `accounts` field with `balance` and `balance_date`). Two snapshots
of the same account/date replace that day's balance. Preserve the actual
source observation date; do not relabel old balances as today's date.

After each refresh, invoke the authenticated runner, which also works when the
dashboard is closed:

```bash
# Set FINANCE_APP_URL, FINANCE_API_TOKEN and (if required) CURSOR_API_KEY securely
# in the scheduled job environment, never in source or command-line arguments.
python clients/check_bank_alerts.py --notify-mac
# Or use --email on an always-on machine to deliver a generic notification.
# Set TIDEWATER_SMTP_HOST, TIDEWATER_SMTP_PORT (defaults to 465),
# TIDEWATER_SMTP_FROM, TIDEWATER_SMTP_USER, TIDEWATER_SMTP_PASSWORD,
# and TIDEWATER_ALERT_TO. Use SMTP over TLS.
```

With no notification flag the runner only prints a generic status. It re-alerts
on new/changed warnings and the next day if they remain, and reports endpoint
failures. The notification contains counts only (no account details or dollar
amounts). Schedule the importer and runner on a machine with access to the bank
source and authenticated app, keeping credentials outside the repo. macOS
notifications require a logged-in session and permission; email requires a
configured SMTP account. No cron task or bank login is created by the app itself.
The app refreshes displayed payment warnings while the Flight Deck is open.
