// ブラウザに守ってもらう設定。このアプリは外部のファイルを使わないので、自分のサイトだけを許可する
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export function securityHeaders(req, res, next) {
  res.set({
    'Content-Security-Policy': CONTENT_SECURITY_POLICY,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  });
  next();
}

// 公開環境では、HTTPの接続をHTTPSへ移し、以後1年間はHTTPSだけを使うようブラウザに指示する
export function requireHttps(req, res, next) {
  if (!req.secure) {
    // 308: 送信内容を保ったまま移す(POSTもPOSTのまま)
    return res.redirect(308, `https://${req.get('Host')}${req.originalUrl}`);
  }
  res.set('Strict-Transport-Security', 'max-age=31536000');
  return next();
}
