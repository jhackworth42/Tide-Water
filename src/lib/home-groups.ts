import type { Account, Kind } from "@/server/accounts";

export type HomeGroup = "cash" | "credit" | "investment" | "crypto" | "retirement" | "loan" | "property";

export const HOME_GROUP_LABEL: Record<HomeGroup, string> = {
  cash: "Cash",
  credit: "Credit cards",
  investment: "Investments",
  crypto: "Crypto",
  retirement: "Retirement",
  loan: "Loans",
  property: "Property",
};

export const HOME_GROUP_ORDER: HomeGroup[] = ["cash", "credit", "investment", "crypto", "retirement", "loan", "property"];

const RETIREMENT = /\b(401\s*\(?k\)?|403\s*b|457|ira|roth|retire(?:ment)?|pension|sep|simple ira)\b/i;

export function isRetirement(account: Pick<Account, "kind" | "account_type" | "name" | "account_name">) {
  if (account.kind !== "investment") return false;
  return RETIREMENT.test(`${account.account_type ?? ""} ${account.name} ${account.account_name ?? ""}`);
}

export function homeGroup(account: Pick<Account, "kind" | "account_type" | "name" | "account_name">): HomeGroup {
  if (isRetirement(account)) return "retirement";
  return account.kind as Kind;
}

export function showsHoldings(account: Pick<Account, "kind">) {
  return account.kind === "investment" || account.kind === "crypto";
}
