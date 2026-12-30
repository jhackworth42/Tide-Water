# Tidewater

A private personal finance app: net worth, accounts and cards, transactions, budgets, cash flow, recurring bills, investments, crypto wallets, card credits and plain-language questions. Everything the screens do is also available over a REST API and an MCP server.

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

## Crypto wallets

Paste a public address in **Settings > Wallets**, or call `POST /api/v1/wallets` and then `POST /api/v1/wallets/{id}/sync`. Each wallet writes to its own crypto account, so it shows up in net worth, accounts and investments. No key is needed, and nothing syncs on its own: use the button, `POST /api/v1/wallets/sync`, or the `sync_wallets` tool on a schedule of your own.

| Type | What is read |
| --- | --- |
| `evm` | Native and major token balances on Ethereum, Arbitrum, Base, Optimism, Polygon and HyperEVM |
| `solana` | SOL and major token balances |
| `hyperliquid` | Spot, lent and staked tokens, perps, vault deposits, and the last 2,000 trades |

Only the contracts listed in `src/server/chain/` count, because anyone can send a worthless token with a familiar name. DeFi deposits, NFTs and SOL in stake accounts are not read.

- A sync answers 200 even when a chain is down. `last_sync_status` is `ok`, `partial` or `error`, and `last_sync_error` says why. Whatever failed keeps its last known balance.
- Prices come from DeFiLlama, then CoinGecko, then the last known price. Hyperliquid tokens use Hyperliquid's own prices.
- An open perp shows its size as the quantity and its open profit or loss as the value. The collateral is part of the USDC row.
- Optional environment variables are used when set: `ALCHEMY_API_KEY` and `ETHERSCAN_API_KEY` for EVM chains, `HELIUS_API_KEY` for Solana.

## Upcoming card payments

Home shows the next card payment on one line. The due date and minimum come from the issuer when `next_payment_due_date` and `minimum_payment` are stored. Otherwise the due day is estimated and the line says so. The check uses recorded cash balances, posted recurring bills, and the card statement or minimum. Link each card to the bank account that pays it from the gear on that line. The default checking buffer is $500 and the default transfer lead is 7 business days. Settings are saved on the server.

Coinbase crypto holdings are stored even when the feed leaves the ticker blank and puts the coin in `unofficial_currency_code`, including institution `ins_101967`. Kraken is optional: set `KRAKEN_API_KEY` and `KRAKEN_API_SECRET` to a read-only key (Query Funds, Query Ledger Entries, Query Closed Orders & Trades). With no key, Kraken stays idle. `POST /api/v1/exchanges/sync` refreshes it. Hyperliquid holdings keep one priced set per address, and the MAX token stays excluded.

`GET /api/v1/bank-alerts` uses the same sign-in and API token as the rest of the API. The app does not schedule refreshes and does not send email or desktop notifications. `clients/check_bank_alerts.py` can check that endpoint later; it stays inactive until someone runs it with credentials kept outside the repo.

## MCP

Streamable HTTP at `/api/mcp`, with the same two headers. Tools: `get_net_worth`, `list_accounts`, `query_transactions`, `get_budget_status`, `get_spending_breakdown`, `list_recurring`, `list_card_credits`, `get_portfolio_holdings`, `query_trades`, `upsert_sync_batch`, `update_transaction`, `create_category_rule`, `list_wallets`, `add_wallet`, `sync_wallets`.

## Layout

| Path | What's there |
| --- | --- |
| `migrations/` | Database schema |
| `src/server/` | Queries and rules, one file per area |
| `src/server/api/` | Routes, request schemas, OpenAPI |
| `src/server/mcp.ts` | MCP server |
| `src/server/chain/` | Readers for blockchains and prices |
| `src/app/`, `src/components/` | Pages and interface |
| `src/lib/csv.ts` | CSV import |
| `clients/` | Script that pushes a DuckDB ledger |
| `tests/` | API, sync and import tests |
