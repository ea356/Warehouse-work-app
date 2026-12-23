import express, { Router } from 'express';
import { importOrders, previewImport } from './order-import.js';
import {
  bulkUpdateShipDate, createOrder, deleteOrders, restoreOrders, searchOrders, updateOrder,
} from './orders.js';
import { parseId } from './validation.js';
import { changeOrderStatus } from './work-lists.js';

export function createOrdersRouter(pool) {
  const router = Router();
  const csvBody = express.raw({ type: 'text/csv', limit: '1mb' });

  router.get('/', async (req, res) => res.json(await searchOrders(pool, req.query)));
  router.post('/', async (req, res) => {
    res.status(201).json({ order: await createOrder(pool, req.user, req.body) });
  });
  router.patch('/:id', async (req, res) => {
    res.json({ order: await updateOrder(pool, req.user, parseId(req.params.id), req.body) });
  });
  router.post('/:id/status', async (req, res) => {
    res.json({ status: await changeOrderStatus(pool, req.user, parseId(req.params.id), req.body) });
  });
  router.delete('/:id', async (req, res) => {
    const item = { id: parseId(req.params.id), version: Number(req.query.version) };
    res.json({ count: await deleteOrders(pool, req.user, [item]) });
  });

  router.post('/bulk-update', async (req, res) => {
    res.json({ count: await bulkUpdateShipDate(pool, req.user, req.body?.items, req.body?.shipDate) });
  });
  router.post('/bulk-delete', async (req, res) => {
    res.json({ count: await deleteOrders(pool, req.user, req.body?.items) });
  });
  router.post('/bulk-restore', async (req, res) => {
    res.json({ count: await restoreOrders(pool, req.user, req.body?.items) });
  });

  router.post('/import/preview', csvBody, async (req, res) => res.json(await previewImport(pool, req.body)));
  router.post('/import', csvBody, async (req, res) => {
    res.status(201).json({ count: await importOrders(pool, req.user, req.body) });
  });
  return router;
}
