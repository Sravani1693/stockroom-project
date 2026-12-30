import type { UnitState } from '@prisma/client';
import { Router } from 'express';
import { asyncHandler, requireAuth, requireCentralStore } from './auth';
import { prisma } from './db';
import { publishStockChanged } from './live';

const ON_SHELF: UnitState[] = ['SEALED', 'OPEN_BOX', 'DEMO', 'FAULTY'];
const REASONS = ['damaged', 'theft suspected', 'miscount', 'found', 'wrong unit received', 'other'];
const sellable = (state: UnitState) => state === 'SEALED' || state === 'OPEN_BOX';
const serializable = { isolationLevel: 'Serializable' as const };

class CountError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export const countsRouter = Router();

// Only CENTRAL_STORE for now: the schema has no store manager role or staff-to-site link yet.
countsRouter.post('/api/v1/counts', requireAuth, requireCentralStore, asyncHandler(async (req, res) => {
  const { productId, siteId, quantity, serials } = req.body ?? {};
  const { companyId, id: userId } = req.authUser!;
  if (typeof productId !== 'string' || typeof siteId !== 'string') {
    res.status(400).json({ error: 'productId and siteId are required' });
    return;
  }

  try {
    const count = await prisma.$transaction(async (tx) => {
      const product = await tx.product.findFirst({ where: { id: productId, companyId } });
      const site = await tx.site.findFirst({ where: { id: siteId, companyId, active: true } });
      if (!product || !site) throw new CountError(404, 'not found');

      let countedQty: number;
      let systemQty: number;
      let missing: string[] = [];
      let extra: string[] = [];

      if (product.tracking === 'SERIAL') {
        if (!Array.isArray(serials) || serials.some((s) => typeof s !== 'string' || !s.trim())) {
          throw new CountError(400, 'serials must be a list of scanned numbers');
        }
        const scanned = [...new Set<string>(serials.map((s: string) => s.trim().toUpperCase()))];
        const expected = await tx.unit.findMany({
          where: { companyId, productId, siteId, state: { in: ON_SHELF } },
          include: { identifiers: true },
        });
        const matches = (unit: (typeof expected)[number], value: string) =>
          unit.identity === value || unit.identifiers.some((i) => i.value === value);
        missing = expected.filter((unit) => !scanned.some((v) => matches(unit, v))).map((unit) => unit.identity);
        extra = scanned.filter((v) => !expected.some((unit) => matches(unit, v)));
        systemQty = expected.length;
        countedQty = expected.length - missing.length + extra.length;
      } else {
        if (!Number.isSafeInteger(quantity) || quantity < 0) {
          throw new CountError(400, 'quantity must be a whole number, 0 or more');
        }
        const balance = await tx.stockBalance.findUnique({ where: { productId_siteId: { productId, siteId } } });
        countedQty = quantity;
        systemQty = balance?.qty ?? 0;
      }

      const differs = countedQty !== systemQty || missing.length > 0 || extra.length > 0;
      return tx.stockCount.create({
        data: {
          companyId, productId, siteId, countedQty, systemQty, missing, extra,
          countedById: userId, status: differs ? 'PENDING' : 'NO_DIFFERENCE',
        },
      });
    }, serializable);

    // Blind count (R24): the system figure is not returned.
    res.status(201).json({ id: count.id, status: count.status });
  } catch (error) {
    if (error instanceof CountError) { res.status(error.status).json({ error: error.message }); return; }
    if ((error as { code?: string }).code === 'P2034') { res.status(409).json({ error: 'stock changed; try again' }); return; }
    throw error;
  }
}));

countsRouter.post('/api/v1/counts/:id/approve', requireAuth, requireCentralStore, asyncHandler(async (req, res) => {
  const { reason, note } = req.body ?? {};
  const { companyId, id: userId } = req.authUser!;
  if (!REASONS.includes(reason) || (reason === 'other' && !note)) {
    res.status(400).json({ error: `reason must be one of: ${REASONS.join(', ')} ('other' needs a note)` });
    return;
  }
  const why = note ? `${reason}: ${String(note).slice(0, 200)}` : String(reason);

  try {
    const changed = await prisma.$transaction(async (tx) => {
      const count = await tx.stockCount.findFirst({ where: { id: req.params.id, companyId } });
      if (!count) throw new CountError(404, 'not found');
      if (count.status !== 'PENDING') throw new CountError(409, `count is ${count.status}`);
      const { productId, siteId } = count;
      const siteIds = new Set([siteId]);

      const post = async (qty: number, site: string, key: string, unitId?: string) => {
        const where = { productId_siteId: { productId, siteId: site } };
        const balance = await tx.stockBalance.findUnique({ where });
        if ((balance?.qty ?? 0) + qty < 0) throw new CountError(409, 'stock cannot go below zero');
        if (qty !== 0) {
          await tx.stockBalance.upsert({
            where,
            create: { companyId, productId, siteId: site, qty, version: 1 },
            update: { qty: { increment: qty }, version: { increment: 1 } },
          });
        }
        await tx.stockTxn.create({
          data: {
            companyId, productId, siteId: site, unitId, qty, type: 'ADJUSTMENT', reason: why, userId,
            idempotencyKey: `COUNT:${count.id}:${key}`,
          },
        });
      };

      const product = await tx.product.findFirst({ where: { id: productId, companyId } });
      if (product?.tracking === 'SERIAL') {
        for (const identity of count.missing) {
          const unit = await tx.unit.findFirst({ where: { companyId, identity, siteId, state: { in: ON_SHELF } } });
          if (!unit) throw new CountError(409, `unit ${identity} changed since the count; count again`);
          // Units loaded without a serial cannot be scanned, so never write them off here.
          if (unit.placeholder) throw new CountError(409, 'count includes units with no serial yet');
          await tx.unit.update({ where: { id: unit.id }, data: { state: 'WRITTEN_OFF' } });
          await post(sellable(unit.state) ? -1 : 0, siteId, `missing:${unit.id}`, unit.id);
        }
        for (const value of count.extra) {
          const unit = await tx.unit.findFirst({
            where: {
              companyId, productId, siteId: { not: siteId }, state: { in: ON_SHELF },
              OR: [{ identity: value }, { identifiers: { some: { value } } }],
            },
          });
          if (!unit) throw new CountError(409, `serial ${value} is unknown or unavailable; resolve it and count again`);
          const qty = sellable(unit.state) ? 1 : 0;
          await tx.unit.update({ where: { id: unit.id }, data: { siteId } });
          siteIds.add(unit.siteId);
          await post(-qty, unit.siteId, `out:${unit.id}`, unit.id);
          await post(qty, siteId, `in:${unit.id}`, unit.id);
        }
      } else {
        // Apply the difference, not the counted figure, so later sales are kept.
        await post(count.countedQty - count.systemQty, siteId, 'quantity');
      }

      await tx.stockCount.update({
        where: { id: count.id }, data: { status: 'APPROVED', approvedById: userId, approvedAt: new Date() },
      });
      return { productId, siteIds: [...siteIds] };
    }, serializable);
    publishStockChanged(companyId, changed.productId, changed.siteIds);

    res.json({ id: req.params.id, status: 'APPROVED' });
  } catch (error) {
    if (error instanceof CountError) { res.status(error.status).json({ error: error.message }); return; }
    if ((error as { code?: string }).code === 'P2034') { res.status(409).json({ error: 'stock changed; try again' }); return; }
    throw error;
  }
}));
