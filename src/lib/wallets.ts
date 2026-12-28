export const WALLET_KINDS = ["evm", "solana", "hyperliquid"] as const;
export type WalletKind = (typeof WALLET_KINDS)[number];
export const WALLET_KIND_LABEL: Record<WalletKind, string> = { evm: "EVM", solana: "Solana", hyperliquid: "Hyperliquid" };

export const EVM_CHAINS = ["ethereum", "arbitrum", "base", "optimism", "polygon", "hyperevm"] as const;
export type EvmChain = (typeof EVM_CHAINS)[number];
export const CHAIN_LABEL: Record<EvmChain, string> = {
  ethereum: "Ethereum", arbitrum: "Arbitrum", base: "Base", optimism: "Optimism", polygon: "Polygon", hyperevm: "HyperEVM",
};

const HEX = /^0x[0-9a-fA-F]{40}$/;
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** A Solana address is the base58 text of exactly 32 bytes; many 32-44 character strings are not. */
function isSolana(text: string) {
  if (!BASE58.test(text)) return false;
  let n = BigInt(0);
  for (const c of text) n = n * BigInt(58) + BigInt(ALPHABET.indexOf(c));
  const bytes = n === BigInt(0) ? 0 : Math.ceil(n.toString(16).length / 2);
  return bytes + text.match(/^1*/)![0].length === 32;
}

/** True for text shaped like a private key or recovery phrase, which must never leave the browser. */
export function looksSecret(text: string) {
  const t = text.trim();
  return (
    /^(0x)?[0-9a-fA-F]{64}$/.test(t) ||
    /^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(t) ||
    /^\[\s*\d{1,3}(\s*,\s*\d{1,3}){20,}\s*\]?$/.test(t) ||
    /^[a-z]{3,8}([\s,]+[a-z]{3,8}){11,23}$/i.test(t)
  );
}

export function guessKind(address: string): WalletKind | null {
  const t = address.trim();
  return HEX.test(t) ? "evm" : isSolana(t) ? "solana" : null;
}

/** What is wrong with an address, or null when it is fine. Never repeats the text, which could be a secret. */
export function addressProblem(kind: WalletKind, address: string): string | null {
  const t = address.trim();
  if (!t) return "Paste a wallet address";
  if (looksSecret(t)) return "That looks like a private key or recovery phrase. Never share it. Paste the public address instead";
  if (kind === "solana") {
    if (HEX.test(t)) return "That is an EVM address. Pick EVM or Hyperliquid";
    return isSolana(t) ? null : "A Solana address is 32 to 44 letters and numbers";
  }
  if (HEX.test(t)) return null;
  if (isSolana(t)) return "That is a Solana address. Pick Solana";
  if (/\.eth$/i.test(t)) return "Names such as .eth are not supported. Paste the address that starts with 0x";
  return `${kind === "evm" ? "An EVM" : "A Hyperliquid"} address is 0x followed by 40 characters, using 0-9 and a-f`;
}

/** One spelling per wallet: capitals in a 0x address are only a checksum, while in a Solana address they matter. */
export const normalizeAddress = (kind: WalletKind, address: string) =>
  kind === "solana" ? address.trim() : address.trim().toLowerCase();

export const shortAddress = (address: string) => `${address.slice(0, address.startsWith("0x") ? 6 : 4)}\u2026${address.slice(-4)}`;
