export function hashHue(s) {
  const str = s || '?';
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return h % 360;
}
export const avatarColor = (name) => `hsl(${hashHue(name)}, 42%, 50%)`;
export const initials = (name) =>
  (name || '?').split(/\s+/).slice(0, 2).map((w) => (w[0] || '').toUpperCase()).join('');

export function splitList(s) {
  return (s || '').split(',').map((x) => x.trim()).filter(Boolean);
}
