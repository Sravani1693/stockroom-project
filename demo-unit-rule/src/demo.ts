import type { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { asyncHandler, requireAuth, requireCentralStore } from './auth';
import { prisma } from './db';
import { publishStockChanged } from './live';

class UnitError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export const demoRouter = Router();

type Unit = { id: string; productId: string; siteId: string; state: string };

// Both actions take a unit off sale: change its state, the stock figure and the ledger together.
function takeOffSale(
  action: 'demo' | 'sell',
  check: (unit: Unit, body: Record<string, unknown>) => { state: 'DEMO' | 'SOLD'; from: Array<'SEALED' | 'OPEN_BOX'>; type: string; reason: string },
) {
  demoRouter.post(`/api/v1/units/:serial/${action}`, requireAuth, requireCentralStore, asyncHandler(async (req, res) => {
    const { companyId, id: userId } = req.authUser!;
    const value = req.params.serial.trim().toUpperCase();
    try {
      const unit = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        const found = await tx.unit.findFirst({
          where: { companyId, OR: [{ identity: value }, { identifiers: { some: { value } } }] },
        });
        if (!found) throw new UnitError(404, 'unit not found');
        const change = check(found, req.body ?? {});
        // Conditional update: of many simultaneous requests for one unit, only one can succeed.
        const updated = await tx.unit.updateMany({
          where: { id: found.id, companyId, state: { in: change.from } },
          data: { state: change.state },
        });
        if (updated.count !== 1) throw new UnitError(409, 'unit changed; check it and try again');
        const { productId, siteId } = found;
        // Units loaded from the old file have no balance row yet, and stock never goes below zero.
        await tx.stockBalance.updateMany({
          where: { companyId, productId, siteId, qty: { gt: 0 } },
          data: { qty: { decrement: 1 }, version: { increment: 1 } },
        });
        await tx.stockTxn.create({
          data: {
            companyId, productId, siteId, unitId: found.id, qty: -1, userId,
            type: change.type, reason: change.reason, idempotencyKey: `${change.type}:${found.id}:${randomUUID()}`,
          },
        });
        return { ...found, state: change.state };
      });
      publishStockChanged(companyId, unit.productId, [unit.siteId]);
      res.json({ serial: value, state: unit.state });
    } catch (error) {
      if (error instanceof UnitError) { res.status(error.status).json({ error: error.message }); return; }
      throw error;
    }
  }));
}

// R31. The BRD gives this to a store manager; that role does not exist yet.
takeOffSale('demo', (unit) => {
  if (unit.state !== 'SEALED') throw new UnitError(409, `only a sealed unit can be marked demo (this one is ${unit.state})`);
  return { state: 'DEMO', from: ['SEALED'], type: 'DEMO', reason: 'Marked as demo unit' };
});

// R32: a demo unit can never be sold as new.
takeOffSale('sell', (unit, body) => {
  if (unit.state === 'DEMO') throw new UnitError(409, 'a demo unit cannot be sold as new');
  if (unit.state !== 'SEALED' && unit.state !== 'OPEN_BOX') throw new UnitError(409, `unit is ${unit.state}`);
  const bill = typeof body.billNumber === 'string' ? body.billNumber.trim() : '';
  if (!bill || bill.length > 50) throw new UnitError(400, 'billNumber is required');
  return { state: 'SOLD', from: ['SEALED', 'OPEN_BOX'], type: 'SALE', reason: `Bill ${bill}` };
});
