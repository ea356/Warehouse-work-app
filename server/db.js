import { readFile } from 'node:fs/promises';
import pg from 'pg';

// 日付型は、時差で日がずれないように「YYYY-MM-DD」の文字列のまま扱う
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);

export function createPool(connectionString, options = {}) {
  if (!connectionString) {
    throw new Error('DBの接続先が設定されていません。.env を確認してください。');
  }
  const pool = new pg.Pool({ connectionString, ...options });
  pool.on('error', (error) => console.error('DB接続エラー:', error.code ?? error.name));
  return pool;
}

// 途中で失敗したら、すべての変更を取り消す
export async function withTransaction(pool, work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function applySchema(pool) {
  const sql = await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
  await withTransaction(pool, (client) => client.query(sql));
}
