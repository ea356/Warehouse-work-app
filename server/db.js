import { readFile } from 'node:fs/promises';
import pg from 'pg';

// 日付型は、時差で日がずれないように「YYYY-MM-DD」の文字列のまま扱う
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);

// HerokuのDBは暗号化した接続が必須。Herokuの証明書は公的な認証局の発行ではないため、
// 検証はせずに暗号化だけを行う(Herokuの公式手順と同じ)。PC内のDBには暗号化を使わない
function sslFor(connectionString) {
  const { hostname } = new URL(connectionString);
  return ['localhost', '127.0.0.1', '::1', ''].includes(hostname) ? false : { rejectUnauthorized: false };
}

export function createPool(connectionString, options = {}) {
  if (!connectionString) {
    throw new Error('DBの接続先が設定されていません。.env を確認してください。');
  }
  const pool = new pg.Pool({ connectionString, ssl: sslFor(connectionString), ...options });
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
