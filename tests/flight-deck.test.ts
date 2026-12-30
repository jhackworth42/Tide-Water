import { describe, expect, it } from "vitest";
import { bankKind } from "@/lib/bank-kind";
import { homeGroup, isRetirement } from "@/lib/home-groups";
import { investPeriodStart, pricePnl } from "@/lib/invest-period";
import { sectorFor } from "@/server/sectors";

describe("Home groups", () => {
  it("classifies bank accounts without assuming unclassified cash is checking", () => {
    expect(bankKind({ account_type: "checking", name: "Bank" })).toBe("Checking");
    expect(bankKind({ account_type: "savings", name: "Bank" })).toBe("Savings");
    expect(bankKind({ account_type: "cash", name: "Bank" })).toBe("Other cash");
    expect(bankKind({ account_type: null, name: "My Checking" })).toBe("Checking");
  });
  it("puts retirement accounts in their own group", () => {
    expect(isRetirement({ kind: "investment", account_type: "401k", name: "Employer 401(k)", account_name: "Employer 401(k)" })).toBe(true);
    expect(isRetirement({ kind: "investment", account_type: "roth ira", name: "Roth IRA", account_name: "Roth IRA" })).toBe(true);
    expect(homeGroup({ kind: "investment", account_type: "brokerage", name: "Individual Brokerage", account_name: "Individual Brokerage" })).toBe("investment");
    expect(homeGroup({ kind: "crypto", account_type: "crypto", name: "Wallet", account_name: "Wallet" })).toBe("crypto");
  });
});

describe("Investment periods", () => {
  it("starts 1D and 7D on calendar days and All with no start", () => {
    expect(investPeriodStart("1D", "2026-12-30")).toBe("2026-12-29");
    expect(investPeriodStart("7D", "2026-12-30")).toBe("2026-12-23");
    expect(investPeriodStart("ALL", "2026-12-30")).toBeNull();
  });
  it("marks a price move approximate when the share count changed", () => {
    expect(pricePnl(2, 10, 12, false)).toEqual({ amount: 4, quality: "prices" });
    expect(pricePnl(2, 10, 12, true)).toEqual({ amount: 4, quality: "approximate" });
    expect(pricePnl(2, null, 12, false)).toBeNull();
  });
  it("labels broad funds, tech indexes, and crypto", () => {
    expect(sectorFor("VTI", "ETFs")).toBe("Broad market");
    expect(sectorFor("SCHB", "ETFs")).toBe("Broad market");
    expect(sectorFor("QQQM", "ETFs")).toBe("Tech-heavy index");
    expect(sectorFor("BTC", "Crypto")).toBe("Crypto");
    expect(sectorFor("HYPE", "Crypto")).toBe("Crypto");
  });
});
