import { fileURLToPath } from 'node:url';
import express, { Router } from 'express';
import { createAuthRouter, createPublicAuthRouter, createSession, requireAdmin, requireLogin } from './auth.js';
import { getDashboard } from './dashboard.js';
import { reportError } from './error-monitor.js';
import { listHistory } from './history.js';
import { HttpError } from './http-error.js';
import { requireHttps, securityHeaders } from './security.js';
import { createOrdersRouter } from './orders-router.js';
import { listProducts } from './orders.js';
import { listUsers, updateUser } from './users.js';
import { createWorkListsRouter } from './work-lists-router.js';
import { parseId, parsePage } from './validation.js';
import { createWeatherService } from './weather.js';

// 他のサイトから、ログイン中の利用者になりすまして変更操作をされるのを防ぐ
function rejectCrossSite(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const site = req.get('Sec-Fetch-Site');
  const origin = req.get('Origin');
  const allowed = site
    ? site === 'same-origin'
    : !origin || (URL.canParse(origin) && new URL(origin).host === req.get('Host'));
  if (!allowed) throw new HttpError(403, '他のサイトからの操作は受け付けられません。');
  return next();
}

function createUsersRouter(pool) {
  const router = Router();
  router.get('/', async (req, res) => res.json({ users: await listUsers(pool) }));
  router.patch('/:id', async (req, res) => {
    res.json({ user: await updateUser(pool, req.user, parseId(req.params.id), req.body) });
  });
  return router;
}

export function createApp({ pool, sessionSecret, production = false, today, weather = createWeatherService() }) {
  const app = express();
  app.disable('x-powered-by');
  // 公開環境では、Herokuの中継サーバーが伝える接続情報(HTTPSかどうか)を使う
  if (production) {
    app.set('trust proxy', 1);
    app.use(requireHttps);
  }
  app.use(securityHeaders);

  const api = Router();
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  api.use(rejectCrossSite);
  api.use(express.json({ limit: '100kb' }));
  api.get('/health', async (req, res) => {
    await pool.query('SELECT 1');
    res.json({ status: 'ok' });
  });
  api.use(createSession({ pool, secret: sessionSecret, production }));
  api.use('/auth', createPublicAuthRouter(pool));

  // ここから下のAPIは、すべてログインが必要
  api.use(requireLogin(pool));
  api.use('/auth', createAuthRouter());
  api.get('/dashboard', async (req, res) => res.json(await getDashboard(pool, req.query, today?.())));
  api.get('/weather', async (req, res) => res.json(await weather.get()));
  api.use('/work-lists', createWorkListsRouter(pool));
  api.use('/users', requireAdmin, createUsersRouter(pool));
  api.use('/orders', requireAdmin, createOrdersRouter(pool));
  api.get('/products', requireAdmin, async (req, res) => res.json({ products: await listProducts(pool) }));
  api.get('/history', requireAdmin, async (req, res) => res.json(await listHistory(pool, parsePage(req.query.page))));
  api.use(() => { throw new HttpError(404, '指定されたAPIはありません。'); });

  app.use('/api', api);
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));
  app.use((req, res) => res.status(404).type('text').send('ページが見つかりません。'));

  // 内部の情報は画面に返さない。想定外のエラー(5xx)だけをエラー監視(Rollbar)に送る
  app.use((error, req, res, next) => {
    if (res.headersSent) {
      reportError(error, req);
      return next(error);
    }
    if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
    if (error.status === 413) {
      return res.status(413).json({ error: '送信できるサイズの上限を超えています。CSVは1MBまでです。' });
    }
    if (error.status >= 400 && error.status < 500) {
      return res.status(error.status).json({ error: 'リクエストの内容が正しくありません。' });
    }
    console.error('サーバーエラー:', error.code ?? error.name);
    reportError(error, req);
    return res.status(500).json({ error: 'サーバーでエラーが発生しました。' });
  });
  return app;
}
