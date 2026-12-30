import type { Account } from "@/server/accounts";

export type BankKind = "Checking" | "Savings" | "Other cash";

/** Explicit classification only: an unclassified cash account isn't necessarily checking. */
export function bankKind(account: Pick<Account, "account_type" | "name">): BankKind {
  const type = account.account_type ?? "";
  const classify = (value: string): BankKind | null => {
    if (/\b(checking|current account|chequing)\b/i.test(value)) return "Checking";
    if (/\b(savings?|money market|certificate of deposit|cd|time deposit)\b/i.test(value)) return "Savings";
    return null;
  };
  return classify(type.replaceAll("_", " ")) ?? classify(account.name) ?? "Other cash";
}
