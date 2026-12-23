import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

// ターミナルで入力を受け付ける。パスワードの入力中は、文字を画面に出さない
export function createPrompt() {
  if (!process.stdin.isTTY) {
    console.error('ターミナルから直接実行してください。');
    process.exit(1);
  }
  let hidden = false;
  const output = new Writable({
    write(chunk, encoding, done) {
      if (!hidden) process.stdout.write(chunk);
      done();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  return {
    ask: (question) => rl.question(question),
    async askHidden(question) {
      process.stdout.write(question);
      hidden = true;
      try {
        return await rl.question('');
      } finally {
        hidden = false;
        process.stdout.write('\n');
      }
    },
    close: () => rl.close(),
  };
}
