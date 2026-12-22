import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { createApiApp } from './backend/app.ts';
import { dbReady } from './backend/db.ts';

async function startServer() {
  await dbReady;

  const app = createApiApp();
  const PORT = Number(process.env.PORT || 3000);
  const isProduction = process.env.NODE_ENV === 'production';

  if (!isProduction) {
    // Development mode: mount Vite middleware for live SPA serving on port 3000
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    // Production mode (Render): serve built static frontend from /dist
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    } else {
      app.get('/', (_req, res) => {
        res.status(503).send('Frontend build not found. Run npm run build before npm start.');
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `[FairLock] Full-stack Web3 server listening on port ${PORT} (${isProduction ? 'production' : 'development'})`
    );
  });
}

startServer().catch((err) => {
  console.error('[FairLock] Failed to start server:', err);
  process.exit(1);
});
