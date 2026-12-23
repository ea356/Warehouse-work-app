import { Router } from 'express';
import { requireAdmin } from './auth.js';
import {
  completeItem, createWorkList, deleteWorkList, getWorkList, listCandidates, listWorkLists, shipWorkList,
  startWorkList, undoItem,
} from './work-lists.js';
import { parseId } from './validation.js';

export function createWorkListsRouter(pool) {
  const router = Router();
  const ids = (req) => [parseId(req.params.id), ...(req.params.itemId ? [parseId(req.params.itemId)] : [])];

  router.get('/', async (req, res) => res.json({ workLists: await listWorkLists(pool, req.query) }));
  router.get('/candidates', requireAdmin, async (req, res) => res.json({ candidates: await listCandidates(pool) }));
  router.post('/', requireAdmin, async (req, res) => res.status(201).json(await createWorkList(pool, req.user, req.body)));
  router.get('/:id', async (req, res) => res.json({ workList: await getWorkList(pool, ...ids(req)) }));
  router.delete('/:id', requireAdmin, async (req, res) => {
    await deleteWorkList(pool, req.user, ...ids(req));
    res.status(204).end();
  });
  router.post('/:id/start', async (req, res) => {
    await startWorkList(pool, req.user, ...ids(req));
    res.status(204).end();
  });
  router.post('/:id/ship', async (req, res) => {
    await shipWorkList(pool, req.user, ...ids(req));
    res.status(204).end();
  });
  router.post('/:id/items/:itemId/complete', async (req, res) => {
    await completeItem(pool, req.user, ...ids(req), req.body);
    res.status(204).end();
  });
  router.post('/:id/items/:itemId/undo', async (req, res) => {
    await undoItem(pool, req.user, ...ids(req));
    res.status(204).end();
  });
  return router;
}
