import { createHash } from 'node:crypto';
import { withTransaction } from './db.js';
import { diff, HISTORY_ACTION, recordHistory } from './history.js';
import { HttpError } from './http-error.js';
import { hashPassword, verifyPassword } from './password.js';
import { ROLE, USER_STATUS } from './statuses.js';
import { isPlainText } from './validation.js';

const MAX_ATTEMPTS = 5;
const WINDOW = '15 minutes';
const PUBLIC_COLUMNS = 'id, name, email, role, status, created_at AS "createdAt"';

const text = (value) => (typeof value === 'string' ? value : '');
const normalizeEmail = (value) => text(value).trim().toLowerCase();

function checkPassword(value) {
  const password = text(value);
  const length = [...password].length;
  if (length < 12 || length > 128) throw new HttpError(400, 'パスワードは12〜128文字で入力してください。');
  return password;
}

function checkAccountInput(input) {
  const name = text(input?.name).trim();
  const email = normalizeEmail(input?.email);
  const password = checkPassword(input?.password);
  if (!isPlainText(name, 50)) throw new HttpError(400, '氏名は1〜50文字で入力してください。');
  if (!isPlainText(email, 254) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, 'メールアドレスの形式が正しくありません。');
  }
  return { name, email, password };
}

async function insertUser(pool, input, role, status) {
  const { name, email, password } = checkAccountInput(input);
  const passwordHash = await hashPassword(password);
  const { rowCount } = await pool.query(
    `INSERT INTO users (name, email, password_hash, role, status) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (email) DO NOTHING`,
    [name, email, passwordHash, role, status],
  );
  return rowCount === 1;
}

// 登録済みのメールアドレスでも結果を区別しない(呼び出し元にも知らせない)
export async function registerWorker(pool, input) {
  await insertUser(pool, input, ROLE.WORKER, USER_STATUS.PENDING);
}

export async function createAdmin(pool, input) {
  if (!await insertUser(pool, input, ROLE.ADMIN, USER_STATUS.ACTIVE)) {
    throw new HttpError(409, 'このメールアドレスは登録済みです。');
  }
}

// サーバーを操作できる人だけが使う。ログイン中の端末と、試行回数の制限も解除する
export async function resetPassword(pool, emailInput, passwordInput) {
  const email = normalizeEmail(emailInput);
  const passwordHash = await hashPassword(checkPassword(passwordInput));
  await withTransaction(pool, async (client) => {
    const { rows: [user] } = await client.query(
      'UPDATE users SET password_hash = $2 WHERE email = $1 RETURNING id', [email, passwordHash],
    );
    if (!user) throw new HttpError(404, 'このメールアドレスのアカウントはありません。');
    await client.query(`DELETE FROM session WHERE sess->>'userId' = $1`, [String(user.id)]);
    await client.query('DELETE FROM login_attempts WHERE email_hash = $1', [createHash('sha256').update(email).digest('hex')]);
  });
}

// 確認の前に回数を加算するので、同時に大量に試しても上限を超えない
async function countAttempt(pool, emailHash) {
  await pool.query('DELETE FROM login_attempts WHERE window_start <= now() - $1::interval', [WINDOW]);
  const { rows: [row] } = await pool.query(
    `INSERT INTO login_attempts (email_hash, count, window_start) VALUES ($1, 1, now())
     ON CONFLICT (email_hash) DO UPDATE SET count = login_attempts.count + 1
     RETURNING count`,
    [emailHash],
  );
  if (row.count > MAX_ATTEMPTS) {
    throw new HttpError(429, 'ログインの試行回数が上限に達しました。15分ほど待ってから、もう一度お試しください。');
  }
}

// アカウントがない場合も同じ計算をして、応答時間の差から推測されないようにする
const dummyHash = hashPassword('アカウントがない場合の比較用');

export async function authenticate(pool, input) {
  const email = normalizeEmail(input?.email);
  const password = text(input?.password);
  if (!isPlainText(email, 254) || password === '' || password.length > 256) {
    throw new HttpError(400, 'メールアドレスとパスワードを入力してください。');
  }
  const emailHash = createHash('sha256').update(email).digest('hex');
  await countAttempt(pool, emailHash);

  const { rows: [user] } = await pool.query(
    'SELECT id, status, password_hash FROM users WHERE email = $1', [email],
  );
  const matched = await verifyPassword(password, user?.password_hash ?? await dummyHash);
  if (!user || !matched) throw new HttpError(401, 'メールアドレスまたはパスワードが違います。');

  await pool.query('DELETE FROM login_attempts WHERE email_hash = $1', [emailHash]);
  if (user.status === USER_STATUS.PENDING) throw new HttpError(403, '管理者の承認待ちです。承認後にログインできます。');
  if (user.status !== USER_STATUS.ACTIVE) throw new HttpError(403, 'このアカウントは停止されています。管理者に連絡してください。');
  return user.id;
}

export async function findActiveUser(pool, id) {
  const { rows: [user] } = await pool.query(
    'SELECT id, name, email, role FROM users WHERE id = $1 AND status = $2', [id, USER_STATUS.ACTIVE],
  );
  return user ?? null;
}

export async function listUsers(pool) {
  const { rows } = await pool.query(
    `SELECT ${PUBLIC_COLUMNS} FROM users ORDER BY status <> $1, id`, [USER_STATUS.PENDING],
  );
  return rows;
}

export async function updateUser(pool, actor, id, input) {
  const { role, status } = input ?? {};
  if ((role === undefined) === (status === undefined)
    || (role !== undefined && !Object.values(ROLE).includes(role))
    // 「承認待ち」へは戻せない(承認か、停止のどちらか)
    || (status !== undefined && ![USER_STATUS.ACTIVE, USER_STATUS.SUSPENDED].includes(status))) {
    throw new HttpError(400, '変更内容が正しくありません。');
  }
  return withTransaction(pool, async (client) => {
    // 2人の管理者を同時に停止しても、管理者が0人にならないように順番に処理する
    await client.query('LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE');
    const { rows: [user] } = await client.query('SELECT name, role, status FROM users WHERE id = $1', [id]);
    if (!user) throw new HttpError(404, 'アカウントが見つかりません。');
    if (role !== undefined && user.status !== USER_STATUS.ACTIVE) {
      throw new HttpError(409, '権限を変更できるのは、利用中のアカウントだけです。');
    }
    const { rows: [updated] } = await client.query(
      `UPDATE users SET role = $2, status = $3 WHERE id = $1 RETURNING ${PUBLIC_COLUMNS}`,
      [id, role ?? user.role, status ?? user.status],
    );
    const { rows: [admins] } = await client.query(
      'SELECT count(*)::int AS count FROM users WHERE role = $1 AND status = $2', [ROLE.ADMIN, USER_STATUS.ACTIVE],
    );
    if (admins.count === 0) throw new HttpError(409, '最後の管理者は、停止も権限の変更もできません。');
    if (updated.status === USER_STATUS.SUSPENDED) {
      await client.query(`DELETE FROM session WHERE sess->>'userId' = $1`, [String(id)]);
    }
    const changes = diff(user, updated, ['role', 'status']);
    if (Object.keys(changes).length > 0) {
      await recordHistory(client, actor, [{ action: HISTORY_ACTION.USER_UPDATE, target: user.name, changes }]);
    }
    return updated;
  });
}
