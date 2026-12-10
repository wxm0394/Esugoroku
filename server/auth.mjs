import crypto from 'node:crypto';

export const SESSION_COOKIE_NAME = 'esugoroku_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const VALID_SAVE_SLOTS = ['autosave', 'slot1', 'slot2', 'slot3'];

const USERNAME_RE = /^[a-zA-Z0-9_-]{3,24}$/;
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const RECOVERY_CODE_CLEAN_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{16}$/;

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
  if (raw.length < 6 || raw.length > 128) {
    return {
      ok: false,
      error: 'Password must be between 6 and 128 characters.',
    };
  }
  return { ok: true, password: raw };
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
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

export function hashRecoveryCode(code) {
  const normalized = normalizeRecoveryCode(code);
  if (!normalized) {
    throw new Error('Invalid recovery code format.');
  }
  return hashPassword(normalized);
}

export function verifyRecoveryCode(raw, storedHash) {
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

export function validateSavePayload(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    return { ok: false, error: 'Save state must be a JSON object.' };
  }
  if (state.version !== 2 && state.version !== 1) {
    return { ok: false, error: 'Unsupported profile save version (expected v2).' };
  }
  if (!Array.isArray(state.collection)) {
    return { ok: false, error: 'Invalid collection array in save payload.' };
  }
  if (state.charms !== undefined && !Array.isArray(state.charms)) {
    return { ok: false, error: 'Invalid charms array in save payload.' };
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
