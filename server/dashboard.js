import { HttpError } from './http-error.js';
import { parseIsoDate } from './order-rules.js';
import { ORDER_STATUSES, SHIPPED_STATUSES, UNSHIPPED_STATUSES } from './statuses.js';

const DEFAULT_DAYS = 3;
const MAX_DAYS = 366;
const OVERDUE_LIMIT = 20;

function countByStatus(rows) {
  const counts = Object.fromEntries(ORDER_STATUSES.map((status) => [status, 0]));
  for (const row of rows) counts[row.status] += row.count;
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  const shipped = SHIPPED_STATUSES.reduce((sum, status) => sum + counts[status], 0);
  return { counts, total, shipped };
}

function checkRange(query) {
  if (!query.from && !query.to) return null;
  const from = parseIsoDate(query.from);
  const to = parseIsoDate(query.to);
  if (!from || !to) throw new HttpError(400, '出荷日の開始日と終了日を、正しい日付で指定してください。');
  if (from > to) throw new HttpError(400, '終了日は開始日以降の日付にしてください。');
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 >= MAX_DAYS) {
    throw new HttpError(400, `期間は${MAX_DAYS}日以内で指定してください。`);
  }
  return { from, to };
}

// today: テスト用に日付を固定するときだけ渡す。通常は日本時間の今日
export async function getDashboard(pool, query, todayOverride) {
  const requested = checkRange(query);
  const { rows: [{ today }] } = await pool.query(
    `SELECT COALESCE($1::date, (now() AT TIME ZONE 'Asia/Tokyo')::date)::text AS today`,
    [todayOverride ?? null],
  );

  // 指定がなければ、今日以降でデータのある日を3日分
  let range = requested;
  if (!range) {
    const { rows } = await pool.query(
      `SELECT DISTINCT ship_date FROM orders WHERE deleted_at IS NULL AND ship_date >= $1
       ORDER BY ship_date LIMIT $2`,
      [today, DEFAULT_DAYS],
    );
    range = { from: today, to: rows.at(-1)?.ship_date ?? today };
  }
  const inRange = 'deleted_at IS NULL AND ship_date BETWEEN $1 AND $2';
  const params = [range.from, range.to];

  const { rows: statusRows } = await pool.query(
    `SELECT ship_date, status, count(*)::int AS count FROM orders WHERE ${inRange}
     GROUP BY ship_date, status ORDER BY ship_date`,
    params,
  );
  const dates = [...new Set(statusRows.map((row) => row.ship_date))];
  const days = dates.map((date) => ({ date, ...countByStatus(statusRows.filter((row) => row.ship_date === date)) }));

  const { rows: products } = await pool.query(
    `SELECT p.product_code AS "productCode", p.name, p.shelf_code AS "shelfCode",
            sum(o.quantity)::int AS quantity, p.stock_quantity AS stock,
            greatest(sum(o.quantity) - p.stock_quantity, 0)::int AS shortage
     FROM orders o JOIN products p USING (product_code)
     WHERE o.deleted_at IS NULL AND o.ship_date BETWEEN $1 AND $2 AND o.status = ANY($3)
     GROUP BY p.product_code ORDER BY shortage DESC, p.shelf_code`,
    [...params, UNSHIPPED_STATUSES],
  );

  // 期限切れは期間の指定に関係なく、全データから探す
  const overdueWhere = 'deleted_at IS NULL AND ship_date < $1 AND status = ANY($2)';
  const { rows: [{ count: overdueCount }] } = await pool.query(
    `SELECT count(*)::int AS count FROM orders WHERE ${overdueWhere}`, [today, UNSHIPPED_STATUSES],
  );
  const { rows: overdue } = await pool.query(
    `SELECT order_number AS "orderNumber", ship_date AS "shipDate", customer_name AS "customerName",
            product_name AS "productName", quantity, status
     FROM orders WHERE ${overdueWhere} ORDER BY ship_date, order_number LIMIT $3`,
    [today, UNSHIPPED_STATUSES, OVERDUE_LIMIT],
  );

  return {
    today,
    ...range,
    isDefaultRange: !requested,
    summary: countByStatus(statusRows),
    days,
    products,
    overdue: { count: overdueCount, orders: overdue },
  };
}
