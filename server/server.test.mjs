import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase, isLocalPostgresUrl } from './db.mjs';
import { hashPassword, verifyPassword } from './auth.mjs';
import { createApp } from './app.mjs';

function makeValidProfileSave(overrides = {}) {
  return {
    version: 2,
    collection: [
      'tokaido_01',
      'tokaido_02',
      'tokaido_03',
      'tokaido_04',
      'yokai_01',
      'yokai_02',
      'yokai_03',
      'kesshu_01',
      'kesshu_02',
      'kesshu_03',
      'genji_01',
      'genji_02',
      'genji_03',
      'tokaido_05',
    ],
    charms: ['stay', 'guard', 'dash'],
    customHandCard: 'tokaido_01',
    aiDifficulty: 'normal',
    mode: 'ai',
    audioEnabled: true,
    bgmEnabled: true,
    achievements: ['first_win'],
    boardIdx: 1,
    ruleMode: 'historical',
    playerCount: 2,
    records: {
      totalMatches: 4,
      wins: 3,
      losses: 1,
      draws: 0,
    },
    ...overrides,
  };
}

async function startTestServer(appOptions = {}) {
  const db = await createDatabase({ databaseUrl: '', filePath: ':memory:' });
  const app = createApp(db, {
    disableRateLimit: true,
    rootDir: path.resolve(process.cwd()),
    ...appOptions,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      await db.close();
    },
  };
}

function extractCookie(res) {
  const raw = res.headers.get('set-cookie');
  if (!raw) return '';
  return raw.split(';')[0];
}

test('E-Sugoroku Cloud Accounts & Saves Backend API', async (t) => {
  const srv = await startTestServer();
  t.after(async () => {
    await srv.close();
  });

  await t.test('1. health check reports ok and storage kind', async () => {
    const res = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.storage, 'memory');
  });

  let cookieA = '';
  let recoveryCodeA = '';

  await t.test('2. registers user, returns recoveryCode, rejects duplicate username, sets HttpOnly cookie', async () => {
    const bad = await fetch(`${srv.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'a', password: '123' }),
    });
    assert.equal(bad.status, 400);

    const shortPw = await fetch(`${srv.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Hokusai_01', password: '1234567' }),
    });
    assert.equal(shortPw.status, 400);

    const res = await fetch(`${srv.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Hokusai_01', password: 'password123' }),
    });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.user.username, 'Hokusai_01');
    assert.match(body.recoveryCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    recoveryCodeA = body.recoveryCode;
    const setCookie = res.headers.get('set-cookie') || '';
    assert.match(setCookie, /esugoroku_session=/);
    assert.match(setCookie, /HttpOnly/i);
    cookieA = extractCookie(res);

    const dup = await fetch(`${srv.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'hokusai_01', password: 'password123' }),
    });
    assert.equal(dup.status, 409);
  });

  await t.test('3. /api/auth/me resolves session and rejects unauthenticated saves', async () => {
    const unauth = await fetch(`${srv.baseUrl}/api/saves`);
    assert.equal(unauth.status, 401);

    const meRes = await fetch(`${srv.baseUrl}/api/auth/me`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(meRes.status, 200);
    const meBody = await meRes.json();
    assert.equal(meBody.user.username, 'Hokusai_01');
  });

  await t.test('4. saves, lists, loads, validates, and deletes cloud save slots', async () => {
    const badSlot = await fetch(`${srv.baseUrl}/api/saves/slot99`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ state: makeValidProfileSave() }),
    });
    assert.equal(badSlot.status, 400);

    const badState = await fetch(`${srv.baseUrl}/api/saves/slot1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ state: { version: 99 } }),
    });
    assert.equal(badState.status, 400);

    const putRes = await fetch(`${srv.baseUrl}/api/saves/slot1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({
        label: 'Tokaido Run',
        state: makeValidProfileSave(),
      }),
    });
    assert.equal(putRes.status, 200);
    const putBody = await putRes.json();
    assert.equal(putBody.save.slot, 'slot1');
    assert.equal(putBody.save.unlockedCards, 14);
    assert.equal(putBody.save.wins, 3);

    const listRes = await fetch(`${srv.baseUrl}/api/saves`, {
      headers: { Cookie: cookieA },
    });
    const listBody = await listRes.json();
    assert.equal(listBody.saves.length, 1);

    const getRes = await fetch(`${srv.baseUrl}/api/saves/slot1`, {
      headers: { Cookie: cookieA },
    });
    const getBody = await getRes.json();
    assert.equal(getBody.save.state.records.wins, 3);

    const delRes = await fetch(`${srv.baseUrl}/api/saves/slot1`, {
      method: 'DELETE',
      headers: { Cookie: cookieA },
    });
    assert.equal(delRes.status, 200);

    const afterDel = await fetch(`${srv.baseUrl}/api/saves/slot1`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(afterDel.status, 404);
  });

  await t.test('5. isolates saves strictly between users and supports login/logout', async () => {
    await fetch(`${srv.baseUrl}/api/saves/autosave`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ state: makeValidProfileSave() }),
    });

    const regB = await fetch(`${srv.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Hiroshige', password: 'secretpassword' }),
    });
    assert.equal(regB.status, 201);
    const cookieB = extractCookie(regB);

    const listB = await fetch(`${srv.baseUrl}/api/saves`, {
      headers: { Cookie: cookieB },
    });
    const listBBody = await listB.json();
    assert.equal(listBBody.saves.length, 0);

    const logoutRes = await fetch(`${srv.baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookieB },
    });
    assert.equal(logoutRes.status, 200);

    const afterLogout = await fetch(`${srv.baseUrl}/api/auth/me`, {
      headers: { Cookie: cookieB },
    });
    const afterLogoutBody = await afterLogout.json();
    assert.equal(afterLogoutBody.user, null);
  });

  await t.test('6. resets password with one-time recovery code, rotates code, and revokes old sessions', async () => {
    const badReset = await fetch(`${srv.baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'Hokusai_01',
        recoveryCode: 'AAAA-BBBB-CCCC-DDDD',
        newPassword: 'newpassword123',
      }),
    });
    assert.equal(badReset.status, 401);

    const okReset = await fetch(`${srv.baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'hokusai_01',
        recoveryCode: recoveryCodeA.replace(/-/g, '').toLowerCase(),
        newPassword: 'newpassword789',
      }),
    });
    assert.equal(okReset.status, 200);
    const resetBody = await okReset.json();
    assert.notEqual(resetBody.recoveryCode, recoveryCodeA);

    const oldMe = await fetch(`${srv.baseUrl}/api/auth/me`, {
      headers: { Cookie: cookieA },
    });
    assert.equal((await oldMe.json()).user, null);

    const loginNew = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Hokusai_01', password: 'newpassword789' }),
    });
    assert.equal(loginNew.status, 200);
  });

  await t.test('7. serves immutable cache headers for /vendor/three.module.js and no-store for index.html', async () => {
    const vendorRes = await fetch(`${srv.baseUrl}/vendor/three.module.js`);
    assert.equal(vendorRes.status, 200);
    const vendorCache = vendorRes.headers.get('cache-control') || '';
    assert.match(vendorCache, /immutable/i);
    assert.match(vendorCache, /max-age=31536000/i);

    const htmlRes = await fetch(`${srv.baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const htmlCache = htmlRes.headers.get('cache-control') || '';
    assert.match(htmlCache, /no-store/i);
  });

  await t.test('8. compresses large text/CSS assets with gzip', async () => {
    const cssRes = await fetch(`${srv.baseUrl}/styles.css`, {
      headers: { 'Accept-Encoding': 'gzip' },
    });
    assert.equal(cssRes.status, 200);
    assert.equal(cssRes.headers.get('content-encoding'), 'gzip');
  });
});

test('E-Sugoroku Security Hardening & Production Guards', async (t) => {
  await t.test('1. refuses local JSON fallback in NODE_ENV=production unless explicitly allowed', async () => {
    await assert.rejects(
      () =>
        createDatabase({
          databaseUrl: '',
          filePath: '/tmp/esugoroku-prod-guard-test.json',
          nodeEnv: 'production',
          allowFileInProduction: false,
        }),
      /DATABASE_URL is required in production/
    );
  });

  await t.test('2. enforces same-origin guard, HSTS on HTTPS, strict CSP without script-src unsafe-inline, malformed JSON 400, and strict save payload checks', async () => {
    const db = await createDatabase({ databaseUrl: '', filePath: ':memory:' });
    const app = createApp(db, {
      authRateMax: 2,
      authRateWindowMs: 60_000,
      rootDir: path.resolve(process.cwd()),
    });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // Malformed JSON returns 400 instead of 500
      const badJson = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid-json',
      });
      assert.equal(badJson.status, 400);

      // Cross-origin POST is rejected with 403
      const crossOrigin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example.com',
        },
        body: JSON.stringify({ username: 'Hokusai', password: 'password123' }),
      });
      assert.equal(crossOrigin.status, 403);

      // HTTPS proxy header triggers HSTS and Secure cookie
      const reg = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-Proto': 'https',
        },
        body: JSON.stringify({ username: 'Utamaro', password: 'password123' }),
      });
      assert.equal(reg.status, 201);
      assert.match(reg.headers.get('strict-transport-security') || '', /max-age=31536000/);
      assert.match(reg.headers.get('set-cookie') || '', /Secure/i);
      const cookie = extractCookie(reg);

      // Invalid collection elements rejected
      const badSave = await fetch(`${baseUrl}/api/saves/slot1`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          state: makeValidProfileSave({ collection: ['<script>alert(1)</script>'] }),
        }),
      });
      assert.equal(badSave.status, 400);

      // Auth rate limiter returns 429 after max attempts
      await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'Utamaro', password: 'wrongpassword' }),
      });
      const limited = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'Utamaro', password: 'wrongpassword' }),
      });
      assert.equal(limited.status, 429);
      assert.ok(limited.headers.get('retry-after'));

      // Standards-compliant MIME, Cache-Control, and strict CSP (B-5)
      const jsRes = await fetch(`${baseUrl}/js/main.js`);
      assert.equal(jsRes.status, 200);
      assert.match(jsRes.headers.get('content-type') || '', /^text\/javascript/i);

      const manifestRes = await fetch(`${baseUrl}/manifest.json`);
      assert.equal(manifestRes.status, 200);
      assert.match(
        manifestRes.headers.get('content-type') || '',
        /^application\/manifest\+json/i
      );

      const idxRes = await fetch(`${baseUrl}/index.html`);
      assert.equal(idxRes.status, 200);
      assert.equal(
        idxRes.headers.get('cache-control'),
        'no-store, no-cache, must-revalidate'
      );
      const csp = idxRes.headers.get('content-security-policy') || '';
      const scriptSrc = (csp.match(/script-src[^;]*/i) || [''])[0];
      assert.doesNotMatch(scriptSrc, /'unsafe-inline'/i);
      assert.match(scriptSrc, /'sha256-[A-Za-z0-9+/=]+'/);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await db.close();
    }
  });

  await t.test('3. backs up corrupted local JSON DB file and refuses startup instead of wiping data (B-2)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'esugoroku-corrupt-'));
    const corruptPath = path.join(tmpDir, 'db.json');
    fs.writeFileSync(corruptPath, '{"users": [broken-json', 'utf8');

    try {
      await assert.rejects(
        () => createDatabase({ databaseUrl: '', filePath: corruptPath }),
        (err) => {
          assert.equal(err.code, 'CORRUPT_DB_FILE');
          assert.ok(err.backupPath);
          assert.equal(fs.existsSync(err.backupPath), true);
          assert.equal(fs.existsSync(corruptPath), false);
          assert.equal(fs.readFileSync(err.backupPath, 'utf8'), '{"users": [broken-json');
          return true;
        }
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await t.test('4. parses PostgreSQL hostname strictly to avoid substring false positives (B-3)', () => {
    assert.equal(isLocalPostgresUrl('postgresql://user:pass@localhost:5432/esugoroku'), true);
    assert.equal(isLocalPostgresUrl('postgresql://user:pass@127.0.0.1:5432/esugoroku'), true);
    assert.equal(isLocalPostgresUrl('postgresql://user:pass@[::1]:5432/esugoroku'), true);
    assert.equal(isLocalPostgresUrl('postgresql://user:pass@localhost.example.com:5432/db'), false);
    assert.equal(isLocalPostgresUrl('postgresql://user:localhost@ep-cool-host.neon.tech/neondb'), false);
    assert.equal(isLocalPostgresUrl('not-a-valid-url'), false);
  });

  await t.test('5. enforces save rate limiting, proxy IP isolation, and trustProxy=false anti-spoofing (B-4, B-6)', async () => {
    // trustProxy: 1 isolates clients by X-Forwarded-For and enforces save rate limit
    const srvProxy = await startTestServer({
      disableRateLimit: false,
      trustProxy: 1,
      saveRateMax: 2,
      saveRateWindowMs: 60_000,
    });
    try {
      const reg = await fetch(`${srvProxy.baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '203.0.113.10',
        },
        body: JSON.stringify({ username: 'Sharaku', password: 'password123' }),
      });
      assert.equal(reg.status, 201);
      const cookie = extractCookie(reg);

      const s1 = await fetch(`${srvProxy.baseUrl}/api/saves`, {
        headers: { Cookie: cookie, 'X-Forwarded-For': '203.0.113.10' },
      });
      const s2 = await fetch(`${srvProxy.baseUrl}/api/saves`, {
        headers: { Cookie: cookie, 'X-Forwarded-For': '203.0.113.10' },
      });
      const s3 = await fetch(`${srvProxy.baseUrl}/api/saves`, {
        headers: { Cookie: cookie, 'X-Forwarded-For': '203.0.113.10' },
      });
      assert.equal(s1.status, 200);
      assert.equal(s2.status, 200);
      assert.equal(s3.status, 429);
      assert.ok(s3.headers.get('retry-after'));

      // Different forwarded client IP gets its own fresh bucket
      const otherIp = await fetch(`${srvProxy.baseUrl}/api/saves`, {
        headers: { Cookie: cookie, 'X-Forwarded-For': '203.0.113.99' },
      });
      assert.equal(otherIp.status, 200);
    } finally {
      await srvProxy.close();
    }

    // trustProxy: false ignores spoofed X-Forwarded-For headers
    const srvDirect = await startTestServer({
      disableRateLimit: false,
      trustProxy: false,
      authRateMax: 2,
      authRateWindowMs: 60_000,
      disableAccountLockout: true,
    });
    try {
      await fetch(`${srvDirect.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.1' },
        body: JSON.stringify({ username: 'GhostUser', password: 'wrongpassword' }),
      });
      await fetch(`${srvDirect.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.2' },
        body: JSON.stringify({ username: 'GhostUser', password: 'wrongpassword' }),
      });
      const spoofed = await fetch(`${srvDirect.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.3' },
        body: JSON.stringify({ username: 'GhostUser', password: 'wrongpassword' }),
      });
      assert.equal(spoofed.status, 429);
    } finally {
      await srvDirect.close();
    }
  });

  await t.test('6. uses async scrypt with explicit params, stays backward-compatible with legacy hashes, and locks account across IPs (N-5)', async () => {
    const newHash = await hashPassword('ukiyo-e-strong-pw');
    assert.match(newHash, /^scrypt\$N=16384,r=8,p=1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    assert.equal(await verifyPassword('ukiyo-e-strong-pw', newHash), true);
    assert.equal(await verifyPassword('wrong-password', newHash), false);

    // Legacy 3-part format compatibility
    const legacySalt = crypto.randomBytes(16).toString('hex');
    const legacyDerived = crypto.scryptSync('legacy-pass-8', legacySalt, 64).toString('hex');
    const legacyHash = `scrypt$${legacySalt}$${legacyDerived}`;
    assert.equal(await verifyPassword('legacy-pass-8', legacyHash), true);
    assert.equal(await verifyPassword('wrong-legacy', legacyHash), false);

    // Per-account lockout triggers even when attacker rotates X-Forwarded-For IPs
    const srv = await startTestServer({
      disableRateLimit: false,
      trustProxy: 1,
      authRateMax: 50,
      lockoutMaxFailures: 3,
      lockoutWindowMs: 60_000,
      lockoutDurationMs: 60_000,
    });
    try {
      const reg = await fetch(`${srv.baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '192.0.2.1' },
        body: JSON.stringify({ username: 'Kuniyoshi', password: 'correct-password' }),
      });
      assert.equal(reg.status, 201);

      for (let i = 1; i <= 3; i += 1) {
        const fail = await fetch(`${srv.baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `192.0.2.${10 + i}` },
          body: JSON.stringify({ username: 'Kuniyoshi', password: 'wrong-password' }),
        });
        assert.equal(fail.status, 401);
      }

      const locked = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '192.0.2.99' },
        body: JSON.stringify({ username: 'Kuniyoshi', password: 'correct-password' }),
      });
      assert.equal(locked.status, 429);
      assert.ok(locked.headers.get('retry-after'));
    } finally {
      await srv.close();
    }
  });
});
