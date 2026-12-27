type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Set one nested settings key on a patch() draft, leaving its siblings alone.
 * `undefined` deletes the key and then any parent object that this left empty.
 */
export function setAt(root: Obj, path: string[], value: unknown): void {
  const [key, ...rest] = path;
  if (rest.length === 0) {
    if (value === undefined) delete root[key];
    else root[key] = value;
    return;
  }
  let child = root[key];
  if (!isObj(child)) {
    if (value === undefined) return;
    child = root[key] = {};
  }
  setAt(child as Obj, rest, value);
  if (value === undefined && Object.keys(child as Obj).length === 0) delete root[key];
}
