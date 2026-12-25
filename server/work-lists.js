import { withTransaction } from './db.js';
import { HISTORY_ACTION, recordHistory } from './history.js';
import { HttpError } from './http-error.js';
import { requireShipDate } from './order-rules.js';
import { EDITABLE_ORDER_STATUS, LIST_STATUS } from './statuses.js';
import { advanceWorkList, LIST_STEPS } from './status-flow.js';

const LIST_COLUMNS = `w.id, w.ship_date AS "shipDate", w.status, w.created_at AS "createdAt",
  (SELECT count(*)::int FROM work_list_items i WHERE i.work_list_id = w.id) AS total,
  (SELECT count(*)::int FROM work_list_items i WHERE i.work_list_id = w.id AND i.completed_at IS NOT NULL) AS completed`;
const listName = (id) => `作業リスト${id}`;

export async function listWorkLists(pool, query) {
  if (query.status !== undefined && !['open', 'done'].includes(query.status)) {
    throw new HttpError(400, '表示する作業リストの指定が正しくありません。');
  }
  // open: 未着手と作業中(出荷日の早い順)、done: 完了(出荷日の新しい順)
  const done = query.status === 'done';
  const { rows } = await pool.query(
    `SELECT ${LIST_COLUMNS} FROM work_lists w WHERE (w.status = $2) = $1
     ORDER BY w.ship_date ${done ? 'DESC' : 'ASC'}, w.id LIMIT 100`,
    [done, LIST_STATUS.COMPLETED],
  );
  return rows;
}

// 作業リストに入れられる「受注済」のデータを、出荷日ごとに数える
export async function listCandidates(pool) {
  const { rows } = await pool.query(
    `SELECT ship_date AS "shipDate", count(*)::int AS count FROM orders o
     WHERE status = $1 AND deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM work_list_items i WHERE i.order_id = o.id)
     GROUP BY ship_date ORDER BY ship_date`,
    [EDITABLE_ORDER_STATUS],
  );
  return rows;
}

export async function createWorkList(pool, actor, input) {
  const shipDate = requireShipDate(input?.shipDate);
  return withTransaction(pool, async (client) => {
    // 同時に作成しても、同じデータが2つのリストに入らないように順番に処理する
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('work_lists'))`);
    const { rows: orders } = await client.query(
      `SELECT id FROM orders o
       WHERE ship_date = $1 AND status = $2 AND deleted_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM work_list_items i WHERE i.order_id = o.id)
       ORDER BY id FOR UPDATE`,
      [shipDate, EDITABLE_ORDER_STATUS],
    );
    if (orders.length === 0) {
      throw new HttpError(409, 'この出荷日に、作業リストに入れられる「受注済」のデータはありません。');
    }
    const { rows: [list] } = await client.query(
      'INSERT INTO work_lists (ship_date, status, created_by) VALUES ($1, $2, $3) RETURNING id',
      [shipDate, LIST_STATUS.NOT_STARTED, actor.id],
    );
    await client.query(
      'INSERT INTO work_list_items (work_list_id, order_id) SELECT $1, unnest($2::int[])',
      [list.id, orders.map((order) => order.id)],
    );
    await recordHistory(client, actor, [{
      action: HISTORY_ACTION.WORKLIST_CREATE, target: listName(list.id), changes: { shipDate: [null, shipDate], count: [null, orders.length] },
    }]);
    return { id: list.id, count: orders.length };
  });
}

export async function getWorkList(pool, id) {
  const { rows: [list] } = await pool.query(
    `SELECT ${LIST_COLUMNS}, u.name AS "createdBy" FROM work_lists w LEFT JOIN users u ON u.id = w.created_by WHERE w.id = $1`,
    [id],
  );
  if (!list) throw new HttpError(404, '作業リストが見つかりません。');
  // 棚番号の順に並べ、倉庫を回る順番にする
  const { rows: items } = await pool.query(
    `SELECT i.id, o.order_number AS "orderNumber", p.shelf_code AS "shelfCode", o.product_code AS "productCode",
            o.product_name AS "productName", o.quantity, o.customer_name AS "customerName", o.prefecture,
            o.status, i.completed_at AS "completedAt", u.name AS "completedBy"
     FROM work_list_items i JOIN orders o ON o.id = i.order_id JOIN products p USING (product_code)
     LEFT JOIN users u ON u.id = i.completed_by
     WHERE i.work_list_id = $1 ORDER BY p.shelf_code, o.order_number`,
    [id],
  );
  const { rows: shortages } = await pool.query(
    `SELECT p.product_code AS "productCode", p.name, sum(o.quantity)::int AS quantity, p.stock_quantity AS stock
     FROM work_list_items i JOIN orders o ON o.id = i.order_id JOIN products p USING (product_code)
     WHERE i.work_list_id = $1 GROUP BY p.product_code HAVING sum(o.quantity) > p.stock_quantity
     ORDER BY p.shelf_code`,
    [id],
  );
  return { ...list, items, shortages };
}

export async function lockList(client, id) {
  const { rows: [list] } = await client.query('SELECT id, status FROM work_lists WHERE id = $1 FOR UPDATE', [id]);
  if (!list) throw new HttpError(404, '作業リストが見つかりません。');
  return list;
}

function requireListStatus(list, status, message) {
  if (list.status !== status) throw new HttpError(409, message);
}

export async function startWorkList(pool, actor, id) {
  await withTransaction(pool, async (client) => {
    requireListStatus(await lockList(client, id), LIST_STEPS.start.list.from, 'この作業リストは、すでに作業が始まっています。');
    await advanceWorkList(client, actor, id, LIST_STEPS.start);
  });
}

const normalizeCode = (value) => (typeof value === 'string' ? value.normalize('NFKC').trim().toUpperCase() : '');

async function lockItem(client, listId, itemId) {
  const list = await lockList(client, listId);
  requireListStatus(list, LIST_STATUS.IN_PROGRESS, '作業中の作業リストではないため、操作できません。');
  const { rows: [item] } = await client.query(
    `SELECT i.id, i.completed_at, o.order_number, o.product_code, o.quantity
     FROM work_list_items i JOIN orders o ON o.id = i.order_id
     WHERE i.id = $1 AND i.work_list_id = $2 FOR UPDATE OF i`,
    [itemId, listId],
  );
  if (!item) throw new HttpError(404, '明細が見つかりません。');
  return item;
}

// 製品番号と数量が、注文の内容と一致したときだけ完了にする
export async function completeItem(pool, actor, listId, itemId, input) {
  await withTransaction(pool, async (client) => {
    const item = await lockItem(client, listId, itemId);
    if (item.completed_at) throw new HttpError(409, 'この明細は、すでに完了しています。');
    if (normalizeCode(input?.productCode) !== item.product_code) {
      throw new HttpError(422, '製品番号が注文と一致しません。棚と製品を確認してください。');
    }
    if (input?.quantity !== item.quantity) {
      throw new HttpError(422, '数量が注文と一致しません。数え直してください。');
    }
    await client.query('UPDATE work_list_items SET completed_by = $2, completed_at = now() WHERE id = $1', [itemId, actor.id]);
    await recordHistory(client, actor, [{ action: HISTORY_ACTION.WORKLIST_COMPLETE, target: item.order_number, changes: {} }]);
  });
}

export async function undoItem(pool, actor, listId, itemId) {
  await withTransaction(pool, async (client) => {
    const item = await lockItem(client, listId, itemId);
    if (!item.completed_at) throw new HttpError(409, 'この明細は、まだ完了していません。');
    await client.query('UPDATE work_list_items SET completed_by = NULL, completed_at = NULL WHERE id = $1', [itemId]);
    await recordHistory(client, actor, [{ action: HISTORY_ACTION.WORKLIST_UNDO, target: item.order_number, changes: {} }]);
  });
}

export async function shipWorkList(pool, actor, id) {
  await withTransaction(pool, async (client) => {
    requireListStatus(await lockList(client, id), LIST_STEPS.ship.list.from, '作業中の作業リストではないため、操作できません。');
    const { rows: [{ remaining }] } = await client.query(
      'SELECT count(*)::int AS remaining FROM work_list_items WHERE work_list_id = $1 AND completed_at IS NULL', [id],
    );
    if (remaining > 0) throw new HttpError(409, `未完了の明細が${remaining}件あります。すべて完了してから進めてください。`);
    await advanceWorkList(client, actor, id, LIST_STEPS.ship);
  });
}

export async function deleteWorkList(pool, actor, id) {
  await withTransaction(pool, async (client) => {
    requireListStatus(await lockList(client, id), LIST_STATUS.NOT_STARTED, '作業が始まった作業リストは削除できません。');
    const { rowCount } = await client.query('DELETE FROM work_list_items WHERE work_list_id = $1', [id]);
    await client.query('DELETE FROM work_lists WHERE id = $1', [id]);
    await recordHistory(client, actor, [{ action: HISTORY_ACTION.WORKLIST_DELETE, target: listName(id), changes: { count: [rowCount, null] } }]);
  });
}
