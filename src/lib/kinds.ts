import type { Kind } from "@/server/accounts";

export const KIND_LABEL: Record<Kind, string> = {
  cash: "Cash", credit: "Credit cards", investment: "Investments", crypto: "Crypto", loan: "Loans", property: "Property",
};
export const KIND_COLOR: Record<Kind, string> = {
  cash: "#46c7a4", investment: "#5f9bf5", crypto: "#f0b45a", property: "#b98af2", credit: "#f2849a", loan: "#ee9365",
};
export const KIND_ORDER: Kind[] = ["cash", "credit", "investment", "crypto", "property", "loan"];
