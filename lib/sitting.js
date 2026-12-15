// Shared by /api/sit and /api/examine: the questions an exam-taker is shown, rebuilt from a seal.
import { openSeal } from './seal.js';

const DEFAULT_FORMAT = 'a number, true or false, one of the listed choices, a CoinGecko id, or the words AMBIGUOUS or NOT_FOUND';

/**
 * Open the seal and list the questions as a candidate sees them. `shown` (optional, from the page) can supply each
 * question's answer_format, but only for questions whose id and text match the sealed key exactly.
 * Returns { key, questions } or { error }.
 */
export function questionsFromSeal(seal, shown) {
  const opened = openSeal(seal);
  if (opened.error) return { error: opened.error };
  const byId = new Map(Array.isArray(shown) ? shown.filter((q) => q && typeof q.id === 'string').map((q) => [q.id, q]) : []);
  const questions = opened.key.answers.map((k) => {
    const s = byId.get(k.id);
    const fmt = s && s.text === k.text && typeof s.answer_format === 'string' ? s.answer_format.slice(0, 300) : DEFAULT_FORMAT;
    return { id: k.id, kind: k.kind, text: k.text, answer_format: fmt };
  });
  return { key: opened.key, questions };
}

export const sealProblem = (error) => (error === 'expired'
  ? { status: 410, body: { error: 'seal_expired', message: 'That exam is older than 30 minutes. Fetch a new one.' } }
  : { status: 400, body: { error: 'bad_seal', message: 'The seal is not valid.' } });
