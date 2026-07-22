// Apple MusicKit developer token.
//
// Extracted from backend/routes/music.js so both stacks sign with one cache
// while the migration is in flight. MusicKit needs an app-level "developer
// token": an ES256 JWT signed with a MusicKit private key (.p8) from an Apple
// Developer account. We sign it here with Node's built-in crypto (no
// dependency) so the browser never sees the key.
//
// Provide in .env (all three required):
//   APPLE_MUSIC_TEAM_ID        your 10-char Apple Developer Team ID
//   APPLE_MUSIC_KEY_ID         the 10-char Key ID of your MusicKit key
//   APPLE_MUSIC_PRIVATE_KEY_PATH   path to the AuthKey_XXXXXXXXXX.p8 file
//   (or) APPLE_MUSIC_PRIVATE_KEY   the .p8 contents inline (\n-escaped)
import crypto from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { singleton } from '../runtime.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const b64url = (b) => Buffer.from(b).toString('base64url');

function loadPrivateKey() {
  const p = process.env.APPLE_MUSIC_PRIVATE_KEY_PATH;
  if (p) {
    const abs = path.isAbsolute(p) ? p : path.resolve(root, p);
    if (existsSync(abs)) return readFileSync(abs, 'utf8');
  }
  const inline = process.env.APPLE_MUSIC_PRIVATE_KEY;
  if (inline) return inline.replace(/\\n/g, '\n');
  return null;
}

function creds() {
  return {
    teamId: process.env.APPLE_MUSIC_TEAM_ID,
    keyId: process.env.APPLE_MUSIC_KEY_ID,
    privateKey: loadPrivateKey(),
  };
}

export function isConfigured() {
  const c = creds();
  return !!(c.teamId && c.keyId && c.privateKey);
}

// Cache the signed token in memory; regenerate well before Apple's 6-month cap.
// Process-wide so a dev-time HMR reload doesn't pointlessly re-sign.
const cache = singleton('music.token', () => ({ token: null, exp: 0 }));

function signDeveloperToken() {
  const { teamId, keyId, privateKey } = creds();
  const now = Math.floor(Date.now() / 1000);
  const exp = now + 60 * 60 * 24 * 150; // 150 days
  const header = { alg: 'ES256', kid: keyId, typ: 'JWT' };
  const payload = { iss: teamId, iat: now, exp };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const sig = crypto.sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' });
  cache.token = `${input}.${b64url(sig)}`;
  cache.exp = exp - 60 * 60 * 24; // refresh a day early
  return cache.token;
}

/** The signed developer token, from cache when still fresh. Throws on bad key. */
export function developerToken() {
  const now = Math.floor(Date.now() / 1000);
  return cache.token && cache.exp > now ? cache.token : signDeveloperToken();
}
