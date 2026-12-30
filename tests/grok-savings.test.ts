import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { sql } from "@/server/db";
import { call, rpc } from "./helpers";

test("savings entries can be created, confirmed, and totaled by type", async () => {
  const listed = await call("GET", "/grok-savings");
  expect(listed.status).toBe(200);
  const ids = listed.body.items.map((item: { entry_id: string }) => item.entry_id);
  expect(ids).toEqual(expect.arrayContaining(["grok_roth_cash_20261230", "grok_copilot_20261230", "grok_cointracker_20261230"]));
  expect(listed.body.annual_run_rate).toBeGreaterThanOrEqual(480);
  expect(listed.body.headline).toBe(listed.body.one_time_total + listed.body.annual_run_rate);
  expect(listed.body.replaced_apps.annual_run_rate).toBe(375);
  expect(listed.body.items.find((item: { entry_id: string }) => item.entry_id === "grok_cointracker_20261230")).toMatchObject({
    annual_value_usd: 280,
    basis: "Charged 2x $140 on Amex Plat 3005 on Dec 30, 2025; Prime auto-renews Dec 30, 2026",
  });
  expect(listed.body.by_type.find((row: { type: string }) => row.type === "yield").annual_run_rate).toBeGreaterThanOrEqual(105);
  expect(listed.body.by_type.find((row: { type: string }) => row.type === "subscription").annual_run_rate).toBeGreaterThanOrEqual(375);

  const created = await call("POST", "/grok-savings", {
    date: "2026-12-30",
    action: "Moved idle cash",
    annual_value_usd: 40,
    one_time_value_usd: 10,
    basis: "Test",
    status: "estimate",
    type: "yield",
    category: "cash yield",
  });
  expect(created.status).toBe(200);
  expect(created.body.type).toBe("yield");
  const updated = await call("PATCH", `/grok-savings/${created.body.entry_id}`, { status: "confirmed", annual_value_usd: 42 });
  expect(updated.body).toMatchObject({ status: "confirmed", annual_value_usd: 42 });

  const tools = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_grok_savings", arguments: {} } });
  expect(tools.body.result.structuredContent.replaced_apps.annual_run_rate).toBe(375);
  const mcpCreate = await rpc({
    jsonrpc: "2.0", id: 2, method: "tools/call",
    params: { name: "create_grok_savings", arguments: { date: "2026-12-30", action: "Used a card credit", one_time_value_usd: 25, basis: "Statement credit", type: "refund", status: "confirmed" } },
  });
  expect(mcpCreate.body.result.structuredContent.type).toBe("refund");
  const mcpUpdate = await rpc({
    jsonrpc: "2.0", id: 3, method: "tools/call",
    params: { name: "update_grok_savings", arguments: { entry_id: mcpCreate.body.result.structuredContent.entry_id, one_time_value_usd: 30 } },
  });
  expect(mcpUpdate.body.result.structuredContent.one_time_value_usd).toBe(30);
});

test("savings seeds leave a row that was edited through the API", async () => {
  const edited = await call("PATCH", "/grok-savings/grok_cointracker_20261230", {
    annual_value_usd: 140,
    replaced_by_tidewater: false,
  });
  expect(edited.status).toBe(200);
  const seed = await readFile("migrations/016_grok_savings.sql", "utf8");
  await sql(seed.slice(seed.indexOf("insert into grok_savings")));
  await sql(await readFile("migrations/017_cointracker_savings.sql", "utf8"));
  const listed = await call("GET", "/grok-savings");
  expect(listed.body.items.find((item: { entry_id: string }) => item.entry_id === "grok_cointracker_20261230")).toMatchObject({
    annual_value_usd: 140,
    replaced_by_tidewater: false,
  });
  await call("PATCH", "/grok-savings/grok_cointracker_20261230", {
    annual_value_usd: 280,
    replaced_by_tidewater: true,
  });
});
