import { createApp } from './app.js';
import { createPool } from './db.js';

const pool = createPool(process.env.DATABASE_URL);
const port = Number(process.env.PORT) || 3000;
const production = process.env.NODE_ENV === 'production';
// 開発中は自分のPCからだけ接続できる
const host = production ? '0.0.0.0' : '127.0.0.1';

const app = createApp({ pool, sessionSecret: process.env.SESSION_SECRET, production });
const server = app.listen(port, host, (error) => {
  if (error) {
    console.error(`起動できませんでした: ${error.code}`);
    process.exit(1);
  }
  console.log(`起動しました: http://localhost:${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(() => pool.end()));
}
