#!/usr/bin/env python3
"""Push a DuckDB trade ledger (the tables in db.py) to the finance app.

    pip install duckdb
    export CURSOR_API_KEY=...       # Grok Build API key: gets past a private app's sign-in
    export FINANCE_API_TOKEN=...    # from the app's Secrets card
    python push_ledger.py ledger.duckdb --url https://your-app-address

Rows keep their own primary keys, so running this after every sync adds only what is new.
The ledger is opened read-only.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import os
import sys
import time
import urllib.error
import urllib.request

import duckdb

# Ledger table -> field in /api/v1/sync/batch. Accounts go first so later rows find them.
TABLES = {
    "accounts": "accounts",
    "positions_snapshots": "positions",
    "trades": "trades",
    "cash_flows": "cash_flows",
    "ingest_runs": "ingest_runs",
}
CHUNK = 2000


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """A private app sends strangers to a sign-in page. Following it would carry the keys along."""

    def redirect_request(self, *args, **kwargs):
        return None


opener = urllib.request.build_opener(NoRedirect)


def clean(value):
    if isinstance(value, float) and not math.isfinite(value):
        return None
    if isinstance(value, (dt.date, dt.datetime)):
        return value.isoformat()
    return value


def read(con, table: str) -> list[dict]:
    cur = con.execute(f"SELECT * FROM {table}")
    columns = [c[0] for c in cur.description if c[0] != "ingested_at"]
    keep = [i for i, c in enumerate(cur.description) if c[0] != "ingested_at"]
    return [{c: clean(row[i]) for c, i in zip(columns, keep)} for row in cur.fetchall()]


def post(url: str, body: dict) -> dict:
    headers = {
        "content-type": "application/json",
        "user-agent": "push-ledger/1.0",
        "authorization": f"Bearer {os.environ['FINANCE_API_TOKEN']}",
    }
    if os.environ.get("CURSOR_API_KEY"):
        headers["x-cursor-app-token"] = os.environ["CURSOR_API_KEY"]
    data = json.dumps(body, allow_nan=False).encode()
    for attempt in range(4):
        try:
            with opener.open(urllib.request.Request(url, data, headers), timeout=60) as res:
                if "json" not in res.headers.get("content-type", ""):
                    sys.exit("The app answered with a web page, not data. Check --url and CURSOR_API_KEY.")
                return json.load(res)
        except urllib.error.HTTPError as e:
            if e.code in (301, 302, 303, 307, 308):
                sys.exit("The app asked for a sign-in. Set CURSOR_API_KEY to a key that can open it.")
            if e.code < 500 or attempt == 3:
                sys.exit(f"The app refused the rows ({e.code}): {e.read().decode(errors='replace')[:800]}")
        except urllib.error.URLError as e:
            if attempt == 3:
                sys.exit(f"Couldn't reach the app: {e.reason}")
        time.sleep(2 ** (attempt + 1))  # Safe to retry: a repeated row changes nothing.
    raise AssertionError("unreachable")


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("ledger", help="path to the .duckdb file")
    p.add_argument("--url", default=os.environ.get("FINANCE_APP_URL"), help="the app's address (or set FINANCE_APP_URL)")
    p.add_argument("--source", default="duckdb-ledger", help="name shown in the app's sync history")
    p.add_argument("--tables", nargs="+", choices=TABLES, default=list(TABLES))
    p.add_argument("--dry-run", action="store_true", help="count rows without sending them")
    args = p.parse_args()
    if not args.url:
        p.error("give the app's address with --url")
    if not args.dry_run and not os.environ.get("FINANCE_API_TOKEN"):
        p.error("set FINANCE_API_TOKEN")

    with duckdb.connect(args.ledger, read_only=True) as con:
        rows = {t: read(con, t) for t in TABLES if t in args.tables}
    for table, items in rows.items():
        new = updated = 0
        if not args.dry_run:
            for i in range(0, len(items), CHUNK):
                body = {"source": args.source, TABLES[table]: items[i : i + CHUNK]}
                result = post(args.url.rstrip("/") + "/api/v1/sync/batch", body)["results"][TABLES[table]]
                new += result["rows_inserted"]
                updated += result["rows_updated"]
        print(f"{table:22} {len(items):>7} read" + ("" if args.dry_run else f" {new:>7} new {updated:>7} refreshed"))


if __name__ == "__main__":
    main()
