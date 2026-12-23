import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { seedSampleData } from '../server/seed.js';
import { createAdmin } from '../server/users.js';
import { startTestServer } from './helpers.js';

// 全APIの権限を一覧で確認する。新しいAPIを作ったら、ここにも追加する
const LOGIN = [
  ['GET', '/auth/me'], ['POST', '/auth/logout'], ['GET', '/dashboard'], ['GET', '/work-lists'],
  ['GET', '/work-lists/1'], ['POST', '/work-lists/1/start'], ['POST', '/work-lists/1/ship'],
  ['POST', '/work-lists/1/items/1/complete'], ['POST', '/work-lists/1/items/1/undo'],
];
const ADMIN = [
  ['GET', '/users'], ['PATCH', '/users/1'], ['GET', '/products'], ['GET', '/history'],
  ['GET', '/orders'], ['POST', '/orders'], ['PATCH', '/orders/1'], ['DELETE', '/orders/1?version=1'],
  ['POST', '/orders/1/status'], ['POST', '/orders/bulk-update'], ['POST', '/orders/bulk-delete'],
  ['POST', '/orders/bulk-restore'], ['POST', '/orders/import/preview'], ['POST', '/orders/import'],
  ['GET', '/work-lists/candidates'], ['POST', '/work-lists'], ['DELETE', '/work-lists/1'],
];
const PASSWORD = 'correct-horse-12';
let app;
const clients = {};

before(async () => {
  app = await startTestServer();
  await seedSampleData(app.pool);
  await createAdmin(app.pool, { name: '管理者', email: 'admin@example.com', password: PASSWORD });
  for (const name of ['worker', 'pending', 'suspended']) {
    await app.createClient().request('POST', '/api/auth/register', { name, email: `${name}@example.com`, password: PASSWORD });
  }
  await app.pool.query(`UPDATE users SET status = 'active' WHERE email <> 'pending@example.com'`);
  for (const name of ['admin', 'worker', 'suspended', 'pending']) {
    clients[name] = app.createClient();
    await clients[name].request('POST', '/api/auth/login', { email: `${name}@example.com`, password: PASSWORD });
  }
  // 停止の操作を通さず、DBで直接停止した場合も、ログイン中のセッションで使えないことを確かめる
  await app.pool.query(`UPDATE users SET status = 'suspended' WHERE email = 'suspended@example.com'`);
  clients.guest = app.createClient();
});
after(() => app?.close());

const call = (client, [method, path]) => client.request(method, `/api${path}`, method === 'GET' || method === 'DELETE' ? undefined : {});

test('未ログイン、承認待ち、停止中の利用者は、どのデータも取得できない', async () => {
  for (const name of ['guest', 'pending', 'suspended']) {
    for (const route of [...LOGIN, ...ADMIN, ['GET', '/none']]) {
      const res = await call(clients[name], route);
      assert.equal(res.status, 401, `${name} ${route.join(' ')}`);
      assert.deepEqual(Object.keys(res.body), ['error']);
    }
  }
});

test('作業者は、管理者用のAPIを直接呼んでも拒否される', async () => {
  for (const route of ADMIN) {
    assert.equal((await call(clients.worker, route)).status, 403, route.join(' '));
  }
  const { rows: [row] } = await app.pool.query('SELECT count(*)::int AS count FROM history');
  assert.equal(row.count, 0, '何も変更されていない');
});

test('作業者と管理者は、ログインが必要なAPIを使える(権限エラーにならない)', async () => {
  for (const name of ['worker', 'admin']) {
    for (const route of LOGIN.filter(([, path]) => path !== '/auth/logout')) {
      const { status } = await call(clients[name], route);
      assert.ok(![401, 403].includes(status), `${name} ${route.join(' ')}: ${status}`);
    }
  }
  for (const route of ADMIN) {
    const { status } = await call(clients.admin, route);
    assert.ok(![401, 403].includes(status), `admin ${route.join(' ')}: ${status}`);
  }
});

test('すべてのAPIの応答は、ブラウザに保存されない', async () => {
  for (const route of [['GET', '/health'], ...LOGIN.slice(0, 1), ...ADMIN.slice(0, 1)]) {
    const { headers } = await call(clients.admin, route);
    assert.equal(headers.get('cache-control'), 'no-store', route.join(' '));
  }
});
