import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createApp } from '../server/app.js';
import { startTestServer } from './helpers.js';

let app;
afterEach(async () => {
  await app?.close();
  app = null;
});

const expectedHeaders = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'same-origin',
};

test('画面とAPIのすべての応答に、セキュリティヘッダーが付く', async () => {
  app = await startTestServer();
  for (const path of ['/', '/login.html', '/js/common.js', '/api/health', '/api/auth/me', '/none']) {
    const res = await fetch(app.base + path);
    for (const [name, value] of Object.entries(expectedHeaders)) assert.equal(res.headers.get(name), value, `${path} ${name}`);
    const csp = res.headers.get('content-security-policy');
    assert.match(csp, /default-src 'self'/, path);
    assert.match(csp, /frame-ancestors 'none'/, path);
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/, path);
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('strict-transport-security'), null, '開発環境ではHSTSを付けない');
  }
});

test('画面のHTMLは、CSPで禁止される書き方(インラインのスクリプトやスタイル)を使っていない', async () => {
  const { readdir, readFile } = await import('node:fs/promises');
  const dir = new URL('../public/', import.meta.url);
  for (const file of (await readdir(dir)).filter((name) => name.endsWith('.html'))) {
    const html = await readFile(new URL(file, dir), 'utf8');
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/, `${file}: インラインのscript`);
    assert.doesNotMatch(html, /<style|\sstyle="|\son[a-z]+="/i, `${file}: インラインのstyleかイベント属性`);
    assert.doesNotMatch(html, /(src|href)="(https?:)?\/\//, `${file}: 外部ファイルの読み込み`);
  }
});

test('公開環境では、HTTPをHTTPSへ移し、HTTPSにはHSTSを付ける', async () => {
  app = await startTestServer({ production: true });
  const http = await fetch(`${app.base}/api/orders?q=1`, { headers: { 'X-Forwarded-Proto': 'http' }, redirect: 'manual' });
  assert.equal(http.status, 308);
  assert.equal(http.headers.get('location'), `https://${new URL(app.base).host}/api/orders?q=1`);
  const post = await fetch(`${app.base}/api/auth/login`, { method: 'POST', headers: { 'X-Forwarded-Proto': 'http' }, redirect: 'manual' });
  assert.equal(post.status, 308, 'POSTもHTTPのまま処理しない');
  const https = await fetch(`${app.base}/api/health`, { headers: { 'X-Forwarded-Proto': 'https' } });
  assert.equal(https.status, 200);
  assert.equal(https.headers.get('strict-transport-security'), 'max-age=31536000');
});

test('サーバーエラーの画面とログに、内部の情報を出さない', async () => {
  const secret = 'postgres://user:SECRET-PASSWORD@db.example.com/顧客名テスト';
  const failing = { query: async () => { throw Object.assign(new Error(secret), { code: 'ECONNREFUSED' }); } };
  const server = createApp({ pool: failing, sessionSecret: 'x'.repeat(64) }).listen(0, '127.0.0.1');
  await new Promise((resolve) => { server.once('listening', resolve); });
  const logs = [];
  const original = console.error;
  console.error = (...args) => logs.push(args.map(String).join(' '));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
    assert.equal(res.status, 500);
    const body = await res.text();
    assert.equal(body, JSON.stringify({ error: 'サーバーでエラーが発生しました。' }));
  } finally {
    console.error = original;
    server.close();
  }
  assert.deepEqual(logs, ['サーバーエラー: ECONNREFUSED']);
  assert.ok(logs.every((line) => !line.includes('SECRET') && !line.includes('顧客名')));
});

test('ログイン失敗や入力ミスでは、ログに何も出さない(パスワードやメールアドレスが残らない)', async () => {
  app = await startTestServer();
  const logs = [];
  const original = { error: console.error, log: console.log, warn: console.warn };
  for (const name of Object.keys(original)) console[name] = (...args) => logs.push(args.join(' '));
  try {
    const client = app.createClient();
    await client.request('POST', '/api/auth/login', { email: 'someone@example.com', password: 'my-secret-password' });
    await client.request('POST', '/api/auth/register', { name: '', email: 'x', password: 'short' });
    await fetch(`${app.base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"password":"my-secret' });
  } finally {
    Object.assign(console, original);
  }
  assert.deepEqual(logs, []);
});

test('DBの接続: PC内は暗号化なし、それ以外(Heroku)は暗号化あり', async () => {
  const { createPool } = await import('../server/db.js');
  const local = createPool('postgresql://localhost:5432/db');
  const remote = createPool('postgres://u:p@ec2-1-2-3-4.compute-1.amazonaws.com:5432/db');
  assert.equal(local.options.ssl, false);
  assert.deepEqual(remote.options.ssl, { rejectUnauthorized: false });
  await Promise.all([local.end(), remote.end()]);
});
