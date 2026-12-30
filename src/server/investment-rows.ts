/**
 * Turns brokerage and crypto rows into the ledger columns Tidewater stores.
 *
 * Plaid investment holdings often leave `ticker_symbol` empty and put the coin in
 * `unofficial_currency_code`. A sync that copies only `asset` or `ticker_symbol`
 * stores those positions with no symbol, and Coinbase (`ins_101967`) then looks empty.
 */

export type Row = Record<string, unknown>;

const INSTITUTIONS: Record<string, string> = {
  ins_101967: "Coinbase",
};

const text = (value: unknown) => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
};

const num = (value: unknown) => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
};

export function institutionName(row: Row) {
  const named = text(row.institution);
  if (named) return named;
  const id = text(row.institution_id) ?? text(row.institution_name);
  if (!id) return null;
  return INSTITUTIONS[id] ?? (id.startsWith("ins_") ? null : id);
}

export function isCoinbase(row: Row) {
  const id = text(row.institution_id);
  const name = `${institutionName(row) ?? ""} ${text(row.account_name) ?? ""} ${text(row.institution) ?? ""}`;
  return id === "ins_101967" || /coinbase/i.test(name);
}

/** Symbol for a holding or trade. Crypto rows use the unofficial currency when the ticker is blank. */
export function assetSymbol(row: Row) {
  const given = text(row.asset) ?? text(row.ticker_symbol);
  if (given) return given.replace(/-USD$/i, "");
  const coin = text(row.unofficial_currency_code) ?? text(row.iso_currency_code);
  return coin ? coin.toUpperCase() : null;
}

function cryptoType(row: Row) {
  const kind = `${text(row.security_type) ?? ""} ${text(row.asset_class) ?? ""} ${text(row.type) ?? ""} ${text(row.subtype) ?? ""}`;
  return /crypto/i.test(kind) || Boolean(text(row.unofficial_currency_code)) || isCoinbase(row);
}

export function accountTypeOf(row: Row) {
  const given = text(row.account_type) ?? text(row.subtype) ?? text(row.type);
  if (cryptoType(row) || /coinbase|kraken/i.test(`${institutionName(row) ?? ""} ${text(row.account_name) ?? ""}`)) {
    return given && /crypto|exchange|broker|invest/i.test(given) ? given : "crypto exchange";
  }
  return given;
}

function stampDate(row: Row, today: string) {
  const raw = text(row.snapshot_date) ?? text(row.trade_date) ?? text(row.date) ?? text(row.institution_price_as_of);
  return raw ? raw.slice(0, 10) : today;
}

function stampTime(row: Row) {
  const raw = text(row.trade_ts_utc) ?? text(row.transaction_datetime) ?? text(row.datetime);
  return raw;
}

/** One positions_snapshots row. Missing price or value is filled from the other when quantity is known. */
export function normalizePosition(row: Row, today: string): Row {
  const asset = assetSymbol(row);
  const quantity = num(row.quantity);
  let price = num(row.price) ?? num(row.institution_price);
  let value = num(row.value_usd) ?? num(row.institution_value);
  if (value == null && quantity != null && price != null) value = quantity * price;
  if (price == null && quantity && value != null) price = value / quantity;
  const cost = num(row.cost_basis_usd) ?? num(row.cost_basis);
  const institution = institutionName(row);
  return {
    ...row,
    snapshot_date: stampDate(row, today),
    ...(institution ? { institution } : {}),
    ...(text(row.account_name) ?? text(row.name) ?? text(row.official_name)
      ? { account_name: text(row.account_name) ?? text(row.name) ?? text(row.official_name) }
      : {}),
    ...(accountTypeOf(row) ? { account_type: accountTypeOf(row) } : {}),
    asset,
    asset_name: text(row.asset_name) ?? text(row.security_name) ?? asset,
    quantity,
    price,
    value_usd: value,
    cost_basis_usd: cost,
    asset_class: text(row.asset_class) ?? (cryptoType(row) ? "cryptocurrency" : null),
  };
}

const TRADE_SIDE: Record<string, string> = {
  buy: "buy", sell: "sell",
};

/** One trades row from a ledger trade or a Plaid investment transaction. */
export function normalizeTrade(row: Row, today: string): Row | null {
  const type = (text(row.side) ?? text(row.type) ?? text(row.subtype) ?? "").toLowerCase();
  const asset = assetSymbol(row);
  if (!asset && !text(row.trade_key) && !text(row.investment_transaction_id)) return null;
  const quantity = num(row.quantity);
  const price = num(row.price);
  const amount = num(row.notional_usd) ?? num(row.amount);
  const side = TRADE_SIDE[type] ?? (type || null);
  const when = stampTime(row);
  return {
    ...row,
    trade_key: text(row.trade_key) ?? text(row.investment_transaction_id) ?? undefined,
    trade_date: stampDate(row, today),
    trade_ts_utc: when,
    ...(institutionName(row) ? { institution: institutionName(row) } : {}),
    ...(text(row.account_name) ?? text(row.name) ? { account_name: text(row.account_name) ?? text(row.name) } : {}),
    ...(accountTypeOf(row) ? { account_type: accountTypeOf(row) } : {}),
    asset,
    asset_name: text(row.asset_name) ?? text(row.security_name) ?? asset,
    asset_class: text(row.asset_class) ?? (cryptoType(row) ? "cryptocurrency" : null),
    side,
    quantity: quantity == null ? null : Math.abs(quantity),
    price,
    notional_usd: amount == null ? null : Math.abs(amount),
    fee: num(row.fee) ?? num(row.fees),
    raw_type: text(row.raw_type) ?? text(row.type) ?? text(row.subtype),
  };
}

function liabilityOf(row: Row) {
  const nested = row.liabilities && typeof row.liabilities === "object" ? row.liabilities as Row : null;
  const credit = nested?.credit && typeof nested.credit === "object" ? nested.credit as Row : null;
  return credit ?? nested ?? row;
}

export function normalizeAccount(row: Row): Row {
  const institution = institutionName(row);
  const account_name = text(row.account_name) ?? text(row.name) ?? text(row.official_name);
  const account_type = accountTypeOf(row);
  const liability = liabilityOf(row);
  const due = text(liability.next_payment_due_date) ?? text(row.next_payment_due_date);
  const minimum = num(liability.minimum_payment_amount) ?? num(liability.minimum_payment) ?? num(row.minimum_payment);
  const statement = num(liability.last_statement_balance) ?? num(liability.statement_balance) ?? num(row.statement_balance);
  return {
    ...row,
    ...(institution ? { institution } : {}),
    ...(account_name ? { account_name } : {}),
    ...(account_type ? { account_type } : {}),
    ...(due ? { next_payment_due_date: due.slice(0, 10) } : {}),
    ...(minimum != null ? { minimum_payment: minimum } : {}),
    ...(statement != null ? { statement_balance: statement } : {}),
  };
}
