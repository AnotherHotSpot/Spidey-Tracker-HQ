// Undefined identifiers in JSX and event handlers.
//
// WHY THIS EXISTS: `next build` does NOT catch them. Two shipped in committed
// code during the shadcn conversion and both compiled clean:
//
//   Habits.jsx   used <Check/> with only { X } imported from lucide-react —
//                a ReferenceError the moment a habit was marked done.
//   OsEvents.jsx called setParams({}) months after react-router's
//                [params, setParams] pair was replaced — threw on "reset".
//
// Neither is a type error and neither is a missing module, so the bundler is
// happy; they are plain ReferenceErrors that only fire when a user hits that
// exact branch. This is a cheap tripwire for that whole class.
//
// Deliberately crude: it looks for capitalised JSX tags and bare identifiers in
// on*={...} handlers, then checks each is imported, declared, or a known global.
// False negatives are fine — it is here to catch the obvious, not to typecheck.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === '.next' ? [] : walk(p);
    return /\.jsx$/.test(e.name) ? [p] : [];
  });
}

const GLOBALS = new Set([
  'Fragment', 'React', 'Math', 'JSON', 'Object', 'Array', 'String', 'Number',
  'Boolean', 'Date', 'Promise', 'Map', 'Set', 'Error', 'URL', 'URLSearchParams',
  'WebSocket', 'Image', 'Audio', 'FileReader', 'Blob', 'Buffer', 'Intl',
  'AudioContext', 'AudioWorkletNode', 'ResizeObserver', 'IntersectionObserver',
  'MutationObserver', 'AbortController', 'FormData', 'Infinity', 'NaN',
  // browser globals the app really does call from handlers
  'confirm', 'alert', 'prompt', 'fetch', 'setTimeout', 'setInterval',
  'clearTimeout', 'clearInterval', 'requestAnimationFrame', 'open',
  // not identifiers — keywords the crude handler regex would otherwise "find"
  'async', 'await', 'return', 'if', 'typeof', 'new', 'void', 'delete',
]);

/** Names a file brings into scope: imports, declarations, params-ish. */
function declared(src) {
  const names = new Set();
  for (const m of src.matchAll(/import\s+([\w*\s{},]+?)\s+from\s+['"]/g)) {
    for (const raw of m[1].replace(/[{}]/g, ' ').split(',')) {
      const n = raw.trim().split(/\s+as\s+/).pop().trim();
      if (n && n !== '*') names.add(n);
    }
  }
  for (const m of src.matchAll(/\b(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  // destructured consts: const { a, b } = ...
  for (const m of src.matchAll(/\b(?:const|let|var)\s*\{([^}]+)\}\s*=/g)) {
    for (const raw of m[1].split(',')) {
      const n = raw.split(':').pop().trim().split(/\s*=/)[0].trim();
      if (n) names.add(n);
    }
  }
  // ARRAY destructuring: const [open, setOpen] = useState(). Missing this made
  // the first run flag every useState setter in the app as undefined — a guard
  // that cries wolf gets muted, so it has to understand the app's commonest line.
  for (const m of src.matchAll(/\b(?:const|let|var)\s*\[([^\]]+)\]\s*=/g)) {
    for (const raw of m[1].split(',')) {
      const n = raw.trim().split(/\s*=/)[0].trim();
      if (n && n !== '...') names.add(n.replace(/^\.\.\./, ''));
    }
  }
  // function params + arrow params, crudely
  for (const m of src.matchAll(/\(([^)]*)\)\s*=>/g)) {
    for (const raw of m[1].replace(/[{}]/g, ' ').split(',')) {
      const n = raw.trim().split(/[:=\s]/)[0].trim();
      if (n) names.add(n);
    }
  }
  for (const m of src.matchAll(/function\s+\w*\s*\(([^)]*)\)/g)) {
    for (const raw of m[1].replace(/[{}]/g, ' ').split(',')) {
      const n = raw.trim().split(/[:=\s]/)[0].trim();
      if (n) names.add(n);
    }
  }
  return names;
}

const files = [...walk(path.join(root, 'components')), ...walk(path.join(root, 'app'))];

test('the JSX tree is being scanned', () => {
  assert.ok(files.length > 40, `expected to find the component tree, saw ${files.length} files`);
});

test('every capitalised JSX tag is imported or declared', () => {
  const bad = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    const have = declared(src);
    const seen = new Set();
    for (const m of src.matchAll(/<([A-Z][\w.]*)/g)) {
      const tag = m[1].split('.')[0];
      if (seen.has(tag) || have.has(tag) || GLOBALS.has(tag)) continue;
      seen.add(tag);
      bad.push(`${path.relative(root, f).replaceAll('\\', '/')}: <${tag}>`);
    }
  }
  assert.deepEqual(bad, [], 'JSX tags used but never imported/declared — ReferenceError at render');
});

test('identifiers called in on*= handlers are imported or declared', () => {
  const bad = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    const have = declared(src);
    const seen = new Set();
    // on*={() => foo(...)} and on*={foo}
    for (const m of src.matchAll(/\bon[A-Z]\w*=\{(?:\([^)]*\)\s*=>\s*)?([a-z_$][\w$]*)\s*\(/g)) {
      const name = m[1];
      if (seen.has(name) || have.has(name) || GLOBALS.has(name)) continue;
      seen.add(name);
      bad.push(`${path.relative(root, f).replaceAll('\\', '/')}: ${name}()`);
    }
  }
  assert.deepEqual(bad, [], 'handlers call functions that do not exist in scope');
});
