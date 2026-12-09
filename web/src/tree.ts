// Settings as JSON trees, combined the way the server combines its layers
// (src/settings.rs): objects merge key by key; anything else, lists
// included, replaces what's below.

export type Tree = Record<string, unknown>;

export const isTree = (v: unknown): v is Tree => typeof v === 'object' && v !== null && !Array.isArray(v);

/** `over` on top of `base` (a new tree; values are shared, not copied). */
export function merge<T>(base: T, over: unknown): T {
  if (!isTree(base) || !isTree(over)) return (over === undefined ? base : over) as T;
  const out: Tree = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = k in out ? merge(out[k], v) : v;
  return out as T;
}

export function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => equal(x, b[i]));
  if (isTree(a) && isTree(b)) {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => k in b && equal(a[k], b[k]));
  }
  return false;
}

/** What in `v` differs from `base` (undefined: nothing). */
export function diff(v: unknown, base: unknown): unknown {
  if (isTree(v) && isTree(base)) {
    const out: Tree = {};
    for (const [k, cv] of Object.entries(v)) {
      const d = k in base ? diff(cv, base[k]) : cv;
      if (d !== undefined) out[k] = d;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return equal(v, base) ? undefined : v;
}

/** `{a: {b: value}}` from `a.b`. */
export function atPath(path: string, value: unknown): Tree {
  return path.split('.').reduceRight<unknown>((v, k) => ({ [k]: v }), value) as Tree;
}

/** The value at a dotted path. */
export function getPath(t: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((v, k) => (isTree(v) ? v[k] : undefined), t);
}
