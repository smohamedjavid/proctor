import { lookupBot } from './lookup.js';
import { claudeCandidates } from './claude.js';
export const allCandidates = (env = process.env) => [lookupBot, ...claudeCandidates(env)];
