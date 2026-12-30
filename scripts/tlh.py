#!/usr/bin/env python3
"""Print the tax-loss harvest estimate. The calculation lives in the app."""

import argparse
import json
import os
import urllib.parse
import urllib.request

parser = argparse.ArgumentParser(description="Tax-loss harvest estimate. Not tax advice.")
parser.add_argument("--as-of", default="")
parser.add_argument("--method", default="fifo", choices=["fifo", "hifo", "specific"])
parser.add_argument("--table", action="store_true")
parser.add_argument("--base", default=os.environ.get("TIDEWATER_URL", "http://127.0.0.1:3000"))
args = parser.parse_args()

query = {"method": args.method}
if args.as_of:
    query["as_of"] = args.as_of
url = args.base.rstrip("/") + "/api/v1/tax/harvest?" + urllib.parse.urlencode(query)
request = urllib.request.Request(url, headers={"accept": "application/json"})
token = os.environ.get("FINANCE_API_TOKEN", "").strip()
if token:
    request.add_header("authorization", "Bearer " + token)
with urllib.request.urlopen(request) as response:
    data = json.load(response)

if not args.table:
    print(json.dumps(data, indent=2))
else:
    print(data["disclaimer"])
    print(f"as of {data['as_of']}  ST {data['harvestable_short_term']}  LT {data['harvestable_long_term']}  saved {data['estimated_tax_saved']}")
    for row in data["candidates"][:10]:
        flag = " wash" if row.get("wash_sale") else ""
        print(f"{row['asset']:8} {row['account_name'][:24]:24} {row['gain']} {row['term']}{flag} {row['basis_source']}")
