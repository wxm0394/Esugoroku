import express from 'express';
import compression from 'compression';
import fs from 'node:fs';
import path from 'node:path';
import {
  DUMMY_PASSWORD_HASH,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  VALID_SAVE_SLOTS,
  generateRecoveryCode,
  generateSessionToken,
  hashPassword,
  hashRecoveryCode,
  hashSessionToken,
  parseCookies,
  validatePassword,
  validateSavePayload,
  validateUsername,
  verifyPassword,
  verifyRecoveryCode,
} from './auth.mjs';

function createRateLimiter({ windowMs, max, maxBuckets = 10000 }) {
  const buckets = new Map();
  return (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    if (buckets.size >= maxBuckets) {
      for (const [key, entry] of buckets) {
        if (entry.resetAt <= now) buckets.delete(key);
      }
    }
    const existing = buckets.get(ip);
    if (!existing || existing.resetAt <= now) {
      buckets.set(ip, { count: 1, resetAt: now + windowMs });
      return next();
    }
    if (existing.count >= max) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        error: 'Too many requests. Please wait a few minutes and try again.',
      });
    }
    existing.count += 1;
    return next();
  };
}

function isRequestHttps(req) {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return req.secure || forwardedProto === 'https';
}

function setSessionCookie(req, res, token) {
  const isHttps = isRequestHttps(req) || process.env.NODE_ENV === 'production';

  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (isHttps) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req, res) {
  const isHttps = isRequestHttps(req) || process.env.NODE_ENV === 'production';
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    'Max-Age=0',
  ];
  if (isHttps) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function sameOriginGuard(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    return next();
  }
  const origin = req.headers.origin;
  if (!origin) return next();
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (!host) return next();
  try {
    const parsedOrigin = new URL(origin);
    const expectedHost = String(host).split(',')[0].trim().toLowerCase();
    if (parsedOrigin.host.toLowerCase() !== expectedHost) {
      return res.status(403).json({ error: 'Cross-origin request rejected.' });
    }
  } catch {
    return res.status(403).json({ error: 'Invalid Origin header.' });
  }
  return next();
}

export function createApp(db, options = {}) {
  const app = express();
  const rootDir = options.rootDir ?? process.cwd();
  const mobileDir = options.mobileDir ?? path.resolve(rootDir, 'mobile');
  const publicDir = options.publicDir ?? path.resolve(rootDir, 'public');
  const threeDir =
    options.threeDir ?? path.resolve(rootDir, 'node_modules', 'three');

  const authLimiter = options.disableRateLimit
    ? (_req, _res, next) => next()
    : createRateLimiter({
        windowMs: options.authRateWindowMs ?? 15 * 60 * 1000,
        max: options.authRateMax ?? 30,
      });

  const saveLimiter = options.disableRateLimit
    ? (_req, _res, next) => next()
    : createRateLimiter({
        windowMs: options.saveRateWindowMs ?? 60 * 1000,
        max: options.saveRateMax ?? 60,
      });

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(compression({ threshold: 1024 }));
  app.use(express.json({ limit: '512kb' }));

  // Security headers, HSTS (when HTTPS), & CSP
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Permissions-Policy',
      'geolocation=(), camera=(), microphone=()'
    );
    if (isRequestHttps(req)) {
      res.setHeader(
        'Strict-Transport-Security',
        'max-age=31536000; includeSubDomains'
      );
    }
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; " +
        "script-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; " +
        "media-src 'self' blob:; object-src 'none'; base-uri 'self'"
    );
    next();
  });

  // Enforce same-origin on mutating API calls
  app.use('/api', sameOriginGuard);

  // Resolve authenticated user from HttpOnly session cookie
  app.use(async (req, _res, next) => {
    try {
      const cookies = parseCookies(req.headers.cookie);
      const token = cookies[SESSION_COOKIE_NAME];
      if (token) {
        const tokenHash = hashSessionToken(token);
        const user = await db.getSessionUser(tokenHash);
        if (user) {
          req.user = user;
          req.sessionTokenHash = tokenHash;
        }
      }
      next();
    } catch (err) {
      next(err);
    }
  });

  function requireAuth(req, res, next) {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    return next();
  }

  // Health & storage mode endpoint
  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      storage: db.kind,
      timestamp: new Date().toISOString(),
    });
  });

  // Auth endpoints
  app.post('/api/auth/register', authLimiter, async (req, res, next) => {
    try {
      const u = validateUsername(req.body?.username);
      if (!u.ok) return res.status(400).json({ error: u.error });

      const p = validatePassword(req.body?.password);
      if (!p.ok) return res.status(400).json({ error: p.error });

      const passwordHash = hashPassword(p.password);
      const recoveryCode = generateRecoveryCode();
      const recoveryCodeHash = hashRecoveryCode(recoveryCode);

      let user;
      try {
        user = await db.createUser({
          username: u.username,
          usernameLower: u.usernameLower,
          passwordHash,
          recoveryCodeHash,
        });
      } catch (err) {
        if (err && err.code === 'USERNAME_EXISTS') {
          return res.status(409).json({ error: 'Username is already taken.' });
        }
        throw err;
      }

      const token = generateSessionToken();
      await db.createSession({
        tokenHash: hashSessionToken(token),
        userId: user.id,
        expiresAt: Date.now() + SESSION_TTL_MS,
      });
      setSessionCookie(req, res, token);

      return res.status(201).json({
        user: { id: user.id, username: user.username },
        storage: db.kind,
        recoveryCode,
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/auth/login', authLimiter, async (req, res, next) => {
    try {
      const username =
        typeof req.body?.username === 'string' ? req.body.username.trim() : '';
      const password =
        typeof req.body?.password === 'string' ? req.body.password : '';

      if (!username || !password) {
        return res
          .status(400)
          .json({ error: 'Username and password are required.' });
      }

      const user = await db.findUserByUsername(username.toLowerCase());
      const passwordOk = user
        ? verifyPassword(password, user.passwordHash)
        : (verifyPassword(password, DUMMY_PASSWORD_HASH), false);
      if (!user || !passwordOk) {
        return res
          .status(401)
          .json({ error: 'Invalid username or password.' });
      }

      const token = generateSessionToken();
      await db.createSession({
        tokenHash: hashSessionToken(token),
        userId: user.id,
        expiresAt: Date.now() + SESSION_TTL_MS,
      });
      setSessionCookie(req, res, token);

      return res.json({
        user: { id: user.id, username: user.username },
        storage: db.kind,
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/auth/reset-password', authLimiter, async (req, res, next) => {
    try {
      const username =
        typeof req.body?.username === 'string' ? req.body.username.trim() : '';
      const recoveryCode =
        typeof req.body?.recoveryCode === 'string' ? req.body.recoveryCode : '';

      if (!username || !recoveryCode.trim()) {
        return res.status(400).json({
          error: 'Username and recovery code are required.',
        });
      }

      const p = validatePassword(req.body?.newPassword);
      if (!p.ok) return res.status(400).json({ error: p.error });

      const user = await db.findUserByUsername(username.toLowerCase());
      const codeOk = user
        ? verifyRecoveryCode(recoveryCode, user.recoveryCodeHash)
        : (verifyPassword(recoveryCode, DUMMY_PASSWORD_HASH), false);
      if (!user || !codeOk) {
        return res.status(401).json({
          error: 'Invalid username or recovery code.',
        });
      }

      const newPasswordHash = hashPassword(p.password);
      const nextRecoveryCode = generateRecoveryCode();
      const nextRecoveryCodeHash = hashRecoveryCode(nextRecoveryCode);

      await db.updateUserPasswordAndRecovery({
        userId: user.id,
        passwordHash: newPasswordHash,
        recoveryCodeHash: nextRecoveryCodeHash,
      });

      await db.deleteUserSessions(user.id);
      const token = generateSessionToken();
      await db.createSession({
        tokenHash: hashSessionToken(token),
        userId: user.id,
        expiresAt: Date.now() + SESSION_TTL_MS,
      });
      setSessionCookie(req, res, token);

      return res.json({
        user: { id: user.id, username: user.username },
        storage: db.kind,
        recoveryCode: nextRecoveryCode,
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/auth/logout', async (req, res, next) => {
    try {
      if (req.sessionTokenHash) {
        await db.deleteSession(req.sessionTokenHash);
      }
      clearSessionCookie(req, res);
      return res.json({ ok: true });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/auth/me', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      user: req.user ? { id: req.user.id, username: req.user.username } : null,
      storage: db.kind,
    });
  });

  // Cloud Save endpoints
  app.get('/api/saves', saveLimiter, requireAuth, async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const saves = await db.listSaves(req.user.id);
      return res.json({ saves });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/saves/:slot', saveLimiter, requireAuth, async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const slot = req.params.slot;
      if (!VALID_SAVE_SLOTS.includes(slot)) {
        return res.status(400).json({ error: 'Invalid save slot.' });
      }
      const save = await db.getSave(req.user.id, slot);
      if (!save) {
        return res.status(404).json({ error: 'Save slot is empty.' });
      }
      return res.json({ save });
    } catch (err) {
      return next(err);
    }
  });

  app.put('/api/saves/:slot', saveLimiter, requireAuth, async (req, res, next) => {
    try {
      const slot = req.params.slot;
      if (!VALID_SAVE_SLOTS.includes(slot)) {
        return res.status(400).json({ error: 'Invalid save slot.' });
      }
      const validation = validateSavePayload(req.body?.state);
      if (!validation.ok) {
        return res.status(400).json({ error: validation.error });
      }

      const rawLabel =
        typeof req.body?.label === 'string'
          ? req.body.label.trim().slice(0, 80)
          : '';

      const saved = await db.upsertSave({
        userId: req.user.id,
        slot,
        label: rawLabel,
        boardIdx: validation.boardIdx,
        unlockedCards: validation.unlockedCards,
        totalMatches: validation.totalMatches,
        wins: validation.wins,
        state: req.body.state,
      });
      return res.json({ save: saved });
    } catch (err) {
      return next(err);
    }
  });

  app.delete('/api/saves/:slot', saveLimiter, requireAuth, async (req, res, next) => {
    try {
      const slot = req.params.slot;
      if (!VALID_SAVE_SLOTS.includes(slot)) {
        return res.status(400).json({ error: 'Invalid save slot.' });
      }
      await db.deleteSave(req.user.id, slot);
      return res.json({ ok: true });
    } catch (err) {
      return next(err);
    }
  });

  // Unknown API route 404
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  // Static Three.js vendor modules with long-term immutable caching
  const threeBuildDir = path.join(threeDir, 'build');
  const threeAddonsDir = path.join(threeDir, 'examples', 'jsm');
  if (fs.existsSync(threeBuildDir)) {
    app.get('/vendor/three.module.js', (_req, res) => {
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.sendFile(path.join(threeBuildDir, 'three.module.js'));
    });
    app.get('/vendor/three.core.js', (_req, res) => {
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.sendFile(path.join(threeBuildDir, 'three.core.js'));
    });
  }
  if (fs.existsSync(threeAddonsDir)) {
    app.use(
      '/vendor/three-addons',
      express.static(threeAddonsDir, {
        maxAge: '365d',
        immutable: true,
        setHeaders(res, filePath) {
          if (/\.(m?js)$/i.test(filePath)) {
            res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
          }
        },
      })
    );
  }

  // Historical woodblock prints under /assets/aistudio (and /public/assets/aistudio)
  const aistudioDir = path.join(publicDir, 'assets', 'aistudio');
  if (fs.existsSync(aistudioDir)) {
    const assetOpts = { maxAge: '30d', immutable: true };
    app.use('/assets/aistudio', express.static(aistudioDir, assetOpts));
    app.use('/public/assets/aistudio', express.static(aistudioDir, assetOpts));
  }

  // Serve ./mobile app assets with smart cache & standards-compliant MIME headers
  if (fs.existsSync(mobileDir)) {
    app.use(
      express.static(mobileDir, {
        index: 'index.html',
        maxAge: '1h',
        setHeaders(res, filePath) {
          if (filePath.endsWith('.html')) {
            res.setHeader(
              'Cache-Control',
              'no-store, no-cache, must-revalidate'
            );
          } else if (/\.(m?js)$/i.test(filePath)) {
            res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
          } else if (path.basename(filePath) === 'manifest.json') {
            res.setHeader(
              'Content-Type',
              'application/manifest+json; charset=utf-8'
            );
          } else if (
            /\.(png|jpg|jpeg|webp|svg|woff2?|ttf|otf)$/i.test(filePath)
          ) {
            res.setHeader(
              'Cache-Control',
              'public, max-age=2592000, immutable'
            );
          }
        },
      })
    );

    app.get('/', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.sendFile(path.join(mobileDir, 'index.html'));
    });
  }

  // Global error handler
  app.use((err, _req, res, _next) => {
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Malformed JSON request body.' });
    }
    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request payload too large.' });
    }
    console.error('[E-Sugoroku Server Error]', err);
    return res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}
