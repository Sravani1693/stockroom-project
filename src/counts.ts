import { Prisma, PrismaClient, User, UnitState } from "@prisma/client";

export const db = new PrismaClient();

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

// Units that should be physically present at a site.
const ON_SHELF: UnitState[] = ["SEALED", "OPEN_BOX", "DEMO", "FAULTY"];
const REASONS = ["damaged", "theft suspected", "miscount", "found", "wrong unit received", "other"];

/** Records what was found. Never changes stock. */
export async function createCount(user: User, body: any) {
  const { productId, siteId, countedQuantity, serials } = body ?? {};
  if (typeof productId !== "string" || typeof siteId !== "string")
    throw new HttpError(400, "productId and siteId are required");
  if (!user.siteIds.includes(siteId)) throw new HttpError(403, "Not your site");

  return db.$transaction(async (tx) => {
    const product = await tx.product.findFirst({ where: { id: productId, companyId: user.companyId } });
    if (!product) throw new HttpError(404, "Not found");

    let counted: number, system: number;
    let missing: string[] = [], extra: string[] = [];

    if (product.serialTracked) {
      if (!Array.isArray(serials) || serials.some((s) => typeof s !== "string" || !s.trim()))
        throw new HttpError(400, "serials must be a list of scanned numbers");
      const found = [...new Set<string>(serials.map((s: string) => s.trim()))];
      const expected = (await tx.unit.findMany({
        where: { companyId: user.companyId, productId, siteId, state: { in: ON_SHELF } },
      })).map((u) => u.serial);
      missing = expected.filter((s) => !found.includes(s));
      extra = found.filter((s) => !expected.includes(s));
      counted = found.length;
      system = expected.length;
    } else {
      if (!Number.isInteger(countedQuantity) || countedQuantity < 0)
        throw new HttpError(400, "countedQuantity must be a whole number, 0 or more");
      const sum = await tx.movement.aggregate({
        where: { companyId: user.companyId, productId, siteId }, _sum: { quantity: true },
      });
      counted = countedQuantity;
      system = sum._sum.quantity ?? 0;
    }

    const differs = counted !== system || missing.length > 0 || extra.length > 0;
    return tx.stockCount.create({
      data: {
        companyId: user.companyId, productId, siteId, countedById: user.id,
        countedQty: counted, systemQty: system, missing, extra,
        status: differs ? "PENDING" : "NO_DIFFERENCE",
      },
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

/** Turns a pending difference into ledger movements, exactly once. */
export async function approveCount(user: User, id: string, body: any) {
  const { reason, note } = body ?? {};
  if (!REASONS.includes(reason)) throw new HttpError(400, `reason must be one of: ${REASONS.join(", ")}`);
  if (reason === "other" && !note) throw new HttpError(400, "note is required for reason 'other'");

  return db.$transaction(async (tx) => {
    const count = await tx.stockCount.findFirst({ where: { id, companyId: user.companyId } });
    if (!count) throw new HttpError(404, "Not found");
    if (count.status !== "PENDING") throw new HttpError(409, `Count is ${count.status}, not PENDING`);

    const { companyId, productId, siteId } = count;
    const extraUnits = await tx.unit.findMany({ where: { companyId, serial: { in: count.extra } } });

    // BRD rule 6: missing units, or units from another site, need central store or admin.
    const senior = user.role === "ADMIN" || user.role === "CENTRAL_STORE";
    const needsSenior = count.missing.length > 0 || extraUnits.some((u) => u.siteId !== siteId);
    const ownManager = user.role === "STORE_MANAGER" && user.siteIds.includes(siteId);
    if (!senior && (needsSenior || !ownManager)) throw new HttpError(403, "You cannot approve this count");

    // Unknown, sold or other-product numbers must be sorted out first, not silently adjusted.
    const usable = extraUnits.filter((u) => u.productId === productId && ON_SHELF.includes(u.state));
    if (usable.length !== count.extra.length)
      throw new HttpError(409, "Count has unknown or unavailable serials; resolve them and count again");

    const post = async (quantity: number, site: string, unitId?: string) => {
      const sum = await tx.movement.aggregate({ where: { companyId, productId, siteId: site }, _sum: { quantity: true } });
      if ((sum._sum.quantity ?? 0) + quantity < 0) throw new HttpError(409, "Stock cannot go below zero");
      await tx.movement.create({
        data: { companyId, productId, siteId: site, unitId, quantity, type: "ADJUSTMENT", reason, note, userId: user.id, countId: id },
      });
    };
    // Demo and faulty units are not sellable stock, so they carry no quantity in the ledger.
    const sellable = (s: UnitState) => s === "SEALED" || s === "OPEN_BOX";

    if ((await tx.product.findUniqueOrThrow({ where: { id: productId } })).serialTracked) {
      for (const serial of count.missing) {
        const unit = await tx.unit.findFirst({ where: { companyId, serial, siteId, state: { in: ON_SHELF } } });
        if (!unit) throw new HttpError(409, `Unit ${serial} changed since the count; count again`);
        await tx.unit.update({ where: { id: unit.id }, data: { state: "WRITTEN_OFF" } });
        await post(sellable(unit.state) ? -1 : 0, siteId, unit.id);
      }
      for (const unit of usable) {
        await tx.unit.update({ where: { id: unit.id }, data: { siteId } });
        const q = sellable(unit.state) ? 1 : 0;
        await post(-q, unit.siteId, unit.id);
        await post(q, siteId, unit.id);
      }
    } else {
      // Apply the difference, not the counted figure, so sales made after the count are kept.
      await post(count.countedQty - count.systemQty, siteId);
    }

    return tx.stockCount.update({
      where: { id }, data: { status: "APPROVED", approvedById: user.id, approvedAt: new Date() },
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
