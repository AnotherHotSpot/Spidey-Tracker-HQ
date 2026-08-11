// Path addressing and the mutation ops that every résumé write goes through.
//
// A path is dot-separated: `basics.name`, `metadata.page.format`,
// `sections.experience.items.#e17.description`, `metadata.layout.pages.0.main`.
//
// ARRAY ELEMENTS ARE ADDRESSED BY ID (`#e17`), NOT BY INDEX, and that is the
// whole point of this module. Résumés are edited from two mouths at once: you
// typing on the sheet, and ICE running unconfirmed voice commands
// (`[agent.auto] all = true`, no confirmation card). If a voice command reorders
// Experience while your cursor sits in the third job's description, an
// index-addressed write lands in whatever item is third NOW — silently editing
// the wrong job. An id-addressed write either finds its item or fails loudly.
//
// Numeric segments still work, but only for arrays whose elements have no id of
// their own (`metadata.layout.pages.0.main`), where position IS the identity.
//
// Pure module — no imports, no db, no zod. The client applies ops optimistically
// with the same code the server persists with, so the two can't drift.

const ID_SEG = /^#(.+)$/;
const INDEX_SEG = /^\d+$/;

export function parsePath(path) {
  if (typeof path !== 'string' || !path.trim()) throw new Error('empty path');
  return path.split('.').map((raw) => {
    const seg = raw.trim();
    if (!seg) throw new Error(`malformed path "${path}"`);
    const id = ID_SEG.exec(seg);
    if (id) return { kind: 'id', value: id[1] };
    if (INDEX_SEG.test(seg)) return { kind: 'index', value: Number(seg) };
    return { kind: 'key', value: seg };
  });
}

/** Resolve one segment against a container, returning the concrete key/index. */
function step(node, seg, path) {
  if (node === null || node === undefined) throw new Error(`path "${path}" runs through a missing value`);
  if (seg.kind === 'id') {
    if (!Array.isArray(node)) throw new Error(`path "${path}": #${seg.value} used on a non-array`);
    const i = node.findIndex((el) => el && el.id === seg.value);
    if (i === -1) throw new Error(`path "${path}": no item with id ${seg.value}`);
    return i;
  }
  if (seg.kind === 'index') {
    if (!Array.isArray(node)) throw new Error(`path "${path}": [${seg.value}] used on a non-array`);
    return seg.value;
  }
  if (Array.isArray(node)) throw new Error(`path "${path}": "${seg.value}" used on an array`);
  return seg.value;
}

/** Read the value at `path`, or `undefined` if any hop is missing. */
export function getPath(doc, path) {
  const segs = parsePath(path);
  let node = doc;
  for (const seg of segs) {
    if (node === null || node === undefined) return undefined;
    let k;
    try { k = step(node, seg, path); } catch { return undefined; }
    node = node[k];
  }
  return node;
}

/** Resolve a path to `{ parent, key }` so the caller can write or splice. */
function locate(doc, path) {
  const segs = parsePath(path);
  const leaf = segs.pop();
  let node = doc;
  for (const seg of segs) node = node[step(node, seg, path)];
  return { parent: node, key: step(node, leaf, path) };
}

// ---- ops --------------------------------------------------------------------
//
// Five verbs, deliberately. Full JSON-Patch would give us `test`/`copy` and a
// second path syntax to get wrong; these five cover every gesture the sheet, the
// builder UI and the agent actually make.

const OPS = {
  /** set: overwrite a scalar, object or whole array. */
  set(doc, op) {
    const { parent, key } = locate(doc, op.path);
    parent[key] = op.value;
  },

  /** insert: add an element to the array at `path`, default at the end. */
  insert(doc, op) {
    const arr = getPath(doc, op.path);
    if (!Array.isArray(arr)) throw new Error(`insert: "${op.path}" is not an array`);
    const at = Number.isInteger(op.index) ? Math.max(0, Math.min(op.index, arr.length)) : arr.length;
    arr.splice(at, 0, op.value);
  },

  /** remove: delete an array element (by #id or index) or an object key. */
  remove(doc, op) {
    const { parent, key } = locate(doc, op.path);
    if (Array.isArray(parent)) parent.splice(key, 1);
    else delete parent[key];
  },

  /** move: relocate an array element to a new index within the same array. */
  move(doc, op) {
    const { parent, key } = locate(doc, op.path);
    if (!Array.isArray(parent)) throw new Error(`move: "${op.path}" is not in an array`);
    const to = Math.max(0, Math.min(Number(op.index), parent.length - 1));
    const [el] = parent.splice(key, 1);
    parent.splice(to, 0, el);
  },

  /** swap: exchange two elements. Used by the ↑/↓ reorder controls, where it
   *  reads more honestly than two moves and can't half-apply. */
  swap(doc, op) {
    const a = locate(doc, op.path);
    const b = locate(doc, op.with);
    if (!Array.isArray(a.parent) || a.parent !== b.parent) {
      throw new Error('swap: both paths must address elements of the same array');
    }
    [a.parent[a.key], b.parent[b.key]] = [b.parent[b.key], a.parent[a.key]];
  },
};

export const OP_VERBS = Object.keys(OPS);

/**
 * Apply ops in order to a CLONE of `doc` and return it. Throws on the first bad
 * op without having touched the original, so a caller can persist only on
 * success — there is no half-applied state to unwind.
 */
export function applyOps(doc, ops) {
  if (!Array.isArray(ops) || !ops.length) throw new Error('no ops given');
  if (ops.length > 200) throw new Error('too many ops in one request');
  const next = structuredClone(doc);
  for (const op of ops) {
    const fn = OPS[op?.op];
    if (!fn) throw new Error(`unknown op "${op?.op}" (expected one of: ${OP_VERBS.join(', ')})`);
    fn(next, op);
  }
  return next;
}

// ---- path builders ----------------------------------------------------------
// Used by the render kit so templates never hand-concatenate a path string.

export const sectionPath = (id, doc) =>
  (id === 'summary' ? 'summary'
    : doc?.sections?.[id] ? `sections.${id}`
      : `customSections.#${id}`);

export const itemsPath = (id, doc) => `${sectionPath(id, doc)}.items`;

export const itemPath = (id, itemId, doc) => `${itemsPath(id, doc)}.#${itemId}`;
