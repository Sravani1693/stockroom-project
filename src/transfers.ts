import { Router } from 'express';
import { asyncHandler, requireAuth, requireCentralStore, requireReadAccess } from './auth';
import { prisma } from './db';
import { publishStockChanged } from './live';

const serializable = { isolationLevel: 'Serializable' as const };

class TransferError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export const transfersRouter = Router();

const view = (t: any) => ({
  ...t,
  inTransitQty: t.status === 'DISPATCHED' ? t.quantity : 0,
});

async function post(tx: any, companyId: string, productId: string, siteId: string,
  qty: number, type: string, userId: string, key: string) {
  const where = { productId_siteId: { productId, siteId } };
  const balance = await tx.stockBalance.findUnique({ where });
  if ((balance?.qty ?? 0) + qty < 0) throw new TransferError(409, 'not enough stock at source');
  await tx.stockBalance.upsert({
    where,
    create: { companyId, productId, siteId, qty, version: 1 },
    update: { qty: { increment: qty }, version: { increment: 1 } },
  });
  await tx.stockTxn.create({
    data: { companyId, productId, siteId, qty, type, reason: 'transfer', userId, idempotencyKey: key },
  });
}

transfersRouter.post('/api/v1/transfers', requireAuth, requireCentralStore, asyncHandler(async (req, res) => {
  const { productId, fromSiteId, toSiteId, quantity, serials } = req.body ?? {};
  const { companyId, id: userId } = req.authUser!;
  if ([productId, fromSiteId, toSiteId].some((v) => typeof v !== 'string')) {
    res.status(400).json({ error: 'productId, fromSiteId and toSiteId are required' }); return;
  }
  if (fromSiteId === toSiteId) {
    res.status(400).json({ error: 'source and destination must differ' }); return;
  }
  try {
    const transfer = await prisma.$transaction(async (tx) => {
      const product = await tx.product.findFirst({ where: { id: productId, companyId } });
      const sites = await tx.site.findMany({
        where: { id: { in: [fromSiteId, toSiteId] }, companyId, active: true },
      });
      if (!product || sites.length !== 2) throw new TransferError(404, 'not found');
      let qty = quantity;
      let list: string[] = [];
      if (product.tracking === 'SERIAL') {
        if (!Array.isArray(serials) || serials.length === 0 ||
            serials.some((s) => typeof s !== 'string' || !s.trim())) {
          throw new TransferError(400, 'serials must be a non-empty list');
        }
        list = [...new Set(serials.map((s: string) => s.trim().toUpperCase()))];
        qty = list.length;
      } else if (!Number.isSafeInteger(quantity) || quantity <= 0) {
        throw new TransferError(400, 'quantity must be a whole number above 0');
      }
      return tx.transfer.create({
        data: { companyId, productId, fromSiteId, toSiteId, quantity: qty, serials: list, createdById: userId },
      });
    }, serializable);
    res.status(201).json(view(transfer));
  } catch (error) {
    if (error instanceof TransferError) { res.status(error.status).json({ error: error.message }); return; }
    throw error;
  }
}));

transfersRouter.get('/api/v1/transfers', requireAuth, requireReadAccess, asyncHandler(async (req, res) => {
  const transfers = await prisma.transfer.findMany({
    where: { companyId: req.authUser!.companyId },
    orderBy: { createdAt: 'desc' },
  });
  res.json(transfers.map(view));
}));

transfersRouter.post('/api/v1/transfers/:id/dispatch', requireAuth, requireCentralStore, asyncHandler(async (req, res) => {
  const { companyId, id: userId } = req.authUser!;
  try {
    const transfer = await prisma.$transaction(async (tx) => {
      const t = await tx.transfer.findFirst({ where: { id: req.params.id, companyId } });
      if (!t) throw new TransferError(404, 'not found');
      if (t.status !== 'DRAFT') throw new TransferError(409, `transfer is ${t.status}`);
      await post(tx, companyId, t.productId, t.fromSiteId, -t.quantity,
        'TRANSFER_OUT', userId, `TRANSFER:${t.id}:OUT`);
      return tx.transfer.update({
        where: { id: t.id },
        data: { status: 'DISPATCHED', dispatchedById: userId, dispatchedAt: new Date() },
      });
    }, serializable);
    publishStockChanged(companyId, transfer.productId, [transfer.fromSiteId]);
    res.json(view(transfer));
  } catch (error) {
    if (error instanceof TransferError) { res.status(error.status).json({ error: error.message }); return; }
    if ((error as { code?: string }).code === 'P2034') { res.status(409).json({ error: 'stock changed; try again' }); return; }
    throw error;
  }
}));

transfersRouter.post('/api/v1/transfers/:id/receive', requireAuth, requireCentralStore, asyncHandler(async (req, res) => {
  const { companyId, id: userId } = req.authUser!;
  const { receivedQty, note } = req.body ?? {};
  try {
    const transfer = await prisma.$transaction(async (tx) => {
      const t = await tx.transfer.findFirst({ where: { id: req.params.id, companyId } });
      if (!t) throw new TransferError(404, 'not found');
      if (t.status !== 'DISPATCHED') throw new TransferError(409, `transfer is ${t.status}, not dispatched`);
      const qty = receivedQty === undefined ? t.quantity : receivedQty;
      if (!Number.isSafeInteger(qty) || qty < 0 || qty > t.quantity) {
        throw new TransferError(400, 'receivedQty cannot exceed dispatched quantity');
      }
      if (qty < t.quantity && (typeof note !== 'string' || !note.trim())) {
        throw new TransferError(400, 'a damage/shortfall note is required when receiving less');
      }
      if (qty > 0) {
        await post(tx, companyId, t.productId, t.toSiteId, qty,
          'TRANSFER_IN', userId, `TRANSFER:${t.id}:IN`);
      }
      return tx.transfer.update({
        where: { id: t.id },
        data: {
          status: 'RECEIVED', receivedQty: qty,
          note: typeof note === 'string' ? note.trim().slice(0, 500) : null,
          receivedById: userId, receivedAt: new Date(),
        },
      });
    }, serializable);
    publishStockChanged(companyId, transfer.productId, [transfer.toSiteId]);
    res.json(view(transfer));
  } catch (error) {
    if (error instanceof TransferError) { res.status(error.status).json({ error: error.message }); return; }
    if ((error as { code?: string }).code === 'P2034') { res.status(409).json({ error: 'stock changed; try again' }); return; }
    throw error;
  }
}));