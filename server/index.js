import express from 'express';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import authRouter from './auth.js';
import boardsRouter from './boards.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();

app.use(express.json());

// API routes.
app.use('/api/auth', authRouter);
app.use('/api', boardsRouter);

// Serve the static frontend from /public.
app.use(express.static(join(__dirname, '..', 'public')));

const PORT = process.env.PORT || 3000;
// Bind to 0.0.0.0 so the server is reachable from other machines on the
// network (localhost would only accept connections from this PC). Override
// with HOST=127.0.0.1 to restrict back to local-only.
const HOST = process.env.HOST || '0.0.0.0';

app.listen(PORT, HOST, () => {
  console.log(`Task Tracker listening on ${HOST}:${PORT}`);
  // Print every LAN address colleagues can use, for convenience.
  import('os').then(({ networkInterfaces }) => {
    const nets = networkInterfaces();
    const urls = [];
    for (const iface of Object.values(nets).flat()) {
      if (iface && iface.family === 'IPv4' && !iface.internal) {
        urls.push(`  http://${iface.address}:${PORT}`);
      }
    }
    console.log('Reachable at:');
    console.log(`  http://localhost:${PORT}   (this PC)`);
    urls.forEach((u) => console.log(u + '   (colleagues on your network)'));
  });
});
