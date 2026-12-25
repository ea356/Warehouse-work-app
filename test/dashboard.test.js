import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { seedSampleData } from '../server/seed.js';
import { createAdmin } from '../server/users.js';
import { startTestServer } from './helpers.js';

const PASSWORD = 'correct-horse-12';
let app;
let today;
let worker;

beforeEach(async () => {
  today = '2026-12-23';
  app = await startTestServer({ today: () => today });
  await seedSampleData(app.pool);
  await createAdmin(app.pool, { name: '管理者', email: 'admin@example.com', password: PASSWORD });
  await app.createClient().request('POST', '/api/auth/register', { name: '作業者', email: 'w@example.com', password: PASSWORD });
  await app.pool.query(`UPDATE users SET status = 'active'`);
  worker = app.createClient();
  await worker.request('POST', '/api/auth/login', { email: 'w@example.com', password: PASSWORD });
});
afterEach(() => app?.close());

const get = async (query = '') => (await worker.request('GET', `/api/dashboard${query}`)).body;

test('初期表示は、今日以降でデータのある3日分', async () => {
  const body = await get();
  assert.deepEqual([body.today, body.from, body.to, body.isDefaultRange], ['2026-12-23', '2026-12-23', '2026-12-25', true]);
  assert.deepEqual(body.days.map(({ date, total }) => [date, total]), [['2026-12-23', 3], ['2026-12-24', 1], ['2026-12-25', 1]]);
  assert.deepEqual(body.summary, { counts: { ordered: 5, picking: 0, in_transit: 0, delivered: 0 }, total: 5, shipped: 0 });
});

test('データのない日は飛ばし、残りが3日未満ならある分だけ', async () => {
  today = '2026-12-26';
  const body = await get();
  assert.deepEqual(body.days.map(({ date }) => date), ['2026-12-28', '2026-12-30', '2026-12-31']);
  assert.deepEqual([body.from, body.to], ['2026-12-26', '2026-12-31']);

  today = '2026-12-31';
  assert.deepEqual((await get()).days.map(({ date }) => date), ['2026-12-31']);
  today = '2027-01-05';
  const empty = await get();
  assert.deepEqual([empty.from, empty.to, empty.days, empty.summary.total, empty.summary.shipped], ['2027-01-05', '2027-01-05', [], 0, 0]);
});

test('期間を指定すると、ステータス別の件数と出荷済みの件数がCSVと一致する', async () => {
  const body = await get('?from=2026-12-01&to=2026-12-31');
  assert.equal(body.isDefaultRange, false);
  assert.deepEqual(body.summary, { counts: { ordered: 19, picking: 5, in_transit: 6, delivered: 14 }, total: 44, shipped: 20 });
  assert.equal(body.days.length, 18);
  const day = body.days.find(({ date }) => date === '2026-12-14');
  assert.deepEqual([day.counts.in_transit, day.total, day.shipped], [5, 5, 5]);
});

test('削除したデータは数えない', async () => {
  await app.pool.query(`UPDATE orders SET deleted_at = now() WHERE order_number IN ('ORD-000031', 'ORD-000001')`);
  assert.equal((await get()).summary.total, 4);
  assert.equal((await get('?from=2026-12-01&to=2026-12-31')).summary.total, 42);
});

test('期限切れは期間に関係なく、出荷日を過ぎた未出荷のデータを数える', async () => {
  for (const query of ['', '?from=2027-01-01&to=2027-01-31']) {
    const { overdue } = await get(query);
    assert.equal(overdue.count, 10);
    assert.deepEqual(overdue.orders[0], {
      orderNumber: 'ORD-000021', shipDate: '2026-12-16', customerName: '株式会社オフィスリンク',
      productName: '蛍光ペン（ピンク）', quantity: 30, status: 'picking',
    });
  }
  await app.pool.query(`INSERT INTO orders (order_number, ship_date, customer_name, product_code, product_name, quantity, prefecture, unit_price)
    SELECT 'ORD-' || lpad(n::text, 6, '0'), '2026-12-01', '追加', 'P001', '油性ボールペン（黒）', 1, '東京都', 120 FROM generate_series(100, 129) n`);
  const { overdue } = await get();
  assert.deepEqual([overdue.count, overdue.orders.length], [40, 20]);
});

test('製品ごとに未出荷の数量を合計し、在庫不足を判定する', async () => {
  await app.pool.query(`UPDATE products SET stock_quantity = 30 WHERE product_code = 'P003'`);
  const { products } = await get();
  assert.deepEqual(products.find(({ productCode }) => productCode === 'P003'), { productCode: 'P003', name: 'シャープペンシル', shelfCode: 'A003', quantity: 20, stock: 30, shortage: 0 });
  await app.pool.query(`UPDATE products SET stock_quantity = 15 WHERE product_code = 'P003'`);
  const after = await get('?from=2026-12-01&to=2026-12-31');
  assert.deepEqual(after.products[0], { productCode: 'P003', name: 'シャープペンシル', shelfCode: 'A003', quantity: 28, stock: 15, shortage: 13 });
  assert.equal(after.products.length, 10);
  assert.ok(after.products.slice(1).every(({ shortage }) => shortage === 0));
});

test('期間の誤った指定を拒否する', async () => {
  for (const query of ['?from=2026-12-01', '?to=2026-12-01', '?from=2026-12-31&to=2026-12-01',
    '?from=2026-02-30&to=2026-03-01', '?from=2026-01-01&to=2027-01-02', '?from=a&to=b', '?from=2026-12-01&from=2026-12-02&to=2026-12-31']) {
    assert.equal((await worker.request('GET', `/api/dashboard${query}`)).status, 400, query);
  }
  assert.equal((await worker.request('GET', '/api/dashboard?from=2026-01-01&to=2027-01-01')).status, 200, '366日間');
});

test('ログインしていないと見られない', async () => {
  assert.equal((await app.createClient().request('GET', '/api/dashboard')).status, 401);
});
