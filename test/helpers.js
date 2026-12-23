import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createApp } from '../server/app.js';
import { applySchema, createPool } from '../server/db.js';

// テスト専用DBの中に一時的な区画(スキーマ)を作り、終わったらその区画だけを消す
export async function createTestDb() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !new URL(url).pathname.endsWith('_test')) {
    throw new Error('TEST_DATABASE_URL には、名前の末尾が _test のDBを指定してください。');
  }
  const schema = `t_${randomBytes(6).toString('hex')}`;
  const pool = createPool(url, { options: `-c search_path=${schema}` });
  await pool.query(`CREATE SCHEMA ${schema}`);
  await applySchema(pool);
  return {
    pool,
    async close() {
      await pool.query(`DROP SCHEMA ${schema} CASCADE`);
      await pool.end();
    },
  };
}

export async function startTestServer(options = {}) {
  const db = await createTestDb();
  const server = createApp({ pool: db.pool, sessionSecret: 'x'.repeat(64), ...options }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  // Cookieを1つ持つ、簡易ブラウザ
  const createClient = () => {
    const client = {
      cookie: null,
      async request(method, path, body, headers = {}) {
        const res = await fetch(base + path, {
          method,
          headers: {
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            ...(client.cookie ? { Cookie: client.cookie } : {}),
            ...headers,
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          redirect: 'manual',
        });
        const setCookie = res.headers.getSetCookie()[0];
        if (setCookie) client.cookie = setCookie.split(';')[0];
        const text = await res.text();
        const isJson = res.headers.get('content-type')?.includes('application/json');
        return { status: res.status, body: text && isJson ? JSON.parse(text) : text || null, setCookie, headers: res.headers };
      },
    };
    return client;
  };
  return {
    pool: db.pool,
    base,
    createClient,
    async close() {
      server.closeAllConnections();
      server.close();
      await db.close();
    },
  };
}
