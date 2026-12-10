#!/usr/bin/env node
'use strict';

// Production full-stack Express entrypoint for E-Sugoroku.
// Serves ./mobile, ./public/assets/aistudio, Three.js vendor modules, and /api/* cloud accounts & saves.

import('./server/index.mjs')
  .then(({ startServer }) => startServer())
  .catch((err) => {
    console.error('[E-Sugoroku] Failed to start server:', err);
    process.exit(1);
  });
