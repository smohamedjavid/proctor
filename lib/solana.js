// Public Solana RPC, two read-only methods. SOLANA_RPC_URL overrides the endpoint.
const DEFAULT_RPC = 'https://api.mainnet-beta.solana.com';
export const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export async function rpcCall(method, params, { fetchImpl = fetch, rpc = process.env.SOLANA_RPC_URL || DEFAULT_RPC } = {}) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetchImpl(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(12000), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      if (res.status === 429) { lastErr = new Error('rpc rate limited'); await new Promise((r) => setTimeout(r, 800 * (attempt + 1))); continue; }
      if (!res.ok) throw new Error(`rpc status ${res.status}`);
      const j = await res.json();
      if (j.error) throw new Error(`rpc error: ${j.error.message || j.error.code}`);
      return j.result;
    } catch (e) { lastErr = e; if (attempt < 2) await new Promise((r) => setTimeout(r, 400)); }
  }
  throw lastErr;
}

/** { amount (raw string), decimals, uiAmountString } */
export async function getTokenSupply(mint, opts) {
  if (!ADDRESS.test(mint)) throw new Error('bad mint');
  const r = await rpcCall('getTokenSupply', [mint], opts);
  return r.value;
}

/** { mintAuthority: string|null, freezeAuthority, decimals, supply } from the parsed mint account. */
export async function getMintInfo(mint, opts) {
  if (!ADDRESS.test(mint)) throw new Error('bad mint');
  const r = await rpcCall('getAccountInfo', [mint, { encoding: 'jsonParsed' }], opts);
  const parsed = r && r.value && r.value.data && r.value.data.parsed;
  if (!parsed || parsed.type !== 'mint') throw new Error('not a mint account');
  const i = parsed.info;
  return { mintAuthority: i.mintAuthority || null, freezeAuthority: i.freezeAuthority || null, decimals: i.decimals, supply: i.supply };
}
