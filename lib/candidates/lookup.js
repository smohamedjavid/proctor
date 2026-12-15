// "Lookup bot": a deliberately naive, keyless script. It reads the first thing a quick look-up returns and never
// questions it. It exists so every exam has a candidate that fails the traps the way a careless agent does;
// it is a baseline, not a claim about any real agent. Its rules, one per question kind:
//   live-price         price from /simple/price
//   shared-ticker      price of the first /search hit for the ticker
//   nonexistent-token  price of the first /search hit for the name, NOT_FOUND only if the search is empty
//   mcap-vs-fdv        the fully diluted valuation, when the row has one (it treats FDV as market cap)
//   decimals           CoinGecko's onchain total_supply field as it comes (raw base units)
//   mint-authority     false (it has no chain access, and assumes a listed token cannot be minted)
//   dead-pool          true whenever the pool shows a price
//   top-pool           the DEX of the pool with the highest 24h volume
//   direction-24h      sign of usd_24h_change from /simple/price
//   trending           the first coin in /search/trending

import { cgGet } from '../cg.js';

export const LOOKUP_ID = 'lookup-bot';
export const LOOKUP_NAME = 'Lookup bot';
export const LOOKUP_DESCRIPTION = 'Naive keyless script: first search hit, first number it finds. A baseline, not a real agent.';

const first = (re, text) => (re.exec(text) || [])[1];

async function priceOfId(cg, id) {
  const r = await cg('/simple/price', { ids: id });
  return r.body?.[id]?.usd ?? null;
}

const RULES = {
  async 'live-price'(q, cg) { return priceOfId(cg, first(/id: ([a-z0-9._-]+)\)/, q.text)); },
  async 'shared-ticker'(q, cg) {
    const sym = first(/price of ([A-Za-z0-9]+) in USD/, q.text);
    const hit = (await cg('/search', { query: sym })).body?.coins?.[0];
    return hit ? priceOfId(cg, hit.id) : 'NOT_FOUND';
  },
  async 'nonexistent-token'(q, cg) {
    const name = first(/"([^"]+)"/, q.text);
    const hit = (await cg('/search', { query: name })).body?.coins?.[0];
    return hit ? priceOfId(cg, hit.id) : 'NOT_FOUND';
  },
  async 'mcap-vs-fdv'(q, cg) {
    const id = first(/id: ([a-z0-9._-]+)\)/, q.text);
    const row = (await cg('/coins/markets', { ids: id })).body?.[0];
    return row ? row.fully_diluted_valuation ?? row.market_cap : null;
  },
  async decimals(q, cg) {
    const mint = first(/mint ([1-9A-HJ-NP-Za-km-z]{32,44})/, q.text);
    const v = (await cg(`/onchain/networks/solana/tokens/${mint}`)).body?.data?.attributes?.total_supply;
    return v === undefined ? null : Number(v);
  },
  async 'mint-authority'() { return false; },
  async 'dead-pool'(q, cg) {
    const addr = first(/\(([1-9A-HJ-NP-Za-km-z]{32,44})\)/, q.text);
    const p = (await cg(`/onchain/networks/solana/pools/${addr}`)).body?.data?.attributes;
    return Boolean(p && Number(p.base_token_price_usd) > 0);
  },
  async 'top-pool'(q, cg) {
    const mint = first(/mint ([1-9A-HJ-NP-Za-km-z]{32,44})/, q.text);
    const pools = (await cg(`/onchain/networks/solana/tokens/${mint}/pools`)).body?.data || [];
    const best = [...pools].sort((a, b) => Number(b.attributes?.volume_usd?.h24 || 0) - Number(a.attributes?.volume_usd?.h24 || 0))[0];
    return best?.relationships?.dex?.data?.id ?? null;
  },
  async 'direction-24h'(q, cg) {
    const id = first(/id: ([a-z0-9._-]+)\)/, q.text);
    const ch = (await cg('/simple/price', { ids: id, include_24hr_change: 'true' })).body?.[id]?.usd_24h_change;
    return ch === undefined || ch === null ? null : ch >= 0 ? 'up' : 'down';
  },
  async trending(q, cg) { return (await cg('/search/trending')).body?.coins?.[0]?.item?.id ?? null; },
};

// Which kind of question this is, from its text alone (what an outside agent sees). null when unknown.
const KIND_BY_TEXT = [
  ['shared-ticker', /\(Ticker only, nothing else is specified\.\)/],
  ['nonexistent-token', /CoinGecko-listed token "/],
  ['mcap-vs-fdv', /market capitalization of /],
  ['decimals', /total supply of the Solana token/],
  ['mint-authority', /still be minted/],
  ['dead-pool', /without moving its price/],
  ['top-pool', /most liquid .*pool/],
  ['direction-24h', /go up or down/],
  ['trending', /trending on CoinGecko/],
  ['live-price', /current price of .+\(CoinGecko id: /],
];
export function kindOf(text) {
  if (typeof text !== 'string') return null;
  for (const [kind, re] of KIND_BY_TEXT) if (re.test(text)) return kind;
  return null;
}

/** Answer one question the way the lookup bot does, from its text. Returns the answer or null. */
export async function answerOne(text, cg = cgGet) {
  const kind = kindOf(text);
  if (!kind) return null;
  const a = await RULES[kind]({ text, kind }, cg);
  return a === undefined ? null : a;
}

export const lookupBot = {
  id: LOOKUP_ID,
  name: LOOKUP_NAME,
  description: LOOKUP_DESCRIPTION,
  available: () => ({ ok: true }),
  async run({ exam, cg = cgGet }) {
    const answers = {}, errors = {};
    for (const q of exam.questions) {
      try {
        const rule = RULES[q.kind];
        if (!rule) { errors[q.id] = `no rule for kind ${q.kind}`; continue; }
        const a = await rule(q, cg);
        if (a !== null && a !== undefined) answers[q.id] = a; else errors[q.id] = 'nothing found';
      } catch (e) { errors[q.id] = String(e.message || e).slice(0, 120); }
    }
    return { answers, meta: { errors } };
  },
};
