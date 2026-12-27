type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Replay the edits between `base` and `mine` onto `theirs`. Returns null when
 *  both sides changed the same value, so the caller can ask instead of guessing. */
export function merge3(base: Obj, mine: Obj, theirs: Obj): Obj | null {
  const out: Obj = { ...theirs };
  for (const k of new Set([...Object.keys(base), ...Object.keys(mine)])) {
    const b = base[k], m = mine[k], th = theirs[k];
    if (same(b, m) || same(m, th)) continue;
    if (same(b, th)) {
      if (k in mine) out[k] = m; else delete out[k];
      continue;
    }
    if (!isObj(m) || !isObj(th) || !(b === undefined || isObj(b))) return null;
    const sub = merge3(b ?? {}, m, th);
    if (!sub) return null;
    out[k] = sub;
  }
  return out;
}
