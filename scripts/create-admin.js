import { createPool } from '../server/db.js';
import { HttpError } from '../server/http-error.js';
import { createAdmin } from '../server/users.js';
import { createPrompt } from './prompt.js';

const prompt = createPrompt();
const pool = createPool(process.env.DATABASE_URL);
try {
  console.log('管理者アカウントを作成します。');
  const name = await prompt.ask('氏名: ');
  const email = await prompt.ask('メールアドレス: ');
  const password = await prompt.askHidden('パスワード(12文字以上。画面には表示されません): ');
  if (password !== await prompt.askHidden('パスワード(確認): ')) throw new HttpError(400, 'パスワードが一致しません。');
  await createAdmin(pool, { name, email, password });
  console.log('管理者アカウントを作成しました。');
} catch (error) {
  console.error(error instanceof HttpError ? error.message : `作成できませんでした: ${error.code ?? error.name}`);
  process.exitCode = 1;
} finally {
  prompt.close();
  await pool.end();
}
