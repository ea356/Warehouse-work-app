import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createApp } from '../server/app.js';
import { startTestServer } from './helpers.js';

let app;
before(async () => { app = await startTestServer(); });
after(() => app?.close());

test('サーバーとDBがつながっている', async () => {
  const res = await app.createClient().request('GET', '/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { status: 'ok' });
});

test('壊れたJSONは、内部情報を含まないエラーを返す', async () => {
  const res = await fetch(`${app.base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{',
  });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'リクエストの内容が正しくありません。' });
});

test('公開フォルダの外にあるファイルは取得できない', async () => {
  for (const path of ['/.env', '/package.json', '/data/出荷データ.csv', '/%2e%2e/.env']) {
    assert.equal((await fetch(app.base + path)).status, 404, path);
  }
});

test('セッション用の秘密鍵がない、または短い場合は起動しない', () => {
  for (const sessionSecret of [undefined, '', 'short']) {
    assert.throws(() => createApp({ pool: app.pool, sessionSecret }), /SESSION_SECRET/);
  }
});
