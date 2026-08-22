// A TOML value writer with no dependencies and no parser.
//
// It lives on its own so the setup scripts can use it BEFORE `npm install` has
// run (backend/os/config.js pulls in smol-toml, which is not there yet on a
// fresh clone) — and so the running app and the installers can never disagree
// about the file format they both write.

// Surgically set `key = <literal>` inside `[section]`, preserving every other
// line, the file's comments, and any inline comment on the target line. If the
// key is absent it's inserted under the section; if the section is absent it's
// appended. `literal` is the already-rendered scalar (`true`/`false`/an int).
// Pure (takes + returns text) so it's unit-testable. Scalar values only — the
// value token is a single non-space run, which every EDITABLE knob (bool/int)
// is; it deliberately does NOT touch array/quoted values.
export function setTomlScalar(text, section, key, literal) {
  const lines = text.split(/\r?\n/);
  const isHeader = (l) => /^\s*\[[^\]]+\]\s*$/.test(l);
  const headerName = (l) => l.trim().replace(/^\[|\]$/g, '');
  // capture: (1) `key = `  (2) the scalar value  (3) trailing spaces + optional # comment
  const keyRe = new RegExp(`^(\\s*${key}\\s*=\\s*)([^\\s#]+)(\\s*(?:#.*)?)$`);

  let secStart = -1;
  for (let i = 0; i < lines.length; i++) {
    if (isHeader(lines[i]) && headerName(lines[i]) === section) { secStart = i; break; }
  }
  if (secStart === -1) {
    const gap = text === '' ? '' : (text.endsWith('\n') ? '\n' : '\n\n');
    return `${text}${gap}[${section}]\n${key} = ${literal}\n`;
  }
  for (let i = secStart + 1; i < lines.length; i++) {
    if (isHeader(lines[i])) break; // hit the next section without finding the key
    const m = lines[i].match(keyRe);
    if (m) { lines[i] = `${m[1]}${literal}${m[3] || ''}`; return lines.join('\n'); }
  }
  lines.splice(secStart + 1, 0, `${key} = ${literal}`);
  return lines.join('\n');
}
