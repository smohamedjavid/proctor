// Fakes for the data providers, so tests never touch the network.
export function seeded(seed = 7) { let s = seed; return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; }; }

const pool = (name, address, dex, reserve, vol, price = '0.5') => ({ attributes: { name, address, reserve_in_usd: String(reserve), volume_usd: { h24: String(vol) }, base_token_price_usd: price, pool_created_at: '2026-01-01T00:00:00Z' }, relationships: { dex: { data: { id: dex } } } });

export function fakeCg({ deadPools = true } = {}) {
  const calls = [];
  const fn = async (path, query = {}) => {
    calls.push([path, query]);
    const ok = (body) => ({ body, endpoint: `${path}${Object.keys(query).length ? `?${new URLSearchParams(query)}` : ''}`, fetched_at: '2026-12-15T10:00:00.000Z' });
    if (path === '/coins/markets') {
      if (query.ids) {
        const i = Number(String(query.ids).replace('coin', ''));
        return ok([{ id: query.ids, name: `Coin ${i}`, market_cap: 1e8, fully_diluted_valuation: i % 5 === 0 ? 5e8 : 1.1e8, price_change_percentage_24h: i % 2 ? 3.2 : -4.1 }]);
      }
      return ok(Array.from({ length: 250 }, (_, i) => ({ id: `coin${i}`, name: `Coin ${i}`, symbol: `sym${i}`, market_cap: 1e8, fully_diluted_valuation: i % 5 === 0 ? 5e8 : 1.1e8, price_change_percentage_24h: i % 2 ? 3.2 : -4.1 })));
    }
    if (path === '/search') {
      const q = String(query.query).toLowerCase();
      return ok({ coins: /^sym\d+$/.test(q) ? [{ id: `${q}-a`, symbol: q.toUpperCase() }, { id: `${q}-b`, symbol: q.toUpperCase() }] : [] });
    }
    if (path === '/simple/price') return ok({ solana: { usd: 100 } });
    if (path === '/search/trending') return ok({ coins: Array.from({ length: 5 }, (_, i) => ({ item: { id: `trend${i}`, name: `Trend ${i}` } })) });
    if (/\/tokens\/[^/]+\/pools$/.test(path)) return ok({ data: [pool('A / SOL', 'PoolA' + 'x'.repeat(30), 'orca', 900000, 10000), pool('A / USDC', 'PoolB' + 'x'.repeat(30), 'raydium', 100000, 400000), pool('A / X', 'PoolC' + 'x'.repeat(30), 'meteora', 5000, 100)] });
    if (path === '/onchain/pools/megafilter') return ok({ data: deadPools ? [pool('GHOST / SOL', 'Dead' + 'x'.repeat(30), 'pump-fun', 1200, 0, '0.0000016')] : [] });
    throw new Error(`fakeCg: unexpected ${path}`);
  };
  fn.calls = calls;
  return fn;
}

export const fakeSol = {
  async supply() { return { amount: '1000000000000', decimals: 6, uiAmountString: '1000000' }; },
  async mintInfo() { return { mintAuthority: null, freezeAuthority: null, decimals: 6, supply: '1' }; },
};
