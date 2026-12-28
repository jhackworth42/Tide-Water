/** One asset as a wallet holds it in one place. */
export type Held = {
  asset: string;
  name: string;
  quantity: number;
  /** CoinGecko id, for assets priced after the balances arrive. */
  price_id?: string;
  /** Set by the syncer when the source also gives the price. */
  price: number | null;
  /** For open perps: profit or loss, instead of quantity times price. */
  value?: number;
  cost?: number | null;
  perp?: boolean;
};

/** One chain or venue that can fail on its own. `holdings` is missing when it did. */
export type Section = { key: string; label: string; holdings?: Held[]; error?: string };

export type WalletRead = {
  sections: Section[];
  trades: Record<string, unknown>[];
  /** Problems that leave the balances right, such as trades that did not load. */
  warnings: string[];
};
