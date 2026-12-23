import { createPool } from '../server/db.js';
import { HttpError } from '../server/http-error.js';
import { resetPassword } from '../server/users.js';
import { createPrompt } from './prompt.js';

const prompt = createPrompt();
const pool = createPool(process.env.DATABASE_URL);
try {
  console.log('パスワードを再設定します。');
  const email = await prompt.ask('メールアドレス: ');
  const password = await prompt.askHidden('新しいパスワード(12文字以上。画面には表示されません): ');
  if (password !== await prompt.askHidden('パスワード(確認): ')) throw new HttpError(400, 'パスワードが一致しません。');
  await resetPassword(pool, email, password);
  console.log('パスワードを再設定しました。新しいパスワードでログインしてください。');
} catch (error) {
  console.error(error instanceof HttpError ? error.message : `再設定できませんでした: ${error.code ?? error.name}`);
  process.exitCode = 1;
} finally {
  prompt.close();
  await pool.end();
}
