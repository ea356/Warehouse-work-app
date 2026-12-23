import { readFile } from 'node:fs/promises';
import { parseCsv } from './csv.js';
import { withTransaction } from './db.js';
import { ORDER_HEADERS, checkOrderRecord, parseInteger } from './order-rules.js';
import { insertOrders } from './orders.js';

async function readCsv(name, headers) {
  return parseCsv(await readFile(new URL(`../data/${name}`, import.meta.url)), headers);
}

function loadProducts(productRows, stockRows) {
  const stocks = new Map(stockRows.map(({ record }) => [record['製品番号'], record]));
  const products = new Map();
  for (const { line, record } of productRows) {
    const code = record['製品番号'];
    const stock = stocks.get(code);
    const unitPrice = parseInteger(record['販売単価']);
    const quantity = stock ? parseInteger(stock['在庫数']) : null;
    if (products.has(code) || unitPrice === null || quantity === null) {
      throw new Error(`製品マスタ ${line}行目: 重複、または単価か在庫数の誤りがあります。`);
    }
    products.set(code, { code, name: record['製品名'], unitPrice, quantity, shelf: stock['倉庫棚番号'] });
  }
  if (stocks.size !== products.size || stockRows.length !== stocks.size) {
    throw new Error('製品マスタと在庫マスタの製品番号が一致しません。');
  }
  return products;
}

// サンプルデータを取り込む。すでにデータがある場合は何も変更しない
export async function seedSampleData(pool) {
  const products = loadProducts(
    await readCsv('製品マスタ.csv', ['製品番号', '製品名', '販売単価']),
    await readCsv('在庫マスタ.csv', ['製品番号', '在庫数', '倉庫棚番号']),
  );
  const orders = (await readCsv('出荷データ.csv', ORDER_HEADERS)).map(({ line, record }) => {
    const { errors, order } = checkOrderRecord(record, products);
    if (order && !order.orderNumber) errors.push('注文番号がありません');
    if (errors.length > 0) throw new Error(`出荷データ ${line}行目: ${errors.join('、')}`);
    return order;
  });

  return withTransaction(pool, async (client) => {
    await client.query('LOCK TABLE products, orders, work_lists IN EXCLUSIVE MODE');
    const { rows: [existing] } = await client.query(
      'SELECT (SELECT count(*) FROM products) + (SELECT count(*) FROM orders) AS count',
    );
    if (Number(existing.count) > 0) return null;

    for (const p of products.values()) {
      await client.query(
        'INSERT INTO products (product_code, name, unit_price, stock_quantity, shelf_code) VALUES ($1, $2, $3, $4, $5)',
        [p.code, p.name, p.unitPrice, p.quantity, p.shelf],
      );
    }
    await insertOrders(client, orders);
    // 次の注文番号が、取り込んだ番号の続きになるようにする
    await client.query(
      `SELECT setval('order_number_seq', (SELECT max(substr(order_number, 5)::integer) FROM orders))`,
    );
    const { rows: [lists] } = await client.query('SELECT count(*)::int AS count FROM work_lists');
    return { products: products.size, orders: orders.length, workLists: lists.count };
  });
}
