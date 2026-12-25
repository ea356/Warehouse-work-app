import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { seedSampleData } from '../server/seed.js';
import { createAdmin } from '../server/users.js';
import { startTestServer } from './helpers.js';

const PASSWORD = 'correct-horse-12';
let app;
let admin;
let worker;

beforeEach(async () => {
  app = await startTestServer();
  await seedSampleData(app.pool);
  await createAdmin(app.pool, { name: '管理者', email: 'admin@example.com', password: PASSWORD });
  await app.createClient().request('POST', '/api/auth/register', { name: '作業者', email: 'w@example.com', password: PASSWORD });
  await app.pool.query(`UPDATE users SET status = 'active'`);
  admin = app.createClient();
  worker = app.createClient();
  await admin.request('POST', '/api/auth/login', { email: 'admin@example.com', password: PASSWORD });
  await worker.request('POST', '/api/auth/login', { email: 'w@example.com', password: PASSWORD });
});
afterEach(() => app?.close());

const order = async (number) => (await admin.request('GET', `/api/orders?q=${number}`)).body.orders[0];
const detail = async (id, client = worker) => (await client.request('GET', `/api/work-lists/${id}`)).body.workList;
const history = async () => (await admin.request('GET', '/api/history')).body.history;
const complete = (id, item, client = worker) =>
  client.request('POST', `/api/work-lists/${id}/items/${item.id}/complete`, { productCode: item.productCode, quantity: item.quantity });
const create = (shipDate) => admin.request('POST', '/api/work-lists', { shipDate });

test('作成 → 開始 → 照合 → 配送中 → 配送済 の流れ', async () => {
  const { body: { candidates } } = await admin.request('GET', '/api/work-lists/candidates');
  assert.deepEqual(candidates[0], { shipDate: '2026-12-21', count: 5 });

  const created = await create('2026-12-21');
  assert.deepEqual([created.status, created.body.count], [201, 5]);
  const { id } = created.body;
  assert.equal((await create('2026-12-21')).status, 409, '同じデータは2つ目のリストに入らない');

  let list = await detail(id);
  assert.deepEqual([list.status, list.total, list.completed, list.createdBy], ['not_started', 5, 0, '管理者']);
  assert.deepEqual(list.items.map((item) => item.shelfCode), ['A001', 'A003', 'A004', 'A006', 'A009'], '棚番号の順');
  assert.equal((await complete(id, list.items[0])).status, 409, '開始前は照合できない');
  assert.equal((await worker.request('POST', `/api/work-lists/${id}/ship`)).status, 409);

  assert.equal((await worker.request('POST', `/api/work-lists/${id}/start`)).status, 204);
  assert.equal((await worker.request('POST', `/api/work-lists/${id}/start`)).status, 409);
  list = await detail(id);
  assert.ok(list.items.every((item) => item.status === 'picking'));

  for (const item of list.items.slice(0, 4)) assert.equal((await complete(id, item)).status, 204);
  assert.match((await worker.request('POST', `/api/work-lists/${id}/ship`)).body.error, /未完了の明細が1件/);
  assert.equal((await complete(id, list.items[4])).status, 204);
  assert.equal((await complete(id, list.items[4])).status, 409, '二重に完了できない');
  list = await detail(id);
  assert.deepEqual([list.completed, list.items[0].completedBy], [5, '作業者']);

  assert.equal((await worker.request('POST', `/api/work-lists/${id}/ship`)).status, 204);
  list = await detail(id);
  assert.equal(list.status, 'completed');
  assert.ok(list.items.every((item) => item.status === 'in_transit'));
  assert.deepEqual((await worker.request('GET', '/api/work-lists?status=done')).body.workLists.map((w) => w.id), [id]);

  const shipped = await order(list.items[0].orderNumber);
  const delivered = await admin.request('POST', `/api/orders/${shipped.id}/status`, { status: 'delivered', version: shipped.version });
  assert.deepEqual(delivered.body, { status: 'delivered' });
  const actions = (await history()).map((entry) => entry.action);
  assert.deepEqual(actions.slice(0, 2), ['order.status', 'order.status']);
  assert.equal(actions.filter((action) => action === 'worklist.complete').length, 5);
});

test('照合で製品番号か数量が違えば完了にしない(全角・小文字は同じとみなす)', async () => {
  const [seeded] = (await worker.request('GET', '/api/work-lists')).body.workLists;
  const { items } = await detail(seeded.id);
  const item = items[0];
  const send = (body) => worker.request('POST', `/api/work-lists/${seeded.id}/items/${item.id}/complete`, body);
  for (const body of [
    { productCode: 'P999', quantity: item.quantity }, { productCode: item.productCode, quantity: item.quantity + 1 },
    { productCode: item.productCode, quantity: String(item.quantity) }, { productCode: item.productCode }, {},
  ]) {
    assert.equal((await send(body)).status, 422, JSON.stringify(body));
  }
  assert.equal((await detail(seeded.id)).completed, 0);
  const wide = item.productCode.toLowerCase().replace(/[0-9a-z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xFEE0));
  assert.equal((await send({ productCode: ` ${wide} `, quantity: item.quantity })).status, 204);

  assert.equal((await worker.request('POST', `/api/work-lists/${seeded.id}/items/${item.id}/undo`)).status, 204);
  assert.equal((await worker.request('POST', `/api/work-lists/${seeded.id}/items/${item.id}/undo`)).status, 409);
  assert.equal((await detail(seeded.id)).completed, 0);
  const other = (await worker.request('GET', '/api/work-lists')).body.workLists[1];
  assert.equal((await worker.request('POST', `/api/work-lists/${other.id}/items/${item.id}/complete`, { productCode: item.productCode, quantity: item.quantity })).status, 404);
});

test('在庫不足を警告する', async () => {
  await app.pool.query(`UPDATE products SET stock_quantity = 10 WHERE product_code = 'P004'`);
  const { body: { id } } = await create('2026-12-21');
  assert.deepEqual((await detail(id)).shortages, [{ productCode: 'P004', name: 'シャープペンシル替芯', quantity: 20, stock: 10 }]);
});

test('作業開始前のリストだけ削除でき、データは受注済のまま戻る', async () => {
  const { body: { id } } = await create('2026-12-21');
  assert.equal((await worker.request('DELETE', `/api/work-lists/${id}`)).status, 403);
  assert.equal((await admin.request('DELETE', `/api/work-lists/${id}`)).status, 204);
  assert.equal((await admin.request('GET', `/api/work-lists/${id}`)).status, 404);
  assert.equal((await order('ORD-000026')).inWorkList, false);

  const [seeded] = (await worker.request('GET', '/api/work-lists')).body.workLists;
  assert.equal((await admin.request('DELETE', `/api/work-lists/${seeded.id}`)).status, 409);
});

test('同時に作成しても、データは1つのリストにしか入らない', async () => {
  const results = await Promise.all([create('2026-12-21'), create('2026-12-21'), create('2026-12-21')]);
  assert.deepEqual(results.map((res) => res.status).sort(), [201, 409, 409]);
});

test('作業リストに入れたデータと、受注済以外のデータは修正・削除できない', async () => {
  const { body: { id } } = await create('2026-12-21');
  const listed = await order('ORD-000026');
  assert.equal((await admin.request('PATCH', `/api/orders/${listed.id}`, listed)).status, 409);
  await admin.request('DELETE', `/api/work-lists/${id}`);

  for (const number of ['ORD-000001', 'ORD-000015']) { // 配送済、配送中
    const fixed = await order(number);
    const patch = await admin.request('PATCH', `/api/orders/${fixed.id}`, fixed);
    assert.match(patch.body.error, /受注済/);
    assert.equal((await admin.request('DELETE', `/api/orders/${fixed.id}?version=${fixed.version}`)).status, 409);
    assert.equal((await admin.request('POST', '/api/orders/bulk-update', { items: [{ id: fixed.id, version: fixed.version }], shipDate: '2027-01-01' })).status, 409);
  }
  const free = await order('ORD-000026');
  assert.equal((await admin.request('PATCH', `/api/orders/${free.id}`, { ...free, quantity: 1 })).status, 200);
});

test('出荷データ画面から進められるのは配送中→配送済だけ', async () => {
  const cases = [['ORD-000026', 'picking'], ['ORD-000026', 'in_transit'], ['ORD-000021', 'in_transit'], ['ORD-000015', 'ordered'], ['ORD-000001', 'ordered']];
  for (const [number, status] of cases) {
    const target = await order(number);
    assert.equal((await admin.request('POST', `/api/orders/${target.id}/status`, { status, version: target.version })).status, 409, `${number} → ${status}`);
  }
  const target = await order('ORD-000015');
  for (const body of [{ status: '出荷済', version: target.version }, { status: 'delivered' }, {}]) {
    assert.equal((await admin.request('POST', `/api/orders/${target.id}/status`, body)).status, 400);
  }
  assert.equal((await admin.request('POST', `/api/orders/${target.id}/status`, { status: 'delivered', version: target.version + 1 })).status, 409);
  assert.equal((await worker.request('POST', `/api/orders/${target.id}/status`, { status: 'delivered', version: target.version })).status, 403);
});

test('管理者は1段階ずつ戻せて、作業リストも合わせて変わる', async () => {
  // 出荷作業中 → 受注済: リストから外れる。最後の1件なら、リストも消える
  const lists = (await worker.request('GET', '/api/work-lists')).body.workLists;
  const single = lists.find((list) => list.total === 1);
  const [item] = (await detail(single.id)).items;
  let target = await order(item.orderNumber);
  assert.equal((await admin.request('POST', `/api/orders/${target.id}/status`, { status: 'ordered', version: target.version })).status, 200);
  assert.equal((await admin.request('GET', `/api/work-lists/${single.id}`)).status, 404);
  target = await order(item.orderNumber);
  assert.deepEqual([target.status, target.inWorkList], ['ordered', false]);
  assert.equal((await admin.request('PATCH', `/api/orders/${target.id}`, { ...target, quantity: 2 })).status, 200);

  // 配送中 → 出荷作業中: 作業リストのないデータには、新しいリストができる
  target = await order('ORD-000015');
  await admin.request('POST', `/api/orders/${target.id}/status`, { status: 'picking', version: target.version });
  target = await order('ORD-000015');
  assert.deepEqual([target.status, target.inWorkList], ['picking', true]);
  const reopened = (await worker.request('GET', '/api/work-lists')).body.workLists.find((list) => list.shipDate === '2026-12-11');
  assert.deepEqual([reopened.status, reopened.total], ['in_progress', 1]);

  // 完了したリストのデータを戻すと、明細は未完了、リストは作業中に戻る
  const { body: { id } } = await create('2026-12-23');
  await worker.request('POST', `/api/work-lists/${id}/start`);
  for (const each of (await detail(id)).items) await complete(id, each);
  await worker.request('POST', `/api/work-lists/${id}/ship`);
  const shipped = await order((await detail(id)).items[0].orderNumber);
  await admin.request('POST', `/api/orders/${shipped.id}/status`, { status: 'picking', version: shipped.version });
  const back = await detail(id);
  assert.deepEqual([back.status, back.completed, back.items.filter((each) => each.status === 'picking').length], ['in_progress', 2, 1]);
  assert.equal((await worker.request('POST', `/api/orders/${shipped.id}/status`, { status: 'ordered', version: shipped.version + 1 })).status, 403);
});

test('権限: 作業者は作成と削除ができず、未ログインは何もできない', async () => {
  assert.equal((await worker.request('POST', '/api/work-lists', { shipDate: '2026-12-21' })).status, 403);
  assert.equal((await worker.request('GET', '/api/work-lists/candidates')).status, 403);
  const guest = app.createClient();
  for (const [method, path] of [['GET', '/work-lists'], ['GET', '/work-lists/1'], ['POST', '/work-lists/1/start'],
    ['POST', '/work-lists/1/ship'], ['POST', '/work-lists/1/items/1/complete'], ['POST', '/work-lists/1/items/1/undo']]) {
    assert.equal((await guest.request(method, `/api${path}`)).status, 401, path);
  }
  for (const body of [{}, { shipDate: '2026/12/21' }, { shipDate: '2026-02-30' }]) {
    assert.equal((await admin.request('POST', '/api/work-lists', body)).status, 400);
  }
  assert.equal((await create('2026-12-01')).status, 409, '対象がない日');
  assert.equal((await worker.request('GET', '/api/work-lists?status=x')).status, 400);
  assert.equal((await worker.request('GET', '/api/work-lists/abc')).status, 400);
});
