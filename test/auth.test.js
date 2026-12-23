import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { createAdmin } from '../server/users.js';
import { startTestServer } from './helpers.js';

const PASSWORD = 'correct-horse-12';
const ADMIN = { name: '管理者', email: 'admin@example.com', password: PASSWORD };
const WORKER = { name: '作業者', email: 'worker@example.com', password: PASSWORD };

let app;
beforeEach(async () => {
  app = await startTestServer();
  await createAdmin(app.pool, ADMIN);
});
afterEach(() => app?.close());

async function login({ email, password }) {
  const client = app.createClient();
  const res = await client.request('POST', '/api/auth/login', { email, password });
  return { client, res };
}
const register = (input) => app.createClient().request('POST', '/api/auth/register', input);
const findId = async (email) =>
  (await app.pool.query('SELECT id FROM users WHERE email = $1', [email])).rows[0].id;

async function createActiveWorker() {
  await register(WORKER);
  await app.pool.query(`UPDATE users SET status = 'active' WHERE email = $1`, [WORKER.email]);
  return findId(WORKER.email);
}

test('登録 → 承認待ち → 承認 → ログイン → ログアウト', async () => {
  assert.equal((await register(WORKER)).status, 201);
  const pending = await login(WORKER);
  assert.equal(pending.res.status, 403);
  assert.match(pending.res.body.error, /承認待ち/);
  assert.equal((await pending.client.request('GET', '/api/auth/me')).status, 401);

  const { client: admin } = await login(ADMIN);
  const id = await findId(WORKER.email);
  assert.equal((await admin.request('PATCH', `/api/users/${id}`, { status: 'active' })).status, 200);

  const { client, res } = await login(WORKER);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.user, { id, name: '作業者', email: WORKER.email, role: 'worker' });
  const { cookie } = client;
  assert.equal((await client.request('POST', '/api/auth/logout')).status, 204);
  client.cookie = cookie;
  assert.equal((await client.request('GET', '/api/auth/me')).status, 401, '古いCookieは使えない');
});

test('登録時に権限や状態を指定しても無視される', async () => {
  await register({ ...WORKER, role: 'admin', status: 'active' });
  const { rows: [user] } = await app.pool.query('SELECT role, status, password_hash FROM users WHERE email = $1', [WORKER.email]);
  assert.equal(user.role, 'worker');
  assert.equal(user.status, 'pending');
  assert.match(user.password_hash, /^scrypt\$/);
  assert.ok(!user.password_hash.includes(PASSWORD));
});

test('登録内容の誤りを拒否する', async () => {
  for (const change of [{ name: ' ' }, { email: 'abc' }, { password: 'a'.repeat(11) }, { password: 'a'.repeat(129) }, { password: 123456789012 }]) {
    assert.equal((await register({ ...WORKER, ...change })).status, 400, JSON.stringify(change));
  }
  assert.equal((await register(undefined)).status, 400);
});

test('応答からアカウントの有無が分からず、既存のアカウントも上書きされない', async () => {
  const fresh = await register(WORKER);
  const existing = await register({ ...ADMIN, email: 'ADMIN@example.com', name: '別人', password: 'another-password' });
  assert.equal(existing.status, fresh.status);
  assert.deepEqual(existing.body, fresh.body);
  assert.equal((await login(ADMIN)).res.body.user.name, '管理者');

  const unknown = await login({ email: 'none@example.com', password: PASSWORD });
  const wrong = await login({ ...ADMIN, password: 'wrong-password' });
  const pendingWrong = await login({ ...WORKER, password: 'wrong-password' });
  assert.equal(unknown.res.status, 401);
  for (const { res } of [wrong, pendingWrong]) {
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, unknown.res.body);
  }
});

test('同時に試しても5回までに制限し、15分後に再びログインできる', async () => {
  const results = await Promise.all(Array.from({ length: 8 }, () => login({ ...ADMIN, password: 'wrong-password' })));
  const statuses = results.map(({ res }) => res.status).sort();
  assert.deepEqual(statuses, [401, 401, 401, 401, 401, 429, 429, 429]);
  assert.equal((await login({ ...ADMIN, email: 'Admin@Example.com' })).res.status, 429);

  await app.pool.query(`UPDATE login_attempts SET window_start = now() - interval '15 minutes'`);
  assert.equal((await login(ADMIN)).res.status, 200);
});

test('成功すると失敗回数が消える', async () => {
  for (let i = 0; i < 2; i += 1) {
    for (let j = 0; j < 4; j += 1) assert.equal((await login({ ...ADMIN, password: 'wrong-password' })).res.status, 401);
    assert.equal((await login(ADMIN)).res.status, 200);
  }
});

test('Cookieが保護され、ログインのたびにIDが変わる', async () => {
  const { client, res } = await login(ADMIN);
  assert.match(res.setCookie, /HttpOnly/);
  assert.match(res.setCookie, /SameSite=Lax/);
  const before = client.cookie;
  await client.request('POST', '/api/auth/login', ADMIN);
  assert.notEqual(client.cookie, before);
  client.cookie = before;
  assert.equal((await client.request('GET', '/api/auth/me')).status, 401);
});

test('公開環境では、HTTPSの場合だけSecure付きのCookieを送る', async () => {
  const production = await startTestServer({ production: true });
  try {
    await createAdmin(production.pool, ADMIN);
    const client = production.createClient();
    const http = await client.request('POST', '/api/auth/login', ADMIN, { 'X-Forwarded-Proto': 'http' });
    assert.equal(http.status, 308, 'HTTPのままではログインを処理せず、HTTPSへ移す');
    assert.equal(http.setCookie, undefined);
    const https = await client.request('POST', '/api/auth/login', ADMIN, { 'X-Forwarded-Proto': 'https' });
    assert.match(https.setCookie, /; Secure/);
  } finally {
    await production.close();
  }
});

test('操作を続けても、ログインから8時間で期限が切れる', async () => {
  const { client } = await login(ADMIN);
  const read = async () => (await app.pool.query('SELECT expire, extract(epoch FROM expire - now()::timestamp) / 3600 AS hours FROM session')).rows[0];
  const first = await read();
  assert.ok(Math.abs(Number(first.hours) - 8) < 0.01);
  await new Promise((resolve) => { setTimeout(resolve, 1100); });
  assert.equal((await client.request('GET', '/api/auth/me')).status, 200);
  assert.deepEqual((await read()).expire, first.expire);
  await app.pool.query(`UPDATE session SET expire = now() - interval '1 second'`);
  assert.equal((await client.request('GET', '/api/auth/me')).status, 401);
});

test('停止と権限変更が、ログイン中の利用者にすぐ反映される', async () => {
  const id = await createActiveWorker();
  const { client: admin } = await login(ADMIN);
  const { client: worker } = await login(WORKER);
  assert.equal((await worker.request('GET', '/api/users')).status, 403);

  await admin.request('PATCH', `/api/users/${id}`, { role: 'admin' });
  assert.equal((await worker.request('GET', '/api/users')).status, 200);
  await admin.request('PATCH', `/api/users/${id}`, { role: 'worker' });
  assert.equal((await worker.request('GET', '/api/users')).status, 403);

  await admin.request('PATCH', `/api/users/${id}`, { status: 'suspended' });
  assert.equal((await worker.request('GET', '/api/auth/me')).status, 401);
  assert.match((await login(WORKER)).res.body.error, /停止/);
  await admin.request('PATCH', `/api/users/${id}`, { status: 'active' });
  assert.equal((await worker.request('GET', '/api/auth/me')).status, 401, '停止前のログインは復活しない');
});

test('未ログインとworkerは、管理者用のAPIを使えない', async () => {
  await createActiveWorker();
  const adminId = await findId(ADMIN.email);
  const { client: worker } = await login(WORKER);
  for (const [client, expected] of [[app.createClient(), 401], [worker, 403]]) {
    assert.equal((await client.request('GET', '/api/users')).status, expected);
    assert.equal((await client.request('PATCH', `/api/users/${adminId}`, { status: 'suspended' })).status, expected);
  }
  assert.equal((await app.createClient().request('GET', '/api/none')).status, 401);
  assert.equal((await worker.request('GET', '/api/none')).status, 404);
});

test('アカウント一覧にパスワードの情報を含めない', async () => {
  const { client } = await login(ADMIN);
  const { body, headers } = await client.request('GET', '/api/users');
  assert.deepEqual(Object.keys(body.users[0]).sort(), ['createdAt', 'email', 'id', 'name', 'role', 'status']);
  assert.equal(headers.get('cache-control'), 'no-store');
});

test('最後の管理者は停止も降格もできない(同時操作でも1人残る)', async () => {
  const id = await findId(ADMIN.email);
  const { client } = await login(ADMIN);
  for (const change of [{ status: 'suspended' }, { role: 'worker' }]) {
    assert.equal((await client.request('PATCH', `/api/users/${id}`, change)).status, 409);
  }
  const second = { ...ADMIN, email: 'admin2@example.com' };
  await createAdmin(app.pool, second);
  const secondId = await findId(second.email);
  const results = await Promise.all([id, secondId].map((target) =>
    client.request('PATCH', `/api/users/${target}`, { role: 'worker' })));
  assert.equal(results.filter(({ status }) => status === 200).length, 1);
  const { rows: [row] } = await app.pool.query(`SELECT count(*)::int AS count FROM users WHERE role = 'admin' AND status = 'active'`);
  assert.equal(row.count, 1);
});

test('アカウント変更の誤った指定を拒否する', async () => {
  const { client } = await login(ADMIN);
  await register(WORKER);
  const id = await findId(WORKER.email);
  for (const change of [{}, { role: 'owner' }, { status: 'pending' }, { role: 'admin', status: 'active' }, { role: null }]) {
    assert.equal((await client.request('PATCH', `/api/users/${id}`, change)).status, 400, JSON.stringify(change));
  }
  assert.equal((await client.request('PATCH', `/api/users/${id}`, { role: 'admin' })).status, 409);
  assert.equal((await client.request('PATCH', '/api/users/abc', { role: 'admin' })).status, 400);
  assert.equal((await client.request('PATCH', '/api/users/999', { role: 'admin' })).status, 404);
});

test('パスワードの再設定で、古いパスワード、ログイン中の端末、試行制限が無効になる', async () => {
  const { resetPassword } = await import('../server/users.js');
  const { client } = await login(ADMIN);
  for (let i = 0; i < 5; i += 1) await login({ ...ADMIN, password: 'wrong-password' });
  assert.equal((await login(ADMIN)).res.status, 429);

  await assert.rejects(resetPassword(app.pool, ADMIN.email, 'short'), /12〜128文字/);
  await assert.rejects(resetPassword(app.pool, 'none@example.com', 'new-password-123'), /ありません/);
  await resetPassword(app.pool, ' Admin@Example.com ', 'new-password-123');
  assert.equal((await client.request('GET', '/api/auth/me')).status, 401);
  assert.equal((await login(ADMIN)).res.status, 401);
  assert.equal((await login({ ...ADMIN, password: 'new-password-123' })).res.status, 200);
});
