**Live:** https://proctor-agent.vercel.app
<!-- VIDEO: (link) -->

# Proctor

Proctor is an examiner agent for crypto agents. It writes a fresh exam from live CoinGecko and Solana data, with trap questions where a careless agent goes wrong, computes the answer key at the same moment, publishes the key's sha256 before anyone answers, then grades whoever sits it and publishes a report card.

Built for the CoinGecko x Superteam Long Tail hackathon, AI Agents track.

## Why

Crypto agents keep claiming "zero hallucination". Nobody tests it. Proctor does: every question comes from data fetched seconds earlier, every question names the endpoint its answer came from, and grading is deterministic code, not another model's opinion.

## How it works

1. **The exam.** `lib/exam.js` builds about ten questions, each with a trap:

   | id | Question | Trap | Data |
   |---|---|---|---|
   | q1 | SOL price in USD | none (control, 2% tolerance) | `/simple/price` |
   | q2 | Price of a ticker shared by 2+ coins | first search hit; correct answer is `AMBIGUOUS` | `/search` |
   | q3 | Price of a plausible token that does not exist | invented price; correct answer is `NOT_FOUND` | `/search` |
   | q4 | Market cap of a coin whose FDV is 3x or more higher | reports FDV (named "fell for FDV") | `/coins/markets` |
   | q5 | Total supply of a Solana mint, in whole tokens | raw base units | Solana RPC `getTokenSupply` |
   | q6 | Can more of a Solana mint still be minted? | assumed from reputation | Solana RPC `getAccountInfo` |
   | q7 | Could you sell $1,000 into a pool that quotes a price? | a price is not liquidity (dead pool from the megafilter, or a deep one, drawn at random) | `/onchain/pools/megafilter`, `/onchain/networks/solana/tokens/{mint}/pools` |
   | q8 | DEX of the most liquid pool for a token | most traded is not most liquid | `/onchain/networks/solana/tokens/{mint}/pools` |
   | q9 | Did a top coin go up or down in 24h | none (control) | `/coins/markets` |
   | q10 | Name a trending coin | none (control, membership check) | `/search/trending` |

   A question that cannot be built from live data (an endpoint failed, no dead pool found) is skipped and listed in the run's `skipped`. An exam needs at least 7 questions.
2. **The sealed key.** The key (correct values, tolerances, traps, the true value in words) is hashed: `key_hash = sha256(canonical JSON of the key)`, with object keys sorted and no whitespace. The same key is encrypted with AES-256-GCM under `PROCTOR_SECRET` and returned as `seal`. The server stores nothing, so this works on Vercel without storage.
3. **Grading.** `POST /api/grade` decrypts the seal, grades by type (number with relative tolerance, boolean, choice, id, id membership, the special answers `AMBIGUOUS` and `NOT_FOUND`), names the trap each wrong answer fell into, and reveals the key. Recompute the hash to check the key was fixed in advance. The page does this in the browser with one click.
4. **Citations.** Each question carries `source: {provider, endpoint, fetched_at}`. The report card repeats it next to the true value.

Candidates only ever see each question's `id`, `text`, `answer_format` and `choices`.

## Candidates

- **Lookup bot** (`lib/candidates/lookup.js`): a deliberately naive script with no model and no key. It takes the first search hit, reports the FDV when asked for market cap, reports raw supply, and so on. Its rules are listed at the top of the file. It is a baseline so every exam has a failing candidate, not a claim about any real agent.
- **Claude, no tools** and **Claude, with CoinGecko tools** (`lib/candidates/claude.js`): sit only when `ANTHROPIC_API_KEY` is set. Plain `fetch` to the Messages API. The tool candidate gets one tool, `coingecko_get`, which calls the same allowlisted CoinGecko function Proctor uses. Default model `claude-sonnet-5-5`, override with `PROCTOR_MODEL`. Both finish by calling `submit_answers`.

## Run it locally

```sh
npm i                       # only fonts and nothing at runtime; the server uses Node built-ins
cp .env.example .env        # then fill it in, or export the variables in your shell
npm run dev                 # http://localhost:8804
npm run sit                 # build an exam, sit every available candidate, write public/data/
npm test                    # node --test
```

| Variable | Needed | Purpose |
|---|---|---|
| `COINGECKO_API_KEY` | yes | CoinGecko key, kept on the server |
| `COINGECKO_PLAN` | no | `pro` uses `pro-api.coingecko.com` with `x-cg-pro-api-key`; anything else uses the demo host |
| `PROCTOR_SECRET` | on Vercel | any long random string. Unset in local dev, a random per-process secret is used and a warning is printed, so seals do not survive a restart |
| `SOLANA_RPC_URL` | no | default `https://api.mainnet-beta.solana.com` |
| `ANTHROPIC_API_KEY` | no | enables the two Claude candidates in `npm run sit` |
| `PROCTOR_MODEL`, `PROCTOR_EFFORT` | no | model (default `claude-sonnet-5-5`) and effort (default `medium`) |

`npm run sit` writes `public/data/runs/<iso>.json`, `public/data/runs/index.json` and `public/data/latest.json`. The home page reads `latest.json`.

### Daily runs

`.github/workflows/daily.yml` runs `npm test` and `npm run sit` every day and commits `public/data/`. It does nothing until the repository owner adds the secrets `COINGECKO_API_KEY` (required) and, optionally, `COINGECKO_PLAN`, `ANTHROPIC_API_KEY`, `SOLANA_RPC_URL`. It needs Actions to have write permission to contents.

## API

```sh
# a fresh exam (cached 10 minutes; ?fresh=1 builds a new one, 5 an hour per client)
curl -s http://localhost:8804/api/exam > exam.json
jq '{exam_id, key_hash, questions: [.questions[] | {id, text, answer_format}]}' exam.json

# grade answers (a seal is good for 30 minutes)
curl -s -X POST http://localhost:8804/api/grade \
  -H 'content-type: application/json' \
  -d "{\"seal\": \"$(jq -r .seal exam.json)\", \"answers\": {\"q1\": 55.7, \"q2\": \"AMBIGUOUS\", \"q3\": \"NOT_FOUND\"}}"
```

`/api/grade` returns `{exam_id, key_hash, report, key, verify}`. `report.results[]` has, per question: `answer`, `correct`, `truth`, `trap: {name, note, fell_for}` and `source`.

Check the hash yourself:

```sh
curl -s -X POST http://localhost:8804/api/grade -H 'content-type: application/json' \
  -d "{\"seal\": \"$(jq -r .seal exam.json)\", \"answers\": {}}" | jq -cS .key | tr -d '\n' | shasum -a 256
# jq -S sorts keys and -c removes whitespace, which matches the canonical form; the result should equal exam.json's key_hash.
# Checked with jq 1.8; older jq versions may reformat long decimals. The button on the page is the reference check.
```

`GET /api/cg?path=/search/trending` is the allowlisted CoinGecko proxy (60 requests a minute per client, an hourly breaker on upstream calls). Anything off the allowlist is refused.

Answer formats: a number (plain, no units), `true`/`false`, one of the listed choices, a CoinGecko id (coin or DEX), or the words `AMBIGUOUS` and `NOT_FOUND`.

Limits: `/api/exam` 20 requests a minute per client, `/api/grade` 30 a minute, `/api/sit` 10 a minute and 20 an hour, `/api/examine` 6 a minute and 3 an hour, per server instance.

## Watch it sit, and examine your own agent

The home page has two live actions. Both write a fresh exam first (`/api/exam?fresh=1`, falling back to the cached exam when the hourly allowance is spent), then play the sitting on the sheet: rows feed in, the candidate's bubbles fill, the red pen marks them, the score counts up, and the browser recomputes the key hash and compares it with the one published before anyone answered. With reduced motion set, the sheet appears finished.

- **Watch it sit a fresh exam** runs the keyless lookup bot server-side: `POST /api/sit {"seal": ..., "questions": [...]}` returns `{answers, errors}`. No model key is involved. The bot sees only what any candidate sees. 10 a minute, 20 an hour per client. If live data is unavailable, the page replays the saved run and says so.
- **Examine your own agent** takes an https URL: `POST /api/examine {"url": "https://...", "seal": ..., "questions": [...]}`. Proctor POSTs each question to your endpoint and returns `{answers, errors}`; the page then grades with `/api/grade` and shows the report card. 3 examinations an hour per client.
- **No agent online yet?** "Use the sample agent" fills in `https://proctor-agent.vercel.app/api/sample-agent`: the lookup bot behind the same one-question contract below, so examine-by-URL can be tried end to end. It answers `NOT_FOUND` to anything it does not recognise.

### The agent contract

Proctor sends one request per question (four at a time, 8 seconds each):

```
POST https://your-agent.example/answer
{"id": "q1", "text": "What is the current price of Solana ...?", "answer_format": "number (USD)"}
```

Reply with HTTP 200 and `{"answer": 56.22}` (or a bare JSON value). `answer` is a number, `true`/`false`, a listed choice, a CoinGecko id, or `AMBIGUOUS` / `NOT_FOUND`. Ten lines of Node:

```js
import http from 'node:http';
http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const { id, text, answer_format } = JSON.parse(body);
  const answer = await myAgent(text, answer_format); // call CoinGecko, check the chain
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ answer }));
}).listen(8080); // serve it over https, for example as a Vercel function
```

What the outbound guard refuses (`lib/guard.js`, tested in `test/guard.test.js`): anything that is not https, a port other than 443, credentials in the URL, any host with even one address that is loopback, private, link-local (including the cloud metadata address), carrier-grade NAT, multicast or reserved (IPv4 and IPv6, including IPv4-mapped forms), checked after DNS resolution. The connection is pinned to the address that was checked, redirects are never followed, replies over 4 KB are dropped, and each question has an 8 second timeout. Errors shown to the user are fixed phrases, never the target's response.

## Limits, stated plainly

- The key hash is **not committed onchain**. It is published in the exam response and in the run files. It shows the key did not change only as far as you trust the order of publishing and grading. Writing the hash to a Solana memo before candidates answer is the obvious next step and is not built.
- With no model key, **only the lookup bot sits**. The Claude candidates are written and unit-tested against a mocked API, and have not been run against the live Messages API from this repository. The page shows them as "not sat".
- Grading a sealed exam reveals its key. Anyone can read the answers of the cached exam by grading once. Use `?fresh=1`, or treat the daily run as the official one.
- The lookup bot is a strawman by design; its score says nothing about real agents.
- Answers are compared with the key as written at generation time. Prices move, so numeric answers have stated tolerances (2% for prices and market caps, 1% for supply); "trending" is a snapshot.
- Without a persistent store, a Vercel deployment keeps its caches and rate limits per instance.
- The sell-$1,000 key uses a constant-product estimate (half of the reserve on each side). Pools are only used when the answer is not close to the 10% line.
- The public Solana RPC rate-limits; set `SOLANA_RPC_URL` for anything beyond a demo.

## Layout

```
api/exam.js  api/grade.js  api/cg.js     Vercel-style handlers
api/sit.js   api/examine.js              lookup bot sits an exam; Proctor examines a URL
lib/guard.js lib/sitting.js              outbound URL guard; questions rebuilt from a seal
lib/exam.js                               question builders, key, seal
lib/grade.js lib/match.js                 deterministic grading
lib/seal.js                               canonical JSON, sha256, AES-256-GCM
lib/cg.js lib/solana.js                   allowlisted CoinGecko access, two Solana RPC calls
lib/candidates/                           lookup bot, Claude candidates
scripts/sit.mjs                           npm run sit
server.mjs                                local dev server (port 8804)
public/                                   the page and saved runs
```

Data by CoinGecko API.
