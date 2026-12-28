const GATE = "x-cursor-app-token";

/** Copyable setup for programs outside the browser. Keys are read from the caller's own environment. */
export function snippets(origin: string) {
  const mcp = `${origin}/api/mcp`;
  return [
    {
      id: "read", label: "Read", about: "Set both keys in your shell, then read anything the app shows.",
      code: `export CURSOR_API_KEY=...      # your Grok Build API key
export FINANCE_API_TOKEN=...   # from the Secrets card

curl "${origin}/api/v1/net-worth?range=6M" \\
  -H "${GATE}: $CURSOR_API_KEY" \\
  -H "Authorization: Bearer $FINANCE_API_TOKEN"`,
    },
    {
      id: "push", label: "Push", about: "One request can carry every table. Sending the same rows again adds nothing.",
      code: `curl -X POST "${origin}/api/v1/sync/batch" \\
  -H "${GATE}: $CURSOR_API_KEY" \\
  -H "Authorization: Bearer $FINANCE_API_TOKEN" \\
  -H "content-type: application/json" \\
  -d '{
    "source": "my-script",
    "accounts": [{"account_id": "bank-1", "institution": "My Bank",
      "account_name": "Checking", "account_type": "checking", "balance": 1250.00}],
    "transactions": [{"account_id": "bank-1", "txn_date": "2026-01-15",
      "merchant": "Corner Grocery", "amount": -42.18}]
  }'`,
    },
    {
      id: "duckdb", label: "DuckDB", about: "Pushes a ledger with db.py's tables, keys unchanged. The script is clients/push_ledger.py in this app's repository.",
      code: `pip install duckdb
python clients/push_ledger.py path/to/ledger.duckdb --url ${origin}`,
    },
    {
      id: "mcp", label: "MCP config", about: "For Grok Build, Claude Desktop and other clients that take a JSON config with headers.",
      code: JSON.stringify({ mcpServers: { tidewater: { type: "http", url: mcp, headers: { [GATE]: "<Grok Build API key>", Authorization: "Bearer <FINANCE_API_TOKEN>" } } } }, null, 2),
    },
    {
      id: "claude", label: "Claude Code", about: "Adds the MCP server from a terminal.",
      code: `claude mcp add --transport http tidewater ${mcp} \\
  --header "${GATE}: $CURSOR_API_KEY" \\
  --header "Authorization: Bearer $FINANCE_API_TOKEN"`,
    },
  ];
}
