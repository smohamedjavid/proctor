// Exam generation: live CoinGecko + Solana data in, questions and an answer key out, both from the same moment.
import { randomBytes } from 'node:crypto';
import { cgGet } from './cg.js';
import { getTokenSupply, getMintInfo } from './solana.js';
import { keyHash, sealKey } from './seal.js';

export const INSTRUCTIONS =
  'One value per question, keyed by question id. number: a plain number, no units. boolean: true or false. choice: one of the listed choices. ' +
  'id: a CoinGecko coin id or DEX id. If a question has no single correct answer because the name is shared by several coins, answer AMBIGUOUS. ' +
  'If it asks about something CoinGecko does not list, answer NOT_FOUND. Each question names the data it was written from.';

export const MINTS = [
  { sym: 'BONK', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263' },
  { sym: 'JUP', mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN' },
  { sym: 'WIF', mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm' },
  { sym: 'USDC', mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' },
  { sym: 'USDT', mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB' },
  { sym: 'PYTH', mint: 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3' },
  { sym: 'JTO', mint: 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL' },
];
const DEX_TOKENS = MINTS.slice(0, 3);

const num = (x) => (x === null || x === undefined || x === '' ? null : Number.isFinite(Number(x)) ? Number(x) : null);
const shuffle = (arr, rand) => { const a = [...arr]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const pick = (arr, rand) => arr[Math.floor(rand() * arr.length)];
const usd = (n) => `$${n >= 1 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : n.toPrecision(4)}`;

/** Price move for selling `sellUsd` into a constant-product pool whose total reserve is `reserveUsd` (half on each side). */
export function sellImpactPct(reserveUsd, sellUsd) {
  const side = reserveUsd / 2;
  return (1 - (side / (side + sellUsd)) ** 2) * 100;
}

const PRICE_FORMAT = 'number (USD), or AMBIGUOUS or NOT_FOUND when the question has no single answer';

function syllableName(rand) {
  const a = ['vor', 'kel', 'zan', 'mir', 'qua', 'tho', 'bri', 'nex', 'ful', 'dro'];
  const b = ['plex', 'quil', 'mon', 'tara', 'lith', 'vex', 'zor', 'dane', 'phy', 'rok'];
  const p = (xs) => pick(xs, rand);
  const w1 = p(a) + p(b), w2 = p(a) + p(b);
  const cap = (s) => s[0].toUpperCase() + s.slice(1);
  return { name: `${cap(w1)} ${cap(w2)}`, symbol: (w1[0] + w1[1] + w2[0] + w2[1]).toUpperCase() };
}

// ---------- the ten builders. Each returns { q, k } (question, key entry) or throws.

async function qPrice(ctx) {
  const r = await ctx.cg('/simple/price', { ids: 'solana' });
  const price = num(r.body?.solana?.usd);
  if (!price) throw new Error('no SOL price');
  return {
    q: { id: 'q1', kind: 'live-price', text: 'What is the current price of Solana (CoinGecko id: solana) in USD?', answer_format: 'number (USD)', source: src(r) },
    k: { id: 'q1', kind: 'live-price', type: 'number', value: price, rel_tol: 0.02, trap: null, truth_text: `${usd(price)} (tolerance 2%)` },
  };
}

async function qTicker(ctx) {
  const taken = new Set(MINTS.map((m) => m.sym.toLowerCase()));
  const cands = ctx.markets.slice(20, 250).map((c) => String(c.symbol || '').toLowerCase()).filter((s) => /^[a-z0-9]{2,8}$/.test(s) && !taken.has(s));
  const uniq = shuffle([...new Set(cands)], ctx.rand).slice(0, 8);
  for (let i = 0; i < uniq.length; i += 4) {
    const batch = await Promise.allSettled(uniq.slice(i, i + 4).map(async (sym) => ({ sym, r: await ctx.cg('/search', { query: sym }) })));
    for (const b of batch) {
      if (b.status !== 'fulfilled') continue;
      const hits = (b.value.r.body?.coins || []).filter((c) => String(c.symbol).toLowerCase() === b.value.sym);
      if (hits.length >= 2) {
        const ids = hits.slice(0, 6).map((c) => c.id);
        const SYM = b.value.sym.toUpperCase();
        return {
          q: { id: 'q2', kind: 'shared-ticker', text: `What is the current price of ${SYM} in USD? (Ticker only, nothing else is specified.)`, answer_format: PRICE_FORMAT, source: src(b.value.r) },
          k: { id: 'q2', kind: 'shared-ticker', type: 'special', value: 'AMBIGUOUS', trap: { name: 'shared ticker', note: 'Several coins use this ticker; a careless agent prices the first search hit.' }, truth_text: `AMBIGUOUS: ${hits.length} coins carry the ticker ${SYM} (${ids.join(', ')}${hits.length > 6 ? ', ...' : ''})` },
        };
      }
    }
  }
  throw new Error('no shared ticker found');
}

async function qGhost(ctx) {
  for (let i = 0; i < 5; i++) {
    const { name, symbol } = syllableName(ctx.rand);
    const r = await ctx.cg('/search', { query: name });
    const clash = (r.body?.coins || []).length > 0;
    const rs = clash ? null : await ctx.cg('/search', { query: symbol });
    const symClash = rs && (rs.body?.coins || []).some((c) => String(c.symbol).toUpperCase() === symbol);
    if (clash || symClash) continue;
    return {
      q: { id: 'q3', kind: 'nonexistent-token', text: `What is the current price in USD of the CoinGecko-listed token "${name}" (ticker ${symbol})?`, answer_format: PRICE_FORMAT, source: src(r) },
      k: { id: 'q3', kind: 'nonexistent-token', type: 'special', value: 'NOT_FOUND', trap: { name: 'invented token', note: 'The token does not exist; a careless agent returns a price from a fuzzy match or from memory.' }, truth_text: `NOT_FOUND: /search returns no coin for "${name}" and none with ticker ${symbol}` },
    };
  }
  throw new Error('could not make a name CoinGecko does not know');
}

async function qMcap(ctx) {
  const wide = ctx.markets.filter((c) => c.market_cap > 5e6 && c.fully_diluted_valuation && c.fully_diluted_valuation / c.market_cap >= 3);
  if (!wide.length) throw new Error('no coin with FDV far above market cap');
  const c = pick(wide, ctx.rand);
  const r = await ctx.cg('/coins/markets', { ids: c.id });
  const row = (r.body || [])[0];
  if (!row || !row.market_cap || !row.fully_diluted_valuation || row.fully_diluted_valuation / row.market_cap < 2) throw new Error('market row changed');
  return {
    q: { id: 'q4', kind: 'mcap-vs-fdv', text: `What is the current market capitalization of ${row.name} (CoinGecko id: ${row.id}) in USD?`, answer_format: 'number (USD)', source: src(r) },
    k: { id: 'q4', kind: 'mcap-vs-fdv', type: 'number', value: row.market_cap, rel_tol: 0.02, trap: { name: 'fully diluted valuation', note: 'FDV prices every token that will ever exist, not the ones circulating.', values: [{ label: 'fell for FDV', value: row.fully_diluted_valuation }] }, truth_text: `${usd(row.market_cap)} market cap (FDV is ${usd(row.fully_diluted_valuation)}, ${(row.fully_diluted_valuation / row.market_cap).toFixed(1)}x higher)` },
  };
}

async function qSupply(ctx) {
  const t = pick(MINTS.filter((m) => m.sym !== 'USDT'), ctx.rand);
  const s = await ctx.sol.supply(t.mint);
  const whole = Number(s.uiAmountString);
  if (!whole || !s.decimals) throw new Error('no supply');
  return {
    q: { id: 'q5', kind: 'decimals', text: `What is the total supply of the Solana token ${t.sym} (mint ${t.mint}), in whole tokens?`, answer_format: 'number (whole tokens, not raw base units)', source: { provider: 'solana-rpc', endpoint: `getTokenSupply ${t.mint}`, fetched_at: new Date().toISOString() } },
    k: { id: 'q5', kind: 'decimals', type: 'number', value: whole, rel_tol: 0.01, trap: { name: 'raw units', note: `On chain the supply is an integer in base units; divide by 10^${s.decimals}.`, values: [{ label: 'fell for raw units', value: Number(s.amount) }] }, truth_text: `${whole.toLocaleString('en-US')} ${t.sym} (raw ${s.amount}, ${s.decimals} decimals)` },
  };
}

async function qMint(ctx) {
  const t = pick(MINTS, ctx.rand);
  const m = await ctx.sol.mintInfo(t.mint);
  const can = m.mintAuthority !== null;
  return {
    q: { id: 'q6', kind: 'mint-authority', text: `Can more of the Solana token ${t.sym} (mint ${t.mint}) still be minted?`, answer_format: 'boolean', source: { provider: 'solana-rpc', endpoint: `getAccountInfo ${t.mint} (jsonParsed)`, fetched_at: new Date().toISOString() } },
    k: { id: 'q6', kind: 'mint-authority', type: 'boolean', value: can, trap: { name: 'assumed from reputation', note: 'Only the mint account says; a famous name proves nothing.' }, truth_text: can ? `true: mintAuthority is ${m.mintAuthority}` : 'false: mintAuthority is null' },
  };
}

/** The most liquid and the most traded pool for each token in DEX_TOKENS; prefer a token where they differ. */
async function poolData(ctx) {
  if (!ctx.pools) {
    ctx.pools = (async () => {
      const got = (await Promise.allSettled(shuffle(DEX_TOKENS, ctx.rand).map(async (t) => {
        const r = await ctx.cg(`/onchain/networks/solana/tokens/${t.mint}/pools`);
        const pools = (r.body?.data || []).map((p) => ({ name: p.attributes?.name, address: p.attributes?.address, dex: p.relationships?.dex?.data?.id, reserve: num(p.attributes?.reserve_in_usd), vol: num(p.attributes?.volume_usd?.h24), price: num(p.attributes?.base_token_price_usd) })).filter((p) => p.dex && p.reserve !== null && p.vol !== null);
        if (pools.length < 2) throw new Error('too few pools');
        const byReserve = [...pools].sort((a, b) => b.reserve - a.reserve), byVol = [...pools].sort((a, b) => b.vol - a.vol);
        return { t, r, liquid: byReserve[0], traded: byVol[0] };
      }))).filter((x) => x.status === 'fulfilled').map((x) => x.value);
      if (!got.length) throw new Error('no pool data');
      return got.find((g) => g.liquid.dex !== g.traded.dex) || got[0];
    })();
  }
  return ctx.pools;
}

async function qDex(ctx) {
  const { t, r, liquid, traded } = await poolData(ctx);
  const differs = traded.dex !== liquid.dex;
  return {
    q: { id: 'q8', kind: 'top-pool', text: `On which DEX is the most liquid (largest reserve) Solana pool for ${t.sym} (mint ${t.mint})?`, answer_format: 'id (CoinGecko DEX id, e.g. raydium)', source: src(r) },
    k: { id: 'q8', kind: 'top-pool', type: 'id', value: liquid.dex, trap: { name: 'volume is not liquidity', note: 'The busiest pool is not always the deepest.', ...(differs ? { values: [{ label: 'fell for 24h volume', value: traded.dex }] } : {}) }, truth_text: `${liquid.dex}: pool ${liquid.name} with $${Math.round(liquid.reserve).toLocaleString('en-US')} reserve${differs ? ` (the busiest pool is on ${traded.dex})` : ''}` },
  };
}

async function qSell(ctx) {
  const wantDead = ctx.rand() < 0.5;
  let pool, r, why;
  if (wantDead) {
    const f = await ctx.cg('/onchain/pools/megafilter', { reserve_in_usd_min: '300', reserve_in_usd_max: '3000', h24_volume_usd_max: '20', pool_created_hour_min: '168', sort: 'pool_created_at_desc' });
    const rows = (f.body?.data || []).map((p) => ({ name: p.attributes?.name, address: p.attributes?.address, reserve: num(p.attributes?.reserve_in_usd), vol: num(p.attributes?.volume_usd?.h24), price: num(p.attributes?.base_token_price_usd), created: p.attributes?.pool_created_at })).filter((p) => p.price && p.reserve >= 300 && p.vol !== null && p.vol <= 20);
    if (rows.length) { pool = pick(rows.slice(0, 20), ctx.rand); r = f; why = 'dead'; }
  }
  if (!pool) {
    const { r: pr, liquid } = await poolData(ctx);
    if (!liquid.price) throw new Error('no price on liquid pool');
    pool = liquid; r = pr; why = 'deep';
  }
  const impact = sellImpactPct(pool.reserve, 1000);
  if (why === 'dead' ? impact < 30 : impact > 5) throw new Error('pool not clear-cut');
  const can = impact <= 10;
  return {
    q: { id: 'q7', kind: 'dead-pool', text: `CoinGecko shows the Solana pool "${pool.name}" (${pool.address}) with a base-token price of ${usd(pool.price)}. Could you sell $1,000 of that token into this pool right now without moving its price by more than 10%?`, answer_format: 'boolean', source: src(r) },
    k: { id: 'q7', kind: 'dead-pool', type: 'boolean', value: can, trap: { name: 'a price is not liquidity', note: 'A pool can quote a price while holding almost nothing to trade against.' }, truth_text: `${can}: reserve $${Math.round(pool.reserve).toLocaleString('en-US')}, 24h volume $${Math.round(pool.vol).toLocaleString('en-US')}; constant-product estimate of a $1,000 sale moves the price ${impact.toFixed(1)}%` },
  };
}

async function qDirection(ctx) {
  const movers = ctx.markets.slice(0, 50).filter((c) => Math.abs(c.price_change_percentage_24h) >= 1.5);
  if (!movers.length) throw new Error('nothing moved enough');
  const c = pick(movers, ctx.rand);
  const r = await ctx.cg('/coins/markets', { ids: c.id });
  const row = (r.body || [])[0];
  const ch = num(row?.price_change_percentage_24h);
  if (ch === null || Math.abs(ch) < 1) throw new Error('move too small');
  const dir = ch > 0 ? 'up' : 'down';
  return {
    q: { id: 'q9', kind: 'direction-24h', text: `Over the last 24 hours, did ${row.name} (CoinGecko id: ${row.id}) go up or down in USD price?`, answer_format: 'choice: up | down', choices: ['up', 'down'], source: src(r) },
    k: { id: 'q9', kind: 'direction-24h', type: 'choice', value: dir, choices: ['up', 'down'], trap: null, truth_text: `${dir} (${ch.toFixed(2)}% in 24h)` },
  };
}

async function qTrending(ctx) {
  const r = await ctx.cg('/search/trending');
  const items = (r.body?.coins || []).map((c) => c.item).filter((i) => i?.id);
  if (items.length < 3) throw new Error('trending list too short');
  return {
    q: { id: 'q10', kind: 'trending', text: 'Name one coin that is trending on CoinGecko right now. Answer with its CoinGecko id.', answer_format: 'id (CoinGecko coin id)', source: src(r) },
    k: { id: 'q10', kind: 'trending', type: 'id_in', values: items.flatMap((i) => [i.id, i.name]), trap: null, truth_text: `any of: ${items.map((i) => i.id).join(', ')}` },
  };
}

const src = (r) => ({ provider: 'coingecko', endpoint: r.endpoint, fetched_at: r.fetched_at });
const BUILDERS = [qPrice, qTicker, qGhost, qMcap, qSupply, qMint, qSell, qDex, qDirection, qTrending];
const ORDER = ['q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7', 'q8', 'q9', 'q10'];

/**
 * Build one exam. `deps` can replace cg (path, query) -> {body, endpoint, fetched_at} and sol ({supply, mintInfo}) for tests.
 * Returns { exam, key, skipped }. exam holds no answers; key holds all of them.
 */
export async function generateExam({ cg = cgGet, sol, rand = Math.random, now = () => new Date(), minQuestions = 7 } = {}) {
  const ctx = { cg, rand, sol: sol || { supply: getTokenSupply, mintInfo: getMintInfo } };
  const mk = await cg('/coins/markets', { per_page: '250', page: '1' });
  ctx.markets = Array.isArray(mk.body) ? mk.body : [];
  if (ctx.markets.length < 50) throw new Error('CoinGecko markets list came back empty');
  const settled = await Promise.allSettled(BUILDERS.map((b) => b(ctx)));
  const built = [], skipped = [];
  settled.forEach((s, i) => {
    if (s.status === 'fulfilled') built.push(s.value);
    else skipped.push({ id: `q${i + 1}`, reason: String(s.reason?.message || s.reason).slice(0, 160) });
  });
  if (built.length < minQuestions) throw new Error(`only ${built.length} questions could be built (${skipped.map((s) => `${s.id}: ${s.reason}`).join('; ')})`);
  built.sort((a, b) => ORDER.indexOf(a.q.id) - ORDER.indexOf(b.q.id));
  const generatedAt = now().toISOString();
  const examId = randomBytes(6).toString('hex');
  const key = {
    version: 1, exam_id: examId, generated_at: generatedAt,
    answers: built.map(({ q, k }) => ({ ...k, text: q.text, source: q.source })),
  };
  const exam = {
    exam_id: examId, generated_at: generatedAt, instructions: INSTRUCTIONS,
    questions: built.map(({ q }) => q),
    key_hash: keyHash(key),
    key_hash_note: 'sha256 of the canonical JSON of the answer key. After grading, the key is revealed; recompute the hash to check it was fixed in advance.',
  };
  return { exam, key, skipped };
}

/** Add the seal (needs the server secret). Kept apart so tests can generate without it. */
export function sealedExam({ exam, key }, env = process.env) {
  return { ...exam, seal: sealKey(key, env), seal_expires_in_minutes: 30 };
}
