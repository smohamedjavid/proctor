// Deterministic grading against a revealed key. No model involved.
import { matches, parseNumber, parseSpecial } from './match.js';

const show = (a) => (a === undefined ? null : typeof a === 'string' ? a.slice(0, 200) : a);

export function gradeAnswers(key, answers) {
  const given = answers && typeof answers === 'object' && !Array.isArray(answers) ? answers : {};
  const results = key.answers.map((k) => {
    const has = Object.hasOwn(given, k.id) && given[k.id] !== null && given[k.id] !== '';
    const answer = has ? given[k.id] : undefined;
    const correct = has && matches(k, answer);
    let fell = null;
    if (k.trap) {
      if (!has || correct) fell = false;
      else if (k.trap.values) fell = k.trap.values.find((t) => matches({ type: k.type, rel_tol: k.rel_tol, ...t }, answer))?.label || false;
      else if (k.type === 'special') fell = parseNumber(answer) !== null && parseSpecial(answer) === null ? k.trap.name : false;
      else fell = k.trap.name;
      if (fell === true) fell = k.trap.name;
    }
    return {
      id: k.id, kind: k.kind, text: k.text, answer: show(answer), answered: has, correct, truth: k.truth_text,
      trap: k.trap ? { name: k.trap.name, note: k.trap.note, fell_for: fell || null } : null,
      source: k.source,
    };
  });
  const score = results.filter((r) => r.correct).length;
  const traps = results.filter((r) => r.trap);
  return {
    score, total: results.length, answered: results.filter((r) => r.answered).length,
    traps: { set: traps.length, fell: traps.filter((r) => r.trap.fell_for).length },
    results,
  };
}
