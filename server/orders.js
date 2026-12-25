import { withTransaction } from './db.js';
import { diff, HISTORY_ACTION, recordHistory } from './history.js';
import { HttpError } from './http-error.js';
import { checkOrderInput, parseIsoDate, requireShipDate } from './order-rules.js';
import {
  EDITABLE_ORDER_STATUS, LIST_STATUS, ORDER_STATUS, ORDER_STATUS_LABELS, ORDER_STATUSES,
} from './statuses.js';
import { checkOrderStatusChange, followOrderRevert, recordStatusChanges } from './status-flow.js';
import { isId, parsePage } from './validation.js';
import { lockList } from './work-lists.js';

const PAGE_SIZE = 50;
const MAX_BULK = 1000;
const FIELDS = [
  'shipDate', 'customerName', 'productCode', 'productName', 'quantity',
  'prefecture', 'status', 'unitPrice', 'amount',
];
const COLUMNS = `o.id, o.order_number AS "orderNumber", o.ship_date AS "shipDate",
  o.customer_name AS "customerName", o.product_code AS "productCode", o.product_name AS "productName",
  o.quantity, o.prefecture, o.status, o.unit_price AS "unitPrice", o.amount::float8 AS amount, o.version`;

export async function listProducts(pool) {
  const { rows } = await pool.query(
    `SELECT product_code AS "productCode", name, unit_price AS "unitPrice",
            stock_quantity AS "stockQuantity", shelf_code AS "shelfCode"
     FROM products ORDER BY product_code`,
  );
  return rows;
}

export async function searchOrders(pool, query) {
  const page = parsePage(query.page);
  const conditions = [query.deleted === 'true' ? 'o.deleted_at IS NOT NULL' : 'o.deleted_at IS NULL'];
  const params = [];
  const add = (value, condition) => {
    params.push(value);
    conditions.push(condition(`$${params.length}`));
  };
  for (const [name, operator] of [['from', '>='], ['to', '<=']]) {
    if (query[name]) {
      const date = parseIsoDate(query[name]);
      if (!date) throw new HttpError(400, '出荷日の指定が正しくありません。');
      add(date, (p) => `o.ship_date ${operator} ${p}`);
    }
  }
  if (query.status) {
    if (!ORDER_STATUSES.includes(query.status)) throw new HttpError(400, 'ステータスの指定が正しくありません。');
    add(query.status, (p) => `o.status = ${p}`);
  }
  if (query.q) {
    if (typeof query.q !== 'string' || query.q.length > 100 || /\p{Cc}/u.test(query.q)) {
      throw new HttpError(400, '検索の文字が正しくありません。');
    }
    add(query.q.trim(), (p) => `strpos(lower(concat_ws(' ', o.order_number, o.customer_name,
      o.product_code, o.product_name)), lower(${p})) > 0`);
  }
  const where = conditions.join(' AND ');
  const { rows: [{ total }] } = await pool.query(`SELECT count(*)::int AS total FROM orders o WHERE ${where}`, params);
  const { rows } = await pool.query(
    `SELECT ${COLUMNS}, EXISTS (SELECT 1 FROM work_list_items i WHERE i.order_id = o.id) AS "inWorkList"
     FROM orders o WHERE ${where} ORDER BY o.ship_date, o.order_number
     LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`,
    params,
  );
  return { orders: rows, total, page, pageSize: PAGE_SIZE };
}

// 注文番号が空のオーダーに、使われていない続きの番号を付ける
async function assignOrderNumbers(client, orders) {
  const used = new Set(orders.map((order) => order.orderNumber));
  const needed = orders.filter((order) => !order.orderNumber).length;
  const numbers = [];
  while (numbers.length < needed) {
    const { rows } = await client.query(
      `SELECT 'ORD-' || lpad(nextval('order_number_seq')::text, 6, '0') AS number FROM generate_series(1, $1)`,
      [needed - numbers.length],
    );
    const candidates = rows.map((row) => row.number);
    const { rows: taken } = await client.query(
      'SELECT order_number FROM orders WHERE order_number = ANY($1)', [candidates],
    );
    for (const row of taken) used.add(row.order_number);
    numbers.push(...candidates.filter((number) => !used.has(number)));
  }
  return orders.map((order) => (order.orderNumber ? order : { ...order, orderNumber: numbers.shift() }));
}

// 登録した順に返す。「出荷作業中」のオーダーには、出荷日ごとの作業リストも作る(作業リストとの連動。status-flow.js も参照)
export async function insertOrders(client, orders) {
  const numbered = await assignOrderNumbers(client, orders);
  const { rows } = await client.query(
    `INSERT INTO orders AS o (order_number, ship_date, customer_name, product_code, product_name,
                              quantity, prefecture, status, unit_price)
     SELECT r."orderNumber", r."shipDate", r."customerName", r."productCode", r."productName",
            r.quantity, r.prefecture, r.status, r."unitPrice"
     FROM jsonb_to_recordset($1::jsonb) AS r (
       "orderNumber" text, "shipDate" date, "customerName" text, "productCode" text, "productName" text,
       quantity integer, prefecture text, status text, "unitPrice" integer)
     ON CONFLICT (order_number) DO NOTHING
     RETURNING ${COLUMNS}`,
    [JSON.stringify(numbered)],
  );
  if (rows.length !== orders.length) {
    throw new HttpError(409, '注文番号が、他の人の登録と重複しました。もう一度お試しください。');
  }
  const working = rows.filter((order) => order.status === ORDER_STATUS.PICKING).map((order) => order.id);
  if (working.length > 0) {
    await client.query(
      `WITH lists AS (
         INSERT INTO work_lists (ship_date, status)
         SELECT DISTINCT ship_date, $2::text FROM orders WHERE id = ANY($1) ORDER BY ship_date
         RETURNING id, ship_date)
       INSERT INTO work_list_items (work_list_id, order_id)
       SELECT lists.id, o.id FROM orders o JOIN lists USING (ship_date) WHERE o.id = ANY($1) ORDER BY o.id`,
      [working, LIST_STATUS.IN_PROGRESS],
    );
  }
  const byNumber = new Map(rows.map((order) => [order.orderNumber, order]));
  return numbered.map((order) => byNumber.get(order.orderNumber));
}

export const creationEntries = (action, orders) =>
  orders.map((order) => ({ action, target: order.orderNumber, changes: diff(null, order, FIELDS) }));

async function findProduct(client, productCode) {
  const { rows: [product] } = await client.query(
    'SELECT name, unit_price AS "unitPrice" FROM products WHERE product_code = $1', [productCode],
  );
  if (!product) throw new HttpError(400, '製品番号が製品マスタにありません。');
  return product;
}

export async function createOrder(pool, actor, input) {
  const order = checkOrderInput(input);
  return withTransaction(pool, async (client) => {
    const product = await findProduct(client, order.productCode);
    const created = await insertOrders(client, [
      { ...order, productName: product.name, unitPrice: product.unitPrice, status: ORDER_STATUS.ORDERED },
    ]);
    await recordHistory(client, actor, creationEntries(HISTORY_ACTION.ORDER_CREATE, created));
    return created[0];
  });
}

function checkItems(items) {
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_BULK
    || !items.every((item) => isId(item?.id) && isId(item?.version))
    || new Set(items.map((item) => item.id)).size !== items.length) {
    throw new HttpError(400, `対象のデータを1〜${MAX_BULK}件選択してください。`);
  }
}

// 対象を他の操作から保護し、画面で見ていた内容から変わっていないことを確認する
async function lockOrders(client, items, { deleted = false } = {}) {
  checkItems(items);
  const ids = items.map((item) => item.id);
  const { rows } = await client.query(
    `SELECT ${COLUMNS}, o.deleted_at IS NOT NULL AS deleted FROM orders o
     WHERE o.id = ANY($1) ORDER BY o.id FOR UPDATE`,
    [ids],
  );
  const orders = new Map(rows.map((order) => [order.id, order]));
  if (!items.every(({ id, version }) => orders.get(id)?.version === version && orders.get(id).deleted === deleted)) {
    throw new HttpError(409, '他の人が先に変更したデータがあります。最新の内容を確認して、もう一度操作してください。');
  }
  // 出荷の作業が始まったデータは固定する(削除済みの復元は、元のステータスのまま戻す)
  const fixed = rows.filter((order) => !deleted && order.status !== EDITABLE_ORDER_STATUS);
  if (fixed.length > 0) {
    throw new HttpError(409, `「${ORDER_STATUS_LABELS[EDITABLE_ORDER_STATUS]}」以外のデータは変更できません: ${fixed.map((order) => order.orderNumber).join('、')}`);
  }
  // ロックを取った後に調べるので、直前に作業リストへ入ったものも検出できる
  const { rows: [working] } = await client.query(
    `SELECT string_agg(o.order_number, '、' ORDER BY o.id) AS numbers
     FROM work_list_items i JOIN orders o ON o.id = i.order_id WHERE o.id = ANY($1)`,
    [ids],
  );
  if (working.numbers) {
    throw new HttpError(409, `作業リストに入っているため、変更できません: ${working.numbers}`);
  }
  return rows;
}

export async function updateOrder(pool, actor, id, input) {
  const values = checkOrderInput(input);
  return withTransaction(pool, async (client) => {
    const [before] = await lockOrders(client, [{ id, version: input.version }]);
    // 単価は登録時の値を保つ。製品を変えたときだけ、その製品の現在の単価にする
    const product = values.productCode === before.productCode
      ? { name: before.productName, unitPrice: before.unitPrice }
      : await findProduct(client, values.productCode);
    const { rows: [after] } = await client.query(
      `UPDATE orders o SET ship_date = $2, customer_name = $3, product_code = $4, product_name = $5,
              quantity = $6, prefecture = $7, unit_price = $8, version = version + 1, updated_at = now()
       WHERE o.id = $1 RETURNING ${COLUMNS}`,
      [id, values.shipDate, values.customerName, values.productCode, product.name,
        values.quantity, values.prefecture, product.unitPrice],
    );
    const changes = diff(before, after, FIELDS);
    if (Object.keys(changes).length > 0) {
      await recordHistory(client, actor, [{ action: HISTORY_ACTION.ORDER_UPDATE, target: after.orderNumber, changes }]);
    }
    return after;
  });
}

// 以下の一括操作は、1件でも問題があれば全件を変更しない
export async function bulkUpdateShipDate(pool, actor, items, value) {
  const shipDate = requireShipDate(value);
  return withTransaction(pool, async (client) => {
    const orders = (await lockOrders(client, items)).filter((order) => order.shipDate !== shipDate);
    await client.query(
      'UPDATE orders SET ship_date = $2, version = version + 1, updated_at = now() WHERE id = ANY($1)',
      [orders.map((order) => order.id), shipDate],
    );
    await recordHistory(client, actor, orders.map((order) => ({
      action: HISTORY_ACTION.ORDER_UPDATE, target: order.orderNumber, changes: { shipDate: [order.shipDate, shipDate] },
    })));
    return orders.length;
  });
}

async function setDeleted(pool, actor, items, deleted) {
  return withTransaction(pool, async (client) => {
    const orders = await lockOrders(client, items, { deleted: !deleted });
    await client.query(
      `UPDATE orders SET deleted_at = CASE WHEN $2 THEN now() END, version = version + 1, updated_at = now()
       WHERE id = ANY($1)`,
      [orders.map((order) => order.id), deleted],
    );
    await recordHistory(client, actor, orders.map((order) => ({
      action: deleted ? HISTORY_ACTION.ORDER_DELETE : HISTORY_ACTION.ORDER_RESTORE, target: order.orderNumber, changes: {},
    })));
    return orders.length;
  });
}

export const deleteOrders = (pool, actor, items) => setDeleted(pool, actor, items, true);
export const restoreOrders = (pool, actor, items) => setDeleted(pool, actor, items, false);

// 出荷データ画面からのステータス変更(管理者のみ)。変えてよい段階と、作業リストとの連動は status-flow.js にある
export async function changeOrderStatus(pool, actor, orderId, input) {
  const { status, version } = input ?? {};
  if (!ORDER_STATUSES.includes(status) || !isId(version)) throw new HttpError(400, '変更内容が正しくありません。');
  return withTransaction(pool, async (client) => {
    // 作業リストの操作と同じ順番(リスト → データ)で保護し、互いに待ち続けることを防ぐ
    const { rows: [ref] } = await client.query('SELECT work_list_id FROM work_list_items WHERE order_id = $1', [orderId]);
    if (ref) await lockList(client, ref.work_list_id);
    const { rows: [order] } = await client.query(
      'SELECT id, order_number, ship_date, status, version FROM orders WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
      [orderId],
    );
    if (!order) throw new HttpError(404, '出荷データが見つかりません。');
    if (order.version !== version) {
      throw new HttpError(409, '他の人が先に変更しました。最新の内容を確認して、もう一度操作してください。');
    }
    checkOrderStatusChange(order.status, status);
    await followOrderRevert(client, actor, order, status);
    await client.query(
      'UPDATE orders SET status = $2, version = version + 1, updated_at = now() WHERE id = $1', [orderId, status],
    );
    await recordStatusChanges(client, actor, [order.order_number], order.status, status);
    return status;
  });
}
