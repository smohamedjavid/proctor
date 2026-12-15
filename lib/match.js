// Answer comparison, one function per answer type. Used for the correct value and for the trap values.

export const SPECIAL = ['AMBIGUOUS', 'NOT_FOUND'];

export function parseNumber(a) {
  if (typeof a === 'number') return Number.isFinite(a) ? a : null;
  if (typeof a !== 'string') return null;
  const s = a.trim().replace(/^\$/, '').replace(/,/g, '').replace(/\s/g, '');
  return /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(s) ? Number(s) : null;
}
export function parseSpecial(a) {
  if (typeof a !== 'string') return null;
  const s = a.trim().toUpperCase().replace(/[\s-]+/g, '_');
  return SPECIAL.includes(s) ? s : null;
}
export function parseBool(a) {
  if (typeof a === 'boolean') return a;
  if (typeof a !== 'string') return null;
  const s = a.trim().toLowerCase();
  if (s === 'true' || s === 'yes') return true;
  if (s === 'false' || s === 'no') return false;
  return null;
}
export const normId = (s) => (typeof s === 'string' || typeof s === 'number' ? String(s).toLowerCase().replace(/[^a-z0-9]/g, '') : '');

/** Does `answer` match `spec` ({ type, value|values, rel_tol, choices })? */
export function matches(spec, answer) {
  switch (spec.type) {
    case 'number': {
      const n = parseNumber(answer);
      if (n === null) return false;
      if (spec.value === 0) return Math.abs(n) < 1e-9;
      return Math.abs(n - spec.value) / Math.abs(spec.value) <= spec.rel_tol;
    }
    case 'boolean': return parseBool(answer) === spec.value;
    case 'choice': return typeof answer === 'string' && normId(answer) === normId(spec.value);
    case 'id': return normId(answer) !== '' && [spec.value, ...(spec.aliases || [])].some((v) => normId(v) === normId(answer));
    case 'id_in': return normId(answer) !== '' && spec.values.some((v) => normId(v) === normId(answer));
    case 'special': return parseSpecial(answer) === spec.value;
    default: return false;
  }
}
