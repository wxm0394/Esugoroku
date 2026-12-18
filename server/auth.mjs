import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(crypto.scrypt);

export const SESSION_COOKIE_NAME = 'esugoroku_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const VALID_SAVE_SLOTS = ['autosave', 'slot1', 'slot2', 'slot3'];
export const MAX_SAVE_STATE_BYTES = 128 * 1024; // 128 KB per save slot
export const MIN_PASSWORD_LENGTH = 8;

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const USERNAME_RE = /^[a-zA-Z0-9_-]{3,24}$/;
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const RECOVERY_CODE_CLEAN_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{16}$/;
const ID_TOKEN_RE = /^[a-zA-Z0-9_-]{1,64}$/;

// Constant-time dummy hash used when a username is not found during login/reset
// so response timing does not leak account existence.
export const DUMMY_PASSWORD_HASH = `scrypt$N=16384,r=8,p=1$${'0'.repeat(32)}$${'a'.repeat(128)}`;

export function validateUsername(raw) {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Username is required.' };
  }
  const username = raw.trim();
  if (!USERNAME_RE.test(username)) {
    return {
      ok: false,
      error:
        'Username must be 3–24 characters using letters, numbers, underscores, or hyphens.',
    };
  }
  return { ok: true, username, usernameLower: username.toLowerCase() };
}

export function validatePassword(raw) {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Password is required.' };
  }
  if (raw.length < MIN_PASSWORD_LENGTH || raw.length > 128) {
    return {
      ok: false,
      error: `Password must be between ${MIN_PASSWORD_LENGTH} and 128 characters.`,
    };
  }
  return { ok: true, password: raw };
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scryptAsync(password, salt, 64, SCRYPT_PARAMS);
  const paramStr = `N=${SCRYPT_PARAMS.N},r=${SCRYPT_PARAMS.r},p=${SCRYPT_PARAMS.p}`;
  return `scrypt$${paramStr}$${salt}$${derived.toString('hex')}`;
}

function parseScryptParams(paramStr) {
  const out = {};
  for (const part of paramStr.split(',')) {
    const [k, v] = part.split('=');
    const num = Number(v);
    if (!Number.isInteger(num) || num <= 0) return null;
    if (k === 'N' || k === 'r' || k === 'p') out[k] = num;
  }
  if (!out.N || !out.r || !out.p) return null;
  if (out.N > 131072 || out.r > 16 || out.p > 8) return null;
  return { ...out, maxmem: 128 * 1024 * 1024 };
}

export async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') {
    return false;
  }
  const parts = storedHash.split('$');
  let salt = '';
  let expectedHex = '';
  let opts = SCRYPT_PARAMS;

  if (parts.length === 4 && parts[0] === 'scrypt') {
    const parsed = parseScryptParams(parts[1]);
    if (!parsed) return false;
    opts = parsed;
    salt = parts[2];
    expectedHex = parts[3];
  } else if (parts.length === 3 && parts[0] === 'scrypt') {
    // Legacy format compatibility (scrypt$<salt>$<hex>)
    salt = parts[1];
    expectedHex = parts[2];
  } else {
    return false;
  }

  if (!salt || !/^[0-9a-f]{128}$/i.test(expectedHex)) return false;
  try {
    const derived = await scryptAsync(password, salt, 64, opts);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function generateRecoveryCode() {
  const bytes = crypto.randomBytes(16);
  let raw = '';
  for (let i = 0; i < 16; i += 1) {
    raw += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
}

export function normalizeRecoveryCode(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\s-]+/g, '').toUpperCase();
  if (!RECOVERY_CODE_CLEAN_RE.test(cleaned)) return null;
  return cleaned;
}

export async function hashRecoveryCode(code) {
  const normalized = normalizeRecoveryCode(code);
  if (!normalized) {
    throw new Error('Invalid recovery code format.');
  }
  return hashPassword(normalized);
}

export async function verifyRecoveryCode(raw, storedHash) {
  if (!storedHash) return false;
  const normalized = normalizeRecoveryCode(raw);
  if (!normalized) return false;
  return verifyPassword(normalized, storedHash);
}

export function generateSessionToken() {
  return crypto.randomBytes(32).toString('hex');
}

export function hashSessionToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function parseCookies(cookieHeader) {
  const cookies = Object.create(null);
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

function isBoundedStringArray(arr, maxLen) {
  if (!Array.isArray(arr) || arr.length > maxLen) return false;
  return arr.every((item) => typeof item === 'string' && ID_TOKEN_RE.test(item));
}

export function validateSavePayload(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    return { ok: false, error: 'Save state must be a JSON object.' };
  }
  let serializedBytes = 0;
  try {
    serializedBytes = Buffer.byteLength(JSON.stringify(state), 'utf8');
  } catch {
    return { ok: false, error: 'Save state could not be serialized.' };
  }
  if (serializedBytes > MAX_SAVE_STATE_BYTES) {
    return {
      ok: false,
      error: `Save state exceeds maximum size (${Math.floor(MAX_SAVE_STATE_BYTES / 1024)} KB).`,
    };
  }
  if (state.version !== 2 && state.version !== 1) {
    return { ok: false, error: 'Unsupported profile save version (expected v2).' };
  }
  if (!isBoundedStringArray(state.collection, 64)) {
    return { ok: false, error: 'Invalid collection array in save payload.' };
  }
  if (state.charms !== undefined && !isBoundedStringArray(state.charms, 16)) {
    return { ok: false, error: 'Invalid charms array in save payload.' };
  }
  if (
    state.achievements !== undefined &&
    !isBoundedStringArray(state.achievements, 64)
  ) {
    return { ok: false, error: 'Invalid achievements array in save payload.' };
  }
  const boardIdx =
    typeof state.boardIdx === 'number' && state.boardIdx >= 0 && state.boardIdx <= 3
      ? Math.floor(state.boardIdx)
      : 0;
  const records =
    state.records && typeof state.records === 'object' ? state.records : {};
  const totalMatches = Number.isFinite(records.totalMatches)
    ? Math.max(0, Math.floor(records.totalMatches))
    : 0;
  const wins = Number.isFinite(records.wins)
    ? Math.max(0, Math.floor(records.wins))
    : 0;
  const unlockedCards = Math.max(0, Math.min(36, state.collection.length));

  return {
    ok: true,
    boardIdx,
    unlockedCards,
    totalMatches,
    wins,
  };
}
