import { Prisma } from '@prisma/client';
import { prisma } from './db';
import { readStockFile } from './excel';
import { processAll, SITE_CODES, type RowResult } from './normalise';

const SITE_NAMES: Record<string, string> = {
  CS: 'Central Store, Transport Nagar', HZ: 'Hazratganj', AM: 'Aminabad', AL: 'AL (name to confirm)',
  GN: 'GN (name to confirm)', IN: 'IN (name to confirm)', MH: 'MH (name to confirm)', KN1: 'Kanpur 1', KN2: 'Kanpur 2',
};

export async function ensureCompanyAndSites(slug: string) {
  const company = await prisma.company.upsert({
    where: { slug }, update: {}, create: { slug, name: slug === 'zenmark' ? 'Zenmark Digital' : slug },
  });
  const sites = new Map<string, string>();
  for (const code of SITE_CODES) {
    const s = await prisma.site.upsert({
      where: { companyId_code: { companyId: company.id, code } }, update: {},
      create: { companyId: company.id, code, name: SITE_NAMES[code] },
    });
    sites.set(code, s.id);
  }
  return { company, sites };
}

async function applyRow(r: RowResult, companyId: string, sites: Map<string, string>) {
  const p = r.product!;
  await prisma.$transaction(async (tx) => {
    const product = await tx.product.upsert({
      where: { companyId_key: { companyId, key: p.key } },
      update: {},                                   // re-load never overwrites master data
      create: {
        companyId, key: p.key, brand: p.brand, category: p.category, name: p.name, ram: p.ram,
        storage: p.storage, colour: p.colour, mrp: p.mrp, distributor: p.distributor,
        tracking: p.serialTracked ? 'SERIAL' : 'QUANTITY',
      },
    });

    // quantity-tracked: one OPENING entry per product+site; same key on re-load => skipped
    for (const [code, qty] of Object.entries(r.quantities)) {
      if (!qty) continue;
      const key = `OPEN:${p.key}:${code}`;
      const exists = await tx.stockTxn.findUnique({ where: { companyId_idempotencyKey: { companyId, idempotencyKey: key } } });
      if (exists) continue;
      await tx.stockTxn.create({ data: { companyId, productId: product.id, siteId: sites.get(code)!, qty, type: 'OPENING', reason: 'Opening stock from ZD_STOCK_EXPORT_19NOV', idempotencyKey: key } });
      await tx.stockBalance.upsert({
        where: { productId_siteId: { productId: product.id, siteId: sites.get(code)! } },
        update: { qty: { increment: qty }, version: { increment: 1 } },
        create: { companyId, productId: product.id, siteId: sites.get(code)!, qty },
      });
    }

    // serial-tracked: one Unit per identity, one OPENING entry per unit
    if (r.units.length) {
      await tx.unit.createMany({
        skipDuplicates: true,
        data: r.units.map((u) => ({
          companyId, productId: product.id, identity: u.identity, serial2: u.serial2, siteId: sites.get(u.siteCode)!,
          state: u.state, placeholder: u.placeholder, siteGuessed: u.siteGuessed,
        })),
      });
      const units = await tx.unit.findMany({ where: { companyId, identity: { in: r.units.map((u) => u.identity) } }, select: { id: true, identity: true, serial2: true, siteId: true } });
      const plannedUnits = new Map(r.units.map((unit) => [unit.identity, unit]));
      await tx.unitIdentifier.createMany({
        skipDuplicates: true,
        data: units.flatMap((unit) => {
          const planned = plannedUnits.get(unit.identity);
          if (!planned || planned.placeholder) return [];
          return [
            {
              companyId,
              unitId: unit.id,
              kind: p.category === 'MOBILE' ? 'IMEI1' : 'MAKER_SERIAL',
              value: unit.identity,
              last5: unit.identity.slice(-5),
            },
            ...(unit.serial2 ? [{
              companyId,
              unitId: unit.id,
              kind: 'IMEI2' as const,
              value: unit.serial2,
              last5: unit.serial2.slice(-5),
            }] : []),
          ];
        }),
      });
      await tx.stockTxn.createMany({
        skipDuplicates: true,
        data: units.map((u) => ({
          companyId, productId: product.id, siteId: u.siteId, unitId: u.id, qty: 1, type: 'OPENING',
          reason: 'Opening stock from ZD_STOCK_EXPORT_19NOV', idempotencyKey: `OPEN:${u.identity}`,
        })),
      });
    }
  }, { timeout: 30000 });
}

export async function runLoad(runId: string, companyId: string, filePath: string, slug: string,
                              onProgress?: (done: number, total: number) => Promise<void> | void) {
  await prisma.loadRun.update({ where: { id: runId }, data: { status: 'RUNNING', startedAt: new Date(), error: null } });
  try {
    const { sites } = await ensureCompanyAndSites(slug);
    const raw = await readStockFile(filePath);
    const results = processAll(raw);
    await prisma.loadRow.deleteMany({ where: { runId } });           // a retried job starts its report clean

    let done = 0;
    for (const r of results) {
      if (r.status !== 'SKIPPED') await applyRow(r, companyId, sites);
      await prisma.loadRow.create({
        data: {
          runId, rowNo: r.rowNo, status: r.status, modelRaw: r.modelRaw, productKey: r.productKey,
          notes: { corrections: r.corrections, warnings: r.warnings, held: r.held, skipReason: r.skipReason, units: r.units.length } as unknown as Prisma.InputJsonValue,
        },
      });
      if (++done % 100 === 0 && onProgress) await onProgress(done, results.length);
    }
    const count = (s: string) => results.filter((x) => x.status === s).length;
    await prisma.loadRun.update({
      where: { id: runId },
      data: { status: 'DONE', finishedAt: new Date(), totalRows: results.length, loaded: count('LOADED'), corrected: count('CORRECTED'), skipped: count('SKIPPED') },
    });
    if (onProgress) await onProgress(results.length, results.length);
  } catch (e) {
    await prisma.loadRun.update({ where: { id: runId }, data: { status: 'FAILED', finishedAt: new Date(), error: String(e) } });
    throw e;
  }
}
