import type { Kind } from "@/server/accounts";

export const KIND_LABEL: Record<Kind, string> = {
  cash: "Cash", credit: "Credit cards", investment: "Investments", crypto: "Crypto", loan: "Loans", property: "Property",
};
export const KIND_COLOR: Record<Kind, string> = {
  cash: "var(--good)", investment: "var(--accent)", crypto: "var(--warn)", property: "var(--muted)", credit: "var(--bad)", loan: "#8f8f8f",
};
export const KIND_ORDER: Kind[] = ["cash", "credit", "investment", "crypto", "property", "loan"];
