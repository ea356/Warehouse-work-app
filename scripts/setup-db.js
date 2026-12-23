import { applySchema, createPool } from '../server/db.js';

const pool = createPool(process.env.DATABASE_URL);
try {
  await applySchema(pool);
  console.log('DBの表を準備しました。');
} finally {
  await pool.end();
}
