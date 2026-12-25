import Rollbar from 'rollbar';

// エラー監視(Rollbar)。HerokuのRollbarアドオンが ROLLBAR_ACCESS_TOKEN を設定した環境だけで送信する。
// 開発中や自動テストでは何も送らない
const accessToken = process.env.ROLLBAR_ACCESS_TOKEN;

const rollbar = accessToken
  ? new Rollbar({
      accessToken,
      // アドオンが設定する送信先。未設定ならRollbarの標準の送信先
      ...(process.env.ROLLBAR_ENDPOINT ? { endpoint: process.env.ROLLBAR_ENDPOINT } : {}),
      environment: process.env.NODE_ENV ?? 'development',
      // どこでも処理されなかったエラーも送る。その後は、通常どおりアプリを終了してHerokuに再起動させる
      captureUncaught: true,
      captureUnhandledRejections: true,
      exitOnUncaughtException: true,
      // IPアドレス・メールアドレス・利用者名は送らない
      captureIp: false,
      captureEmail: false,
      captureUsername: false,
    })
  : null;

// 想定外のエラーを送る。入力内容(パスワードなど)・Cookie・ヘッダーが送られないよう、
// リクエストそのものは渡さず「POST /api/orders」のような操作の名前だけを添える
export function reportError(error, req) {
  if (!rollbar) return;
  rollbar.error(error, req ? { endpoint: `${req.method} ${req.path}` } : {});
}
