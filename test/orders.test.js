import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, test } from 'node:test';
import { seedSampleData } from '../server/seed.js';
import { createAdmin } from '../server/users.js';
import { startTestServer } from './helpers.js';

const PASSWORD = 'correct-horse-12';
const INPUT = { shipDate: '2026-12-25', customerName: 'テスト商店', productCode: 'P001', quantity: 3, prefecture: '東京都' };
const HEADER = '注文番号,出荷日,顧客名,製品番号,製品名,注文数,納品先　都道府県,納品ステータス,販売単価,販売金額';
const ROW = ',2026/12/25,テスト商店,P005,消しゴム,2,東京都,受注済,90,180';

let app;
let admin;
beforeEach(async () => {
  app = await startTestServer();
  await seedSampleData(app.pool);
  await createAdmin(app.pool, { name: '管理者', email: 'admin@example.com', password: PASSWORD });
  admin = app.createClient();
  await admin.request('POST', '/api/auth/login', { email: 'admin@example.com', password: PASSWORD });
});
afterEach(() => app?.close());

const search = async (query = '') => (await admin.request('GET', `/api/orders?${new URLSearchParams(query)}`)).body;
const find = async (number) => (await search({ q: number })).orders[0];
const history = async () => (await admin.request('GET', '/api/history')).body.history;
const pick = ({ id, version }) => ({ id, version });

async function sendCsv(path, content, type = 'text/csv') {
  const res = await fetch(`${app.base}/api/orders/import${path}`, {
    method: 'POST', headers: { 'Content-Type': type, Cookie: admin.cookie }, body: content,
  });
  return { status: res.status, body: await res.json() };
}
const csv = (...rows) => [HEADER, ...rows].join('\n');

test('検索、絞り込み、ページ分け', async () => {
  const all = await search();
  assert.equal(all.total, 44);
  assert.equal(all.orders.length, 44);
  assert.equal((await search({ status: 'ordered' })).total, 19);
  assert.equal((await search({ from: '2026-12-07', to: '2026-12-07' })).total, 5);
  assert.equal((await search({ q: 'ord-000001' })).total, 1);
  assert.equal((await search({ q: '%' })).total, 0, '記号を特別扱いしない');
  assert.equal((await search({ q: "' OR 1=1 --" })).total, 0);
  assert.equal((await search({ page: '2' })).orders.length, 0);
  for (const query of ['page=0', 'page=1&page=2', 'from=2026-02-30', 'status=x', 'q=%00', 'q=a&q=b']) {
    assert.equal((await admin.request('GET', `/api/orders?${query}`)).status, 400, query);
  }
});

test('個別に登録すると、番号、単価、金額、ステータスをサーバーが決める', async () => {
  const res = await admin.request('POST', '/api/orders', {
    ...INPUT, orderNumber: 'ORD-999999', unitPrice: 1, amount: 1, status: 'delivered',
  });
  assert.equal(res.status, 201);
  const { order } = res.body;
  assert.equal(order.orderNumber, 'ORD-000045');
  assert.deepEqual([order.unitPrice, order.amount, order.status], [120, 360, 'ordered']);
  const [entry] = await history();
  assert.deepEqual([entry.userName, entry.action, entry.target], ['管理者', 'order.create', 'ORD-000045']);
});

test('誤った入力を拒否し、何も保存しない', async () => {
  for (const change of [
    { shipDate: '2026-02-30' }, { shipDate: '2026/12/25' }, { customerName: ' ' }, { customerName: 'a\u0000b' },
    { customerName: 'a'.repeat(101) }, { productCode: 'P999' }, { productCode: {} }, { quantity: 0 }, { quantity: 1.5 },
    { quantity: '3' }, { quantity: 10_000_000 }, { prefecture: '東京' },
  ]) {
    assert.equal((await admin.request('POST', '/api/orders', { ...INPUT, ...change })).status, 400, JSON.stringify(change));
  }
  assert.equal((await admin.request('POST', '/api/orders')).status, 400);
  assert.equal((await search()).total, 44);
  assert.equal((await history()).length, 0);
});

test('修正では登録時の単価を保ち、製品を変えたときだけ更新する', async () => {
  await app.pool.query(`UPDATE products SET unit_price = 999 WHERE product_code = 'P001'`);
  const before = await find('ORD-000031');
  const path = `/api/orders/${before.id}`;
  const same = await admin.request('PATCH', path, { ...before, quantity: 20 });
  assert.deepEqual([same.status, same.body.order.unitPrice, same.body.order.amount], [200, 120, 2400]);
  assert.deepEqual((await history())[0].changes, { quantity: [12, 20], amount: [1440, 2400] });

  const changed = await admin.request('PATCH', path, { ...same.body.order, productCode: 'P005' });
  assert.deepEqual([changed.body.order.productName, changed.body.order.unitPrice], ['消しゴム', 90]);
});

test('同時に修正した場合、後の人は上書きできない', async () => {
  const order = await find('ORD-000031');
  const results = await Promise.all([20, 30].map((quantity) =>
    admin.request('PATCH', `/api/orders/${order.id}`, { ...order, quantity })));
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409]);
  assert.equal((await admin.request('DELETE', `/api/orders/${order.id}?version=${order.version}`)).status, 409);
  assert.equal((await admin.request('DELETE', `/api/orders/${order.id}`)).status, 400);
});

test('削除すると一覧から消え、復元すると元に戻る', async () => {
  const order = await find('ORD-000031');
  assert.equal((await admin.request('DELETE', `/api/orders/${order.id}?version=${order.version}`)).status, 200);
  assert.equal((await search()).total, 43);
  const deleted = await search({ deleted: 'true' });
  assert.equal(deleted.total, 1);
  assert.equal((await admin.request('PATCH', `/api/orders/${order.id}`, deleted.orders[0])).status, 409);
  const restored = await admin.request('POST', '/api/orders/bulk-restore', { items: deleted.orders.map(pick) });
  assert.deepEqual(restored.body, { count: 1 });
  assert.deepEqual({ ...await find('ORD-000031'), version: 0 }, { ...order, version: 0 });
  assert.deepEqual((await history()).map(({ action }) => action), ['order.restore', 'order.delete']);
});

test('一括操作は、1件でも問題があれば全件を変更しない', async () => {
  const [a, b, working] = await Promise.all(['ORD-000031', 'ORD-000032', 'ORD-000021'].map(find));
  assert.equal(working.inWorkList, true);
  for (const items of [[pick(a), { id: b.id, version: 9 }], [pick(a), pick(working)], [pick(a), { id: 99999, version: 1 }]]) {
    assert.equal((await admin.request('POST', '/api/orders/bulk-delete', { items })).status, 409);
    assert.equal((await admin.request('POST', '/api/orders/bulk-update', { items, shipDate: '2027-01-05' })).status, 409);
  }
  for (const items of [undefined, [], [pick(a), pick(a)], [{ id: '1', version: 1 }], [null], Array(1001).fill(pick(a))]) {
    assert.equal((await admin.request('POST', '/api/orders/bulk-delete', { items })).status, 400);
  }
  assert.equal((await search()).total, 44);
  assert.equal((await history()).length, 0);

  const updated = await admin.request('POST', '/api/orders/bulk-update', { items: [a, b].map(pick), shipDate: '2027-01-05' });
  assert.deepEqual(updated.body, { count: 2 });
  assert.equal((await search({ from: '2027-01-05' })).total, 2);
  const items = (await search({ from: '2027-01-05' })).orders.map(pick);
  assert.deepEqual((await admin.request('POST', '/api/orders/bulk-delete', { items })).body, { count: 2 });
  assert.equal((await search()).total, 42);
});

test('CSVのプレビューは保存せず、取込で登録される', async () => {
  const content = csv(`ORD-000046${ROW}`, ROW, ROW.replace('テスト商店', '"テスト,本店"').replace('受注済', '出荷作業中'));
  const preview = await sendCsv('/preview', content);
  assert.deepEqual([preview.status, preview.body.total, preview.body.errorCount, preview.body.warningCount], [200, 3, 0, 1]);
  assert.match(preview.body.rows[1].warnings[0], /同じデータ/);
  assert.equal((await search()).total, 44);

  assert.deepEqual(await sendCsv('', content), { status: 201, body: { count: 3 } });
  const { orders } = await search({ q: 'テスト' });
  // 自動の番号は、ファイルで指定された ORD-000046 を避ける
  assert.deepEqual(orders.map((order) => order.orderNumber), ['ORD-000045', 'ORD-000046', 'ORD-000047']);
  assert.equal(orders[2].inWorkList, true, '出荷作業中には作業リストができる');
  assert.equal((await history()).filter(({ action }) => action === 'order.import').length, 3);
});

test('CSVに1行でも誤りがあれば、1件も取り込まない', async () => {
  const deleted = await find('ORD-000031');
  await admin.request('DELETE', `/api/orders/${deleted.id}?version=${deleted.version}`);
  const content = csv(ROW, `ORD-000001${ROW.replace('180', '181')}`, `ORD-000031${ROW}`, `ORD-000100${ROW}`, `ORD-000100${ROW}`, ROW.replace('180', '181'));
  const { body } = await sendCsv('/preview', content);
  assert.equal(body.errorCount, 4);
  assert.deepEqual(body.rows.map(({ line }) => line), [2, 3, 4, 5, 6, 7]);
  for (const [index, pattern] of [[1, /販売金額.*登録済み/], [2, /削除済み/], [4, /重複/], [5, /販売金額/]]) {
    assert.match(body.rows[index].errors.join(), pattern);
  }
  assert.equal((await sendCsv('', content)).status, 422);
  assert.equal((await search()).total, 43);
});

test('CSVの形式、行数、サイズの制限', async () => {
  for (const content of ['', HEADER, 'a,b\n1,2', csv('1,2'), csv('"')]) {
    assert.equal((await sendCsv('/preview', content)).status, 400);
  }
  assert.equal((await sendCsv('/preview', csv(ROW), 'text/plain')).status, 400);
  assert.equal((await sendCsv('/preview', csv(...Array(1001).fill(ROW)))).status, 400);
  assert.equal((await sendCsv('/preview', 'a'.repeat(1024 * 1024 + 1))).status, 413);
  assert.deepEqual((await sendCsv('', csv(...Array(1000).fill(ROW)))).body, { count: 1000 });
});

test('登録済みのサンプルCSVは、全行がエラーになる', async () => {
  const sample = await readFile(new URL('../data/出荷データ.csv', import.meta.url));
  assert.equal((await sendCsv('/preview', sample)).body.errorCount, 44);
});

test('未ログインとworkerは、出荷データのAPIを使えない', async () => {
  await app.createClient().request('POST', '/api/auth/register', { name: '作業者', email: 'w@example.com', password: PASSWORD });
  await app.pool.query(`UPDATE users SET status = 'active' WHERE email = 'w@example.com'`);
  const worker = app.createClient();
  await worker.request('POST', '/api/auth/login', { email: 'w@example.com', password: PASSWORD });
  for (const [client, expected] of [[app.createClient(), 401], [worker, 403]]) {
    for (const [method, path] of [
      ['GET', '/orders'], ['POST', '/orders'], ['PATCH', '/orders/1'], ['DELETE', '/orders/1?version=1'],
      ['POST', '/orders/bulk-update'], ['POST', '/orders/bulk-delete'], ['POST', '/orders/bulk-restore'],
      ['POST', '/orders/import/preview'], ['POST', '/orders/import'], ['GET', '/products'], ['GET', '/history'],
    ]) {
      assert.equal((await client.request(method, `/api${path}`)).status, expected, `${method} ${path}`);
    }
  }
});

test('他のサイトからの変更操作を拒否する', async () => {
  for (const headers of [{ 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }, { Origin: 'https://evil.example' }, { Origin: 'null' }]) {
    assert.equal((await admin.request('POST', '/api/orders', INPUT, headers)).status, 403, JSON.stringify(headers));
  }
  assert.equal((await search()).total, 44);
  assert.equal((await admin.request('POST', '/api/orders', INPUT, { Origin: app.base })).status, 201);
});

test('アカウントの変更も履歴に残る', async () => {
  await app.createClient().request('POST', '/api/auth/register', { name: '作業者', email: 'w@example.com', password: PASSWORD });
  const { body: { users } } = await admin.request('GET', '/api/users');
  await admin.request('PATCH', `/api/users/${users.find(({ status }) => status === 'pending').id}`, { status: 'active' });
  const [entry] = await history();
  assert.deepEqual([entry.action, entry.target, entry.changes], ['user.update', '作業者', { status: ['pending', 'active'] }]);
});
