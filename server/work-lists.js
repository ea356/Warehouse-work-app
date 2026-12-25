import { withTransaction } from './db.js';
import { recordHistory } from './history.js';
import { HttpError } from './http-error.js';
import { requireShipDate } from './order-rules.js';
import {
  EDITABLE_ORDER_STATUS, LIST_STATUS, ORDER_STATUS, ORDER_STATUS_LABELS, ORDER_STATUSES,
} from './statuses.js';
import { isId } from './validation.js';

const LIST_COLUMNS = `w.id, w.ship_date AS "shipDate", w.status, w.created_at AS "createdAt",
  (SELECT count(*)::int FROM work_list_items i WHERE i.work_list_id = w.id) AS total,
  (SELECT count(*)::int FROM work_list_items i WHERE i.work_list_id = w.id AND i.completed_at IS NOT NULL) AS completed`;
const listName = (id) => `作業リスト${id}`;
const statusEntries = (orders, from, to) => orders.map((order) => ({
  action: 'order.status', target: order.order_number, changes: { status: [from, to] },
}));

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
      action: 'worklist.create', target: listName(list.id), changes: { shipDate: [null, shipDate], count: [null, orders.length] },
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

async function lockList(client, id) {
  const { rows: [list] } = await client.query('SELECT id, status FROM work_lists WHERE id = $1 FOR UPDATE', [id]);
  if (!list) throw new HttpError(404, '作業リストが見つかりません。');
  return list;
}

function requireListStatus(list, status, message) {
  if (list.status !== status) throw new HttpError(409, message);
}

async function setListStatus(client, id, status) {
  await client.query('UPDATE work_lists SET status = $2 WHERE id = $1', [id, status]);
}

// リスト内のデータのステータスを from から to へ進める
async function moveOrders(client, actor, listId, from, to) {
  const { rows: orders } = await client.query(
    `UPDATE orders SET status = $3, version = version + 1, updated_at = now()
     WHERE status = $2 AND id IN (SELECT order_id FROM work_list_items WHERE work_list_id = $1)
     RETURNING order_number`,
    [listId, from, to],
  );
  await recordHistory(client, actor, statusEntries(orders, from, to));
}

export async function startWorkList(pool, actor, id) {
  await withTransaction(pool, async (client) => {
    requireListStatus(await lockList(client, id), LIST_STATUS.NOT_STARTED, 'この作業リストは、すでに作業が始まっています。');
    await setListStatus(client, id, LIST_STATUS.IN_PROGRESS);
    await moveOrders(client, actor, id, ORDER_STATUS.ORDERED, ORDER_STATUS.PICKING);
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
    await recordHistory(client, actor, [{ action: 'worklist.complete', target: item.order_number, changes: {} }]);
  });
}

export async function undoItem(pool, actor, listId, itemId) {
  await withTransaction(pool, async (client) => {
    const item = await lockItem(client, listId, itemId);
    if (!item.completed_at) throw new HttpError(409, 'この明細は、まだ完了していません。');
    await client.query('UPDATE work_list_items SET completed_by = NULL, completed_at = NULL WHERE id = $1', [itemId]);
    await recordHistory(client, actor, [{ action: 'worklist.undo', target: item.order_number, changes: {} }]);
  });
}

export async function shipWorkList(pool, actor, id) {
  await withTransaction(pool, async (client) => {
    requireListStatus(await lockList(client, id), LIST_STATUS.IN_PROGRESS, '作業中の作業リストではないため、操作できません。');
    const { rows: [{ remaining }] } = await client.query(
      'SELECT count(*)::int AS remaining FROM work_list_items WHERE work_list_id = $1 AND completed_at IS NULL', [id],
    );
    if (remaining > 0) throw new HttpError(409, `未完了の明細が${remaining}件あります。すべて完了してから進めてください。`);
    await setListStatus(client, id, LIST_STATUS.COMPLETED);
    await moveOrders(client, actor, id, ORDER_STATUS.PICKING, ORDER_STATUS.IN_TRANSIT);
  });
}

export async function deleteWorkList(pool, actor, id) {
  await withTransaction(pool, async (client) => {
    requireListStatus(await lockList(client, id), LIST_STATUS.NOT_STARTED, '作業が始まった作業リストは削除できません。');
    const { rowCount } = await client.query('DELETE FROM work_list_items WHERE work_list_id = $1', [id]);
    await client.query('DELETE FROM work_lists WHERE id = $1', [id]);
    await recordHistory(client, actor, [{ action: 'worklist.delete', target: listName(id), changes: { count: [rowCount, null] } }]);
  });
}

// 出荷データ画面からのステータス変更(管理者のみ)。進めるのは配送中→配送済だけ、戻すのは1段階ずつ
export async function changeOrderStatus(pool, actor, orderId, input) {
  const { status, version } = input ?? {};
  if (!ORDER_STATUSES.includes(status) || !isId(version)) throw new HttpError(400, '変更内容が正しくありません。');
  return withTransaction(pool, async (client) => {
    // 作業リストの操作と同じ順番(リスト → データ)で保護し、互いに待ち続けることを防ぐ
    const { rows: [ref] } = await client.query('SELECT work_list_id FROM work_list_items WHERE order_id = $1', [orderId]);
    if (ref) await lockList(client, ref.work_list_id);
    const { rows: [order] } = await client.query(
      'SELECT order_number, ship_date, status, version FROM orders WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [orderId],
    );
    if (!order) throw new HttpError(404, '出荷データが見つかりません。');
    if (order.version !== version) {
      throw new HttpError(409, '他の人が先に変更しました。最新の内容を確認して、もう一度操作してください。');
    }
    const step = ORDER_STATUSES.indexOf(status) - ORDER_STATUSES.indexOf(order.status);
    if (!(step === -1 || (step === 1 && status === ORDER_STATUS.DELIVERED))) {
      throw new HttpError(409, step === 1
        ? `「${ORDER_STATUS_LABELS[ORDER_STATUS.IN_TRANSIT]}」までは、作業リストから進めてください。`
        : 'ステータスは1段階ずつしか戻せません。');
    }
    const { rows: [item] } = await client.query(
      'SELECT id, work_list_id FROM work_list_items WHERE order_id = $1', [orderId],
    );
    if (status === ORDER_STATUS.ORDERED) {
      // 作業リストから外す。空になったリストは消す
      if (item) {
        await client.query('DELETE FROM work_list_items WHERE id = $1', [item.id]);
        await client.query(
          'DELETE FROM work_lists w WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM work_list_items WHERE work_list_id = w.id)',
          [item.work_list_id],
        );
      }
    } else if (status === ORDER_STATUS.PICKING) {
      // 明細を未完了に戻す。リストがなければ、その出荷日のリストを新しく作る
      if (item) {
        await client.query('UPDATE work_list_items SET completed_by = NULL, completed_at = NULL WHERE id = $1', [item.id]);
        await setListStatus(client, item.work_list_id, LIST_STATUS.IN_PROGRESS);
      } else {
        await client.query(
          `WITH list AS (INSERT INTO work_lists (ship_date, status, created_by) VALUES ($1, $2, $3) RETURNING id)
           INSERT INTO work_list_items (work_list_id, order_id) SELECT id, $4 FROM list`,
          [order.ship_date, LIST_STATUS.IN_PROGRESS, actor.id, orderId],
        );
      }
    }
    await client.query(
      'UPDATE orders SET status = $2, version = version + 1, updated_at = now() WHERE id = $1', [orderId, status],
    );
    await recordHistory(client, actor, statusEntries([order], order.status, status));
    return status;
  });
}
