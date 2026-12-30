import { ASSET_BUCKET_LABEL, ASSET_BUCKETS, bucketForHolding, isCoinbaseAccount, type AssetBucket } from "@/lib/asset-buckets";
import { listAccounts } from "./accounts";
import { accountCoverage, getHoldings } from "./investments";
import { getNetWorth } from "./networth";
import { round2 } from "./settings";

export type AssetAccountSplit = { account_id: string; account_name: string; quantity: number | null; value: number };
export type AssetRow = {
  key: string;
  symbol: string;
  name: string;
  value: number;
  quantity: number | null;
  accounts: AssetAccountSplit[];
};
export type AssetClass = {
  key: AssetBucket;
  label: string;
  value: number;
  share_of_net_worth: number;
  assets: AssetRow[];
};

function add(map: Map<string, AssetRow>, key: string, symbol: string, name: string, split: AssetAccountSplit) {
  const row = map.get(key) ?? { key, symbol, name, value: 0, quantity: 0, accounts: [] };
  row.value = round2(row.value + split.value);
  row.quantity = row.quantity == null || split.quantity == null ? null : row.quantity + split.quantity;
  row.accounts.push(split);
  map.set(key, row);
}

/** Cash, stocks, crypto and other, with balance-only accounts kept in the totals. */
export async function getByAsset() {
  const [accounts, holdings, coverage, worth] = await Promise.all([
    listAccounts(),
    getHoldings(),
    accountCoverage(),
    getNetWorth("1M"),
  ]);
  const buckets = new Map<AssetBucket, Map<string, AssetRow>>(ASSET_BUCKETS.map((key) => [key, new Map()]));
  const put = (bucket: AssetBucket, key: string, symbol: string, name: string, split: AssetAccountSplit) => {
    add(buckets.get(bucket)!, key, symbol, name, split);
  };

  for (const account of accounts) {
    if (account.kind !== "cash" || !account.active || !account.include_in_net_worth || account.balance === 0) continue;
    put("cash", `bank:${account.account_id}`, account.name, account.name, {
      account_id: account.account_id, account_name: account.name, quantity: null, value: account.balance,
    });
  }

  for (const holding of holdings) {
    if (!holding.account_id || holding.value === 0) continue;
    const bucket = bucketForHolding(holding.asset, holding.asset_class, holding.asset_name);
    put(bucket, holding.asset.toUpperCase(), holding.asset.toUpperCase(), holding.asset_name || holding.asset, {
      account_id: holding.account_id,
      account_name: holding.account_name || holding.account_id,
      quantity: holding.quantity,
      value: holding.value,
    });
  }

  for (const account of coverage) {
    if (account.coverage === "balance_only" && account.balance > 1) {
      const bucket: AssetBucket = isCoinbaseAccount(account) ? "crypto" : "unclassified";
      put(bucket, `balance:${account.account_id}`, account.name, account.name, {
        account_id: account.account_id, account_name: account.name, quantity: null, value: account.balance,
      });
    } else if (account.coverage === "partial" && account.unallocated > 1) {
      put("unclassified", `unallocated:${account.account_id}`, account.name, /empower/i.test(`${account.name} ${account.institution ?? ""}`) ? "Not itemized by Empower" : `${account.name} unallocated`, {
        account_id: account.account_id, account_name: account.name, quantity: null, value: account.unallocated,
      });
    }
  }

  const cashTotal = round2(accounts.filter((a) => a.kind === "cash" && a.active && a.include_in_net_worth).reduce((s, a) => s + a.balance, 0));
  const investmentsTotal = round2(coverage.reduce((s, a) => s + a.balance, 0));
  const classes: AssetClass[] = ASSET_BUCKETS.map((key) => {
    const assets = [...buckets.get(key)!.values()].sort((a, b) => b.value - a.value);
    const value = round2(assets.reduce((s, a) => s + a.value, 0));
    return {
      key,
      label: ASSET_BUCKET_LABEL[key],
      value,
      share_of_net_worth: worth.net_worth ? value / worth.net_worth : 0,
      assets,
    };
  }).filter((row) => row.value !== 0 || row.key !== "unclassified");

  const bucketTotal = round2(classes.reduce((s, c) => s + c.value, 0));
  const expected = round2(cashTotal + investmentsTotal);
  return {
    net_worth: worth.net_worth,
    cash_total: cashTotal,
    investments_total: investmentsTotal,
    bucket_total: bucketTotal,
    difference: round2(bucketTotal - expected),
    classes,
  };
}
