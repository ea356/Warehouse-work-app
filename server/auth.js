import connectPgSimple from 'connect-pg-simple';
import { Router } from 'express';
import session from 'express-session';
import { HttpError } from './http-error.js';
import { ROLE } from './statuses.js';
import { authenticate, findActiveUser, registerWorker } from './users.js';

const COOKIE_NAME = 'warehouse.sid';
const SESSION_HOURS = 8;

export function createSession({ pool, secret, production }) {
  if (!secret || secret.length < 32) {
    throw new Error('SESSION_SECRET には32文字以上のランダムな文字列を設定してください。');
  }
  const PgStore = connectPgSimple(session);
  return session({
    name: COOKIE_NAME,
    secret,
    resave: false,
    saveUninitialized: false,
    // disableTouch: 操作を続けても期限を延ばさず、ログインから8時間で終了する
    store: new PgStore({ pool, disableTouch: true, pruneSessionInterval: false }),
    cookie: { httpOnly: true, sameSite: 'lax', secure: production, maxAge: SESSION_HOURS * 60 * 60 * 1000 },
  });
}

// 毎回DBを確認するので、停止や権限の変更がすぐ反映される
export function requireLogin(pool) {
  return async (req, res, next) => {
    const user = req.session.userId ? await findActiveUser(pool, req.session.userId) : null;
    if (!user) throw new HttpError(401, 'ログインしてください。');
    req.user = user;
    next();
  };
}

export function requireAdmin(req, res, next) {
  if (req.user?.role !== ROLE.ADMIN) throw new HttpError(403, 'この操作をする権限がありません。');
  next();
}

const callSession = (req, method) => new Promise((resolve, reject) => {
  req.session[method]((error) => (error ? reject(error) : resolve()));
});

// ログインしていなくても使えるAPI
export function createPublicAuthRouter(pool) {
  const router = Router();

  router.post('/register', async (req, res) => {
    await registerWorker(pool, req.body);
    res.status(201).json({ message: '登録を受け付けました。管理者の承認後にログインできます。' });
  });

  router.post('/login', async (req, res) => {
    const userId = await authenticate(pool, req.body);
    await pool.query('DELETE FROM session WHERE expire < now()');
    // ログイン前のセッションIDを引き継がない
    await callSession(req, 'regenerate');
    req.session.userId = userId;
    await callSession(req, 'save');
    res.json({ user: await findActiveUser(pool, userId) });
  });
  return router;
}

export function createAuthRouter() {
  const router = Router();
  router.get('/me', (req, res) => res.json({ user: req.user }));
  router.post('/logout', async (req, res) => {
    await callSession(req, 'destroy');
    res.clearCookie(COOKIE_NAME);
    res.status(204).end();
  });
  return router;
}
