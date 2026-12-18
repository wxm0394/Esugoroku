import { createDatabase } from './db.mjs';
import { createApp } from './app.mjs';

const PORT = Number(process.env.PORT || 3000);
// Default to loopback (127.0.0.1) so production behind Nginx does not expose
// Node directly on all network interfaces. Set HOST=0.0.0.0 explicitly in
// container/PaaS environments or via `npm run dev`.
const HOST = process.env.HOST || '127.0.0.1';

export async function startServer() {
  const db = await createDatabase();
  const app = createApp(db);

  const server = app.listen(PORT, HOST, () => {
    console.log(
      `[E-Sugoroku] Server listening on http://${HOST}:${PORT} (storage: ${db.kind})`
    );
  });

  const shutdown = async (signal) => {
    console.log(`[E-Sugoroku] Received ${signal}, shutting down...`);
    server.close(async () => {
      try {
        await db.close();
      } catch {
        // ignore
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  return server;
}

if (
  process.argv[1] &&
  (process.argv[1].endsWith('server/index.mjs') ||
    process.argv[1].endsWith('server\\index.mjs'))
) {
  startServer().catch((err) => {
    console.error('[E-Sugoroku] Failed to start server:', err);
    process.exit(1);
  });
}
