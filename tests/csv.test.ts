import Papa from "papaparse";
import { describe, expect, it } from "vitest";
import { type Cells, guessMapping, isCopilotExport, ledgerRows, ledgerTable, parseDate, parseMoney, planImport } from "@/lib/csv";
import { call } from "./helpers";

const read = (text: string) => {
  const { data, meta } = Papa.parse<Cells>(text.trim(), { header: true, skipEmptyLines: "greedy" });
  return { lines: data, headers: meta.fields ?? [] };
};
const plan = (text: string, over: Partial<Parameters<typeof planImport>[2]> = {}) => {
  const { lines, headers } = read(text);
  return planImport(lines, guessMapping(headers), { flip: isCopilotExport(headers), account_id: "", accounts: [], ...over });
};

describe("reading values", () => {
  it("reads money the ways banks write it", () => {
    const cases: [string, number | null][] = [
      ["$1,234.56", 1234.56], ["-$5.00", -5], ["(12.30)", -12.3], ["7.25-", -7.25], ["\u22123.10", -3.1], ["+40", 40], ["", null], ["$", null], ["n/a", null],
    ];
    for (const [text, value] of cases) expect(parseMoney(text), text).toBe(value);
  });

  it("reads dates and refuses impossible ones", () => {
    expect(parseDate("2026-03-05T10:00:00Z")).toBe("2026-03-05");
    expect(parseDate("3/5/26")).toBe("2026-03-05");
    expect(parseDate("3/5/2026", true)).toBe("2026-05-03");
    expect(parseDate("Mar 5, 2026")).toBe("2026-03-05");
    expect(parseDate("02/30/2026")).toBeNull();
    expect(parseDate("soon")).toBeNull();
  });
});

describe("planning an import", () => {
  it("handles separate debit and credit columns", async () => {
    const p = await plan("Posted Date,Description,Debit,Credit\n01/05/2026,Grocer,20.50,\n01/06/2026,Refund,,8.00", { account_id: "chk" });
    expect(p.rows.map((r) => [r.txn_date, r.amount, r.account_id])).toEqual([["2026-01-05", -20.5, "chk"], ["2026-01-06", 8, "chk"]]);
  });

  it("works out day-first dates from the file as a whole", async () => {
    const p = await plan("Date,Name,Amount\n03/04/2026,A,-1\n25/04/2026,B,-1", { account_id: "chk" });
    expect(p.rows.map((r) => r.txn_date)).toEqual(["2026-04-03", "2026-04-25"]);
  });

  it("flips Copilot's signs and creates the accounts it names once", async () => {
    const p = await plan(
      "date,name,amount,status,category,parent category,excluded,tags,type,account,account mask,note,recurring\n" +
      "2026-01-05,Cafe,4.50,posted,Coffee,Food,false,\"work,trip\",regular,Rewards Card,1111,hi,\n" +
      "2026-01-06,Payroll,-2000,pending,,,true,,income,Checking,2222,,",
      { accounts: [{ account_id: "main", name: "Checking", account_name: "Checking", last4: "2222" }] },
    );
    expect(p.new_accounts).toEqual([{ account_id: "csv-rewards-card-1111", account_name: "Rewards Card", last4: "1111", kind: "credit" }]);
    expect(p.rows[0]).toMatchObject({ amount: -4.5, tags: ["work", "trip"], notes: "hi", status: "posted" });
    expect(p.rows[1]).toMatchObject({ amount: 2000, account_id: "main", status: "pending", excluded: true });
  });

  it("keeps identical purchases apart, with ids that don't change between runs", async () => {
    const file = "Date,Name,Amount\n2026-01-05,Bus,-2.75\n2026-01-05,Bus,-2.75";
    const [a, b] = [await plan(file, { account_id: "chk" }), await plan(file, { account_id: "chk" })];
    expect(new Set(a.rows.map((r) => r.transaction_id)).size).toBe(2);
    expect(b.rows).toEqual(a.rows);
  });

  it("reports the line of each row it can't read", async () => {
    const p = await plan("Date,Name,Amount\nsoon,A,-1\n2026-01-05,,-1\n2026-01-05,C,lots\n2026-01-05,D,-1", { account_id: "chk" });
    expect(p.problems.map((x) => x.line)).toEqual([2, 3, 4]);
    expect(p.rows).toHaveLength(1);
  });
});

describe("against the API", () => {
  it("imports a planned file twice without duplicates", async () => {
    const p = await plan("Date,Name,Amount,Account\n2026-01-05,Bus,-2.75,Side Checking\n2026-01-05,Bus,-2.75,Side Checking");
    const body = { source: "csv", accounts: p.new_accounts, transactions: p.rows };
    const first = await call("POST", "/sync/batch", body);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.results.transactions.rows_inserted).toBe(2);
    expect((await call("POST", "/sync/batch", body)).body.results.transactions.rows_inserted).toBe(0);
  });

  it("reads back every ledger table it exports", async () => {
    for (const table of ["accounts", "trades", "cash_flows", "positions_snapshots", "ingest_runs"]) {
      const { lines, headers } = read((await call("GET", `/export/${table}.csv`)).body);
      expect(lines.length, table).toBeGreaterThan(0);
      const res = await call("POST", "/sync/batch", { source: "csv", [ledgerTable(headers)!]: ledgerRows(lines) });
      expect(res.status, `${table}: ${JSON.stringify(res.body).slice(0, 400)}`).toBe(200);
      const [counts] = Object.values(res.body.results) as { rows_read: number; rows_inserted: number }[];
      expect(counts, table).toMatchObject({ rows_read: lines.length, rows_inserted: 0 });
    }
  });
});
