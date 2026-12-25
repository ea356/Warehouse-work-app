import { CsvError, parseCsv } from './csv.js';
import { withTransaction } from './db.js';
import { HISTORY_ACTION, recordHistory } from './history.js';
import { HttpError } from './http-error.js';
import { ORDER_HEADERS, checkOrderRecord } from './order-rules.js';
import { creationEntries, insertOrders, listProducts } from './orders.js';

const MAX_ROWS = 1000;
const duplicateKey = (order) => JSON.stringify([order.shipDate, order.customerName, order.productCode]);

// CSVを検査し、行ごとのエラーと警告を返す。DBは変更しない
export async function checkImport(db, buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new HttpError(400, 'CSVファイルを選択してください。');
  let rows;
  try {
    rows = parseCsv(buffer, ORDER_HEADERS);
  } catch (error) {
    if (error instanceof CsvError) throw new HttpError(400, error.message);
    throw error;
  }
  if (rows.length === 0) throw new HttpError(400, 'CSVにデータの行がありません。');
  if (rows.length > MAX_ROWS) throw new HttpError(400, `一度に取り込めるのは${MAX_ROWS}行までです。`);

  const products = new Map((await listProducts(db)).map((product) => [product.productCode, product]));
  const results = rows.map(({ line, record }) => ({ line, record, warnings: [], ...checkOrderRecord(record, products) }));
  const orders = results.flatMap(({ order }) => order ?? []);

  const { rows: numberRows } = await db.query(
    'SELECT order_number AS number, deleted_at IS NOT NULL AS deleted FROM orders WHERE order_number = ANY($1)',
    [results.map(({ record }) => record['注文番号'])],
  );
  const registered = new Map(numberRows.map((row) => [row.number, row.deleted]));
  const { rows: similarRows } = await db.query(
    `SELECT ship_date AS "shipDate", customer_name AS "customerName", product_code AS "productCode"
     FROM orders WHERE deleted_at IS NULL AND ship_date = ANY($1::date[])`,
    [[...new Set(orders.map((order) => order.shipDate))]],
  );
  const similar = new Set(similarRows.map(duplicateKey));
  const numbers = new Set();

  for (const { record, order, errors, warnings } of results) {
    const number = record['注文番号'];
    if (registered.has(number)) {
      errors.push(registered.get(number) ? '注文番号が削除済みのデータで使われています' : '注文番号が登録済みです');
    }
    if (number !== '' && numbers.has(number)) errors.push('注文番号がファイル内で重複しています');
    numbers.add(number);
    if (order) {
      if (similar.has(duplicateKey(order))) warnings.push('出荷日、顧客名、製品が同じデータがあります');
      similar.add(duplicateKey(order));
      if (order.unitPrice !== products.get(order.productCode).unitPrice) warnings.push('販売単価が製品マスタと違います');
    }
  }
  return results;
}

export async function previewImport(pool, buffer) {
  const results = await checkImport(pool, buffer);
  return {
    total: results.length,
    errorCount: results.filter(({ errors }) => errors.length > 0).length,
    warningCount: results.filter(({ warnings }) => warnings.length > 0).length,
    rows: results.map(({ line, record, errors, warnings }) => ({
      line, errors, warnings, values: ORDER_HEADERS.map((name) => record[name]),
    })),
  };
}

// プレビューの結果は信用せず、取込時にもう一度検査する
export async function importOrders(pool, actor, buffer) {
  return withTransaction(pool, async (client) => {
    const results = await checkImport(client, buffer);
    const errorCount = results.filter(({ errors }) => errors.length > 0).length;
    if (errorCount > 0) {
      throw new HttpError(422, `${errorCount}行にエラーがあるため、1件も取り込んでいません。もう一度内容を確認してください。`);
    }
    const created = await insertOrders(client, results.map(({ order }) => order));
    await recordHistory(client, actor, creationEntries(HISTORY_ACTION.ORDER_IMPORT, created));
    return created.length;
  });
}
