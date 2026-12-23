import { createPool } from '../server/db.js';
import { seedSampleData } from '../server/seed.js';

const pool = createPool(process.env.DATABASE_URL);
try {
  const result = await seedSampleData(pool);
  console.log(result
    ? `取り込みました: 製品 ${result.products}件、出荷データ ${result.orders}件、作業リスト ${result.workLists}件`
    : 'すでにデータがあるため、何も変更していません。');
} finally {
  await pool.end();
}
