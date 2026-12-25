import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { applySchema } from '../server/db.js';
import { seedSampleData } from '../server/seed.js';
import { createTestDb } from './helpers.js';

let db;
before(async () => { db = await createTestDb(); });
after(() => db?.close());

test('サンプルデータの件数がCSVと一致する', async () => {
  assert.deepEqual(await seedSampleData(db.pool), { products: 10, orders: 44, workLists: 3 });
  const { rows } = await db.pool.query('SELECT status, count(*)::int AS count FROM orders GROUP BY status');
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r.status, r.count])), {
    ordered: 19, picking: 5, in_transit: 6, delivered: 14,
  });
  const { rows: [first] } = await db.pool.query(`SELECT * FROM orders WHERE order_number = 'ORD-000001'`);
  assert.equal(first.ship_date, '2026-12-02');
  assert.equal(first.amount, '1200');
  const { rowCount } = await db.pool.query('SELECT 1 FROM work_list_items');
  assert.equal(rowCount, 5);
});

test('表の準備と取込を繰り返しても、データが変わらない', async () => {
  await applySchema(db.pool);
  assert.equal(await seedSampleData(db.pool), null);
  const { rows: [row] } = await db.pool.query('SELECT count(*)::int AS count FROM orders');
  assert.equal(row.count, 44);
});

test('次の注文番号はサンプルデータの続きになる', async () => {
  const { rows: [row] } = await db.pool.query(`SELECT nextval('order_number_seq')::int AS next`);
  assert.equal(row.next, 45);
});

test('同じオーダーを複数の作業リストに入れられない', async () => {
  await assert.rejects(
    db.pool.query('INSERT INTO work_list_items (work_list_id, order_id) SELECT work_list_id, order_id FROM work_list_items LIMIT 1'),
    { code: '23505' },
  );
});
