import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createDatabase } from './db.mjs';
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

async function startTestServer() {
  const db = await createDatabase({ databaseUrl: '', filePath: ':memory:' });
  const app = createApp(db, {
    disableRateLimit: true,
    rootDir: path.resolve(process.cwd()),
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

  await t.test('2. enforces same-origin guard, HSTS on HTTPS, malformed JSON 400, and strict save payload checks', async () => {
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

      // Standards-compliant MIME & Cache-Control headers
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
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await db.close();
    }
  });
});
