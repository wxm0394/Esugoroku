import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const { Pool } = pg;

const LOCAL_PG_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * Strictly parses a PostgreSQL connection URL and checks whether its hostname
 * is a loopback host (avoids substring false positives like localhost.example.com
 * or passwords containing "localhost").
 */
export function isLocalPostgresUrl(connectionString) {
  if (typeof connectionString !== 'string' || !connectionString.trim()) {
    return false;
  }
  try {
    const parsed = new URL(connectionString.trim());
    return LOCAL_PG_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Dual-mode storage adapter for E-Sugoroku:
 * - PostgreSQL (DATABASE_URL, e.g. Neon / Supabase) using esugoroku_* tables
 *   (safe to share the same PostgreSQL instance with CyberSim when isolated
 *   with a dedicated least-privilege DB role)
 * - Local JSON file (or ':memory:' for tests) for development/single-process use
 */
export async function createDatabase(options = {}) {
  const databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL;
  if (databaseUrl && databaseUrl.trim().length > 0) {
    return createPostgresDatabase(databaseUrl.trim());
  }

  const filePath =
    options.filePath ??
    process.env.DATA_FILE ??
    path.resolve(process.cwd(), 'data', 'esugoroku-db.json');

  const isMemory = filePath === ':memory:';
  const isProd = (options.nodeEnv ?? process.env.NODE_ENV) === 'production';
  const allowFileInProd =
    options.allowFileInProduction ??
    process.env.ALLOW_FILE_DB_IN_PRODUCTION === 'true';

  if (isProd && !isMemory) {
    if (!allowFileInProd) {
      throw new Error(
        'DATABASE_URL is required in production. Refusing to fall back to local JSON file storage. ' +
          'Configure PostgreSQL via DATABASE_URL, or set ALLOW_FILE_DB_IN_PRODUCTION=true for single-instance testing.'
      );
    }
    console.warn(
      `[E-Sugoroku][WARN] Running in production with local JSON file fallback (${filePath}). ` +
        'Single-process only; ensure regular backups and configure DATABASE_URL for multi-worker deployments.'
    );
  }

  return createFileDatabase(filePath);
}

async function createPostgresDatabase(connectionString) {
  const isLocalHost = isLocalPostgresUrl(connectionString);
  const disableSsl = process.env.PGSSLMODE === 'disable';
  const rejectUnauthorized = process.env.PG_SSL_REJECT_UNAUTHORIZED !== 'false';

  const pool = new Pool({
    connectionString,
    ssl: isLocalHost || disableSsl ? false : { rejectUnauthorized },
    max: 10,
    idleTimeoutMillis: 30_000,
  });

  await pool.query(`
    CREATE TABLE IF NOT EXISTS esugoroku_users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      username_lower TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      recovery_code_hash TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    ALTER TABLE esugoroku_users
      ADD COLUMN IF NOT EXISTS recovery_code_hash TEXT;
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS esugoroku_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES esugoroku_users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_esugoroku_sessions_user_id
      ON esugoroku_sessions(user_id);
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_esugoroku_sessions_expires_at
      ON esugoroku_sessions(expires_at);
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS esugoroku_saves (
      user_id TEXT NOT NULL REFERENCES esugoroku_users(id) ON DELETE CASCADE,
      slot TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      board_idx INTEGER NOT NULL DEFAULT 0,
      unlocked_cards INTEGER NOT NULL DEFAULT 13,
      total_matches INTEGER NOT NULL DEFAULT 0,
      wins INTEGER NOT NULL DEFAULT 0,
      state_json JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (user_id, slot)
    );
  `);

  let lastPruneAt = 0;
  async function maybePruneExpiredSessions() {
    const now = Date.now();
    if (now - lastPruneAt < 60 * 60 * 1000) return; // at most once per hour
    lastPruneAt = now;
    try {
      await pool.query(`DELETE FROM esugoroku_sessions WHERE expires_at <= NOW()`);
    } catch {
      // non-fatal background cleanup
    }
  }

  return {
    kind: 'postgres',

    async createUser({ username, usernameLower, passwordHash, recoveryCodeHash }) {
      const id = crypto.randomUUID();
      try {
        const res = await pool.query(
          `INSERT INTO esugoroku_users (id, username, username_lower, password_hash, recovery_code_hash)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, username, created_at`,
          [id, username, usernameLower, passwordHash, recoveryCodeHash || null]
        );
        const row = res.rows[0];
        return {
          id: row.id,
          username: row.username,
          createdAt: row.created_at.toISOString(),
        };
      } catch (err) {
        if (err && err.code === '23505') {
          const dupErr = new Error('USERNAME_EXISTS');
          dupErr.code = 'USERNAME_EXISTS';
          throw dupErr;
        }
        throw err;
      }
    },

    async findUserByUsername(usernameLower) {
      const res = await pool.query(
        `SELECT id, username, username_lower, password_hash, recovery_code_hash, created_at
         FROM esugoroku_users
         WHERE username_lower = $1`,
        [usernameLower]
      );
      if (res.rows.length === 0) return null;
      const row = res.rows[0];
      return {
        id: row.id,
        username: row.username,
        usernameLower: row.username_lower,
        passwordHash: row.password_hash,
        recoveryCodeHash: row.recovery_code_hash || null,
        createdAt: row.created_at.toISOString(),
      };
    },

    async updateUserPasswordAndRecovery({
      userId,
      passwordHash,
      recoveryCodeHash,
    }) {
      await pool.query(
        `UPDATE esugoroku_users
         SET password_hash = $2, recovery_code_hash = $3
         WHERE id = $1`,
        [userId, passwordHash, recoveryCodeHash || null]
      );
    },

    async createSession({ tokenHash, userId, expiresAt }) {
      await maybePruneExpiredSessions();
      await pool.query(
        `INSERT INTO esugoroku_sessions (token_hash, user_id, expires_at)
         VALUES ($1, $2, $3)`,
        [tokenHash, userId, new Date(expiresAt)]
      );
    },

    async getSessionUser(tokenHash) {
      const res = await pool.query(
        `SELECT u.id, u.username, s.expires_at
         FROM esugoroku_sessions s
         JOIN esugoroku_users u ON u.id = s.user_id
         WHERE s.token_hash = $1`,
        [tokenHash]
      );
      if (res.rows.length === 0) return null;
      const row = res.rows[0];
      if (new Date(row.expires_at).getTime() <= Date.now()) {
        await pool.query(`DELETE FROM esugoroku_sessions WHERE token_hash = $1`, [
          tokenHash,
        ]);
        return null;
      }
      return { id: row.id, username: row.username };
    },

    async deleteSession(tokenHash) {
      await pool.query(`DELETE FROM esugoroku_sessions WHERE token_hash = $1`, [
        tokenHash,
      ]);
    },

    async deleteUserSessions(userId) {
      await pool.query(`DELETE FROM esugoroku_sessions WHERE user_id = $1`, [
        userId,
      ]);
    },

    async listSaves(userId) {
      const res = await pool.query(
        `SELECT slot, label, board_idx, unlocked_cards, total_matches, wins, updated_at
         FROM esugoroku_saves
         WHERE user_id = $1
         ORDER BY updated_at DESC`,
        [userId]
      );
      return res.rows.map((row) => ({
        slot: row.slot,
        label: row.label,
        boardIdx: row.board_idx,
        unlockedCards: row.unlocked_cards,
        totalMatches: row.total_matches,
        wins: row.wins,
        updatedAt: row.updated_at.toISOString(),
      }));
    },

    async getSave(userId, slot) {
      const res = await pool.query(
        `SELECT slot, label, board_idx, unlocked_cards, total_matches, wins, state_json, updated_at
         FROM esugoroku_saves
         WHERE user_id = $1 AND slot = $2`,
        [userId, slot]
      );
      if (res.rows.length === 0) return null;
      const row = res.rows[0];
      return {
        slot: row.slot,
        label: row.label,
        boardIdx: row.board_idx,
        unlockedCards: row.unlocked_cards,
        totalMatches: row.total_matches,
        wins: row.wins,
        state: row.state_json,
        updatedAt: row.updated_at.toISOString(),
      };
    },

    async upsertSave({
      userId,
      slot,
      label,
      boardIdx,
      unlockedCards,
      totalMatches,
      wins,
      state,
    }) {
      const res = await pool.query(
        `INSERT INTO esugoroku_saves
           (user_id, slot, label, board_idx, unlocked_cards, total_matches, wins, state_json, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, NOW())
         ON CONFLICT (user_id, slot) DO UPDATE SET
           label = EXCLUDED.label,
           board_idx = EXCLUDED.board_idx,
           unlocked_cards = EXCLUDED.unlocked_cards,
           total_matches = EXCLUDED.total_matches,
           wins = EXCLUDED.wins,
           state_json = EXCLUDED.state_json,
           updated_at = NOW()
         RETURNING slot, label, board_idx, unlocked_cards, total_matches, wins, updated_at`,
        [
          userId,
          slot,
          label,
          boardIdx,
          unlockedCards,
          totalMatches,
          wins,
          JSON.stringify(state),
        ]
      );
      const row = res.rows[0];
      return {
        slot: row.slot,
        label: row.label,
        boardIdx: row.board_idx,
        unlockedCards: row.unlocked_cards,
        totalMatches: row.total_matches,
        wins: row.wins,
        updatedAt: row.updated_at.toISOString(),
      };
    },

    async deleteSave(userId, slot) {
      const res = await pool.query(
        `DELETE FROM esugoroku_saves WHERE user_id = $1 AND slot = $2`,
        [userId, slot]
      );
      return (res.rowCount || 0) > 0;
    },

    async close() {
      await pool.end();
    },
  };
}

async function createFileDatabase(filePath) {
  const isMemory = filePath === ':memory:';
  let store = {
    users: [],
    sessions: [],
    saves: [],
  };

  if (!isMemory && fs.existsSync(filePath)) {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Root JSON value must be an object.');
      }
      store = {
        users: Array.isArray(parsed.users) ? parsed.users : [],
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
        saves: Array.isArray(parsed.saves) ? parsed.saves : [],
      };
    } catch (err) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupPath = `${filePath}.corrupt.${stamp}`;
      try {
        fs.renameSync(filePath, backupPath);
      } catch {
        // leave original in place if rename fails
      }
      const corruptErr = new Error(
        `Corrupted local JSON database at ${filePath}. Backed up to ${backupPath} and refusing to start to prevent data loss.`
      );
      corruptErr.code = 'CORRUPT_DB_FILE';
      corruptErr.backupPath = backupPath;
      corruptErr.cause = err;
      throw corruptErr;
    }
  }

  function pruneExpiredSessionsInMemory() {
    const now = Date.now();
    store.sessions = store.sessions.filter(
      (s) => new Date(s.expiresAt).getTime() > now
    );
  }

  function persist() {
    if (isMemory) return;
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(tmp, filePath);
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // ignore on filesystems without POSIX chmod
    }
  }

  return {
    kind: isMemory ? 'memory' : 'file',

    async createUser({ username, usernameLower, passwordHash, recoveryCodeHash }) {
      if (store.users.some((u) => u.usernameLower === usernameLower)) {
        const dupErr = new Error('USERNAME_EXISTS');
        dupErr.code = 'USERNAME_EXISTS';
        throw dupErr;
      }
      const user = {
        id: crypto.randomUUID(),
        username,
        usernameLower,
        passwordHash,
        recoveryCodeHash: recoveryCodeHash || null,
        createdAt: new Date().toISOString(),
      };
      store.users.push(user);
      persist();
      return { id: user.id, username: user.username, createdAt: user.createdAt };
    },

    async findUserByUsername(usernameLower) {
      return store.users.find((u) => u.usernameLower === usernameLower) || null;
    },

    async updateUserPasswordAndRecovery({
      userId,
      passwordHash,
      recoveryCodeHash,
    }) {
      const user = store.users.find((u) => u.id === userId);
      if (!user) return;
      user.passwordHash = passwordHash;
      user.recoveryCodeHash = recoveryCodeHash || null;
      persist();
    },

    async createSession({ tokenHash, userId, expiresAt }) {
      pruneExpiredSessionsInMemory();
      store.sessions.push({
        tokenHash,
        userId,
        expiresAt: new Date(expiresAt).toISOString(),
        createdAt: new Date().toISOString(),
      });
      persist();
    },

    async getSessionUser(tokenHash) {
      const idx = store.sessions.findIndex((s) => s.tokenHash === tokenHash);
      if (idx === -1) return null;
      const session = store.sessions[idx];
      if (new Date(session.expiresAt).getTime() <= Date.now()) {
        store.sessions.splice(idx, 1);
        persist();
        return null;
      }
      const user = store.users.find((u) => u.id === session.userId);
      if (!user) return null;
      return { id: user.id, username: user.username };
    },

    async deleteSession(tokenHash) {
      const before = store.sessions.length;
      store.sessions = store.sessions.filter((s) => s.tokenHash !== tokenHash);
      if (store.sessions.length !== before) persist();
    },

    async deleteUserSessions(userId) {
      const before = store.sessions.length;
      store.sessions = store.sessions.filter((s) => s.userId !== userId);
      if (store.sessions.length !== before) persist();
    },

    async listSaves(userId) {
      return store.saves
        .filter((s) => s.userId === userId)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map(
          ({
            slot,
            label,
            boardIdx,
            unlockedCards,
            totalMatches,
            wins,
            updatedAt,
          }) => ({
            slot,
            label,
            boardIdx,
            unlockedCards,
            totalMatches,
            wins,
            updatedAt,
          })
        );
    },

    async getSave(userId, slot) {
      const found = store.saves.find(
        (s) => s.userId === userId && s.slot === slot
      );
      if (!found) return null;
      return {
        slot: found.slot,
        label: found.label,
        boardIdx: found.boardIdx,
        unlockedCards: found.unlockedCards,
        totalMatches: found.totalMatches,
        wins: found.wins,
        state: structuredClone(found.state),
        updatedAt: found.updatedAt,
      };
    },

    async upsertSave({
      userId,
      slot,
      label,
      boardIdx,
      unlockedCards,
      totalMatches,
      wins,
      state,
    }) {
      const updatedAt = new Date().toISOString();
      const idx = store.saves.findIndex(
        (s) => s.userId === userId && s.slot === slot
      );
      const record = {
        userId,
        slot,
        label,
        boardIdx,
        unlockedCards,
        totalMatches,
        wins,
        state: structuredClone(state),
        updatedAt,
      };
      if (idx >= 0) {
        store.saves[idx] = record;
      } else {
        store.saves.push(record);
      }
      persist();
      return {
        slot,
        label,
        boardIdx,
        unlockedCards,
        totalMatches,
        wins,
        updatedAt,
      };
    },

    async deleteSave(userId, slot) {
      const before = store.saves.length;
      store.saves = store.saves.filter(
        (s) => !(s.userId === userId && s.slot === slot)
      );
      if (store.saves.length !== before) {
        persist();
        return true;
      }
      return false;
    },

    async close() {
      // Nothing to close
    },
  };
}
