import cookieParser from 'cookie-parser';
import crypto from 'node:crypto';
import { Prisma } from '@prisma/client';
import express from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { prisma } from './db';
import {
  asyncHandler,
  createSession,
  getSignedSessionToken,
  requireCentralStore,
  requireAuth,
  requireReadAccess,
  revokeSession,
  SESSION_COOKIE,
  SESSION_DURATION_MS,
  sessionSecret,
  verifyPassword,
} from './auth';
import { countsRouter } from './counts';
import { demoRouter } from './demo';
import { publishStockChanged } from './live';
import { transfersRouter } from './transfers';
import { ensureCompanyAndSites } from './loader';
import { luhnOk } from './normalise';

const app = express();
const uploadDir = path.resolve(process.env.UPLOAD_DIR ?? './uploads');
fs.mkdirSync(uploadDir, { recursive: true });
const upload = multer({ dest: uploadDir, limits: { fileSize: 20 * 1024 * 1024 } });
const cookieSecret = sessionSecret();
const cookieOptions = {
  signed: true,
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/',
  maxAge: SESSION_DURATION_MS,
};

app.set('trust proxy', process.env.NODE_ENV === 'production' ? 1 : false);
app.use(express.json({ limit: '16kb' }));
app.use(express.urlencoded({ extended: false, limit: '16kb' }));
app.use(cookieParser(cookieSecret));
app.use(countsRouter);
app.use(demoRouter);
app.use(transfersRouter);

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: process.env.NODE_ENV === 'test' ? 100 : 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'too many login attempts; try again later' },
});

const purchaseOrderInclude = {
  site: { select: { id: true, code: true, name: true } },
  lines: {
    include: { product: { select: { id: true, brand: true, category: true, name: true, tracking: true } } },
    orderBy: { createdAt: 'asc' },
  },
} as const;

type PurchaseOrderWithLines = Prisma.PurchaseOrderGetPayload<{ include: typeof purchaseOrderInclude }>;

class OverReceiptError extends Error {}

type ReceiptUnitInput = { primary: string; secondary: string | null };

function presentPurchaseOrder(order: PurchaseOrderWithLines) {
  const lines = order.lines.map((line) => {
    const { companyId: _companyId, purchaseOrderId: _purchaseOrderId, productId: _productId, createdAt: _createdAt, ...visible } = line;
    return { ...visible, openQty: line.orderedQty - line.receivedQty };
  });
  const { companyId: _companyId, createdById: _createdById, lines: _lines, ...visible } = order;
  return {
    ...visible,
    status: lines.every((line) => line.openQty === 0) ? 'RECEIVED' : 'OPEN',
    lines,
  };
}

async function createSerialHolds(companyId: string, purchaseOrderLineId: string, values: string[], reason: string) {
  if (values.length === 0) return;
  await prisma.serialHold.createMany({
    data: values.map((value) => ({ companyId, purchaseOrderLineId, value, reason, source: 'RECEIPT' })),
  });
}

app.get('/api/v1/health', asyncHandler(async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok' });
  } catch {
    res.status(503).json({ status: 'down' });
  }
}));

app.post('/api/v1/auth/login', loginLimiter, asyncHandler(async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!email || email.length > 254 || !password || password.length > 200) {
    res.status(400).json({ error: 'email and password are required' });
    return;
  }

  const staff = await prisma.staff.findUnique({
    where: { email },
    include: { company: true },
  });
  if (!staff || !staff.active || !(await verifyPassword(staff.passwordHash, password))) {
    res.status(401).json({ error: 'invalid email or password' });
    return;
  }

  const token = await createSession(staff.id);
  res.cookie(SESSION_COOKIE, token, cookieOptions);
  res.json({ staff: { id: staff.id, name: staff.name, email: staff.email, role: staff.role } });
}));

app.get('/api/v1/auth/me', requireAuth, (req, res) => {
  const staff = req.authUser!;
  res.json({ staff: { id: staff.id, name: staff.name, email: staff.email, role: staff.role } });
});

app.post('/api/v1/auth/logout', asyncHandler(async (req, res) => {
  const token = getSignedSessionToken(req);
  if (token) await revokeSession(token);
  res.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
  });
  res.status(204).end();
}));

app.get('/api/v1/products', requireAuth, requireReadAccess, asyncHandler(async (req, res) => {
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
  if (search.length > 100) {
    res.status(400).json({ error: 'search must be 100 characters or fewer' });
    return;
  }

  const companyId = req.authUser!.companyId;
  const products = await prisma.product.findMany({
    where: {
      companyId,
      discontinued: false,
      ...(search ? {
        OR: [
          { name: { contains: search, mode: 'insensitive' } },
          { brand: { contains: search, mode: 'insensitive' } },
          { category: { contains: search, mode: 'insensitive' } },
        ],
      } : {}),
    },
    orderBy: [{ brand: 'asc' }, { name: 'asc' }],
    take: 100,
    select: {
      id: true,
      brand: true,
      category: true,
      name: true,
      ram: true,
      storage: true,
      colour: true,
      tracking: true,
      balances: { where: { companyId }, select: { qty: true } },
    },
  });

  res.json({
    products: products.map(({ balances, ...product }) => ({
      ...product,
      totalOnHand: balances.reduce((total, balance) => total + balance.qty, 0),
    })),
  });
}));

app.get('/api/v1/stock', requireAuth, requireReadAccess, asyncHandler(async (req, res) => {
  const productId = typeof req.query.productId === 'string' ? req.query.productId : '';
  if (!productId) {
    res.status(400).json({ error: 'productId is required' });
    return;
  }

  const companyId = req.authUser!.companyId;
  const product = await prisma.product.findFirst({
    where: { id: productId, companyId, discontinued: false },
    select: { id: true, brand: true, category: true, name: true, tracking: true },
  });
  if (!product) {
    res.status(404).json({ error: 'product not found' });
    return;
  }

  const sites = await prisma.site.findMany({
    where: { companyId, active: true },
    orderBy: { code: 'asc' },
    select: { id: true, code: true, name: true },
  });
  const balances = await prisma.stockBalance.findMany({
    where: { companyId, productId, siteId: { in: sites.map((site) => site.id) } },
    select: { siteId: true, qty: true },
  });
  const quantities = new Map(balances.map((balance) => [balance.siteId, balance.qty]));

  res.json({
    product,
    sites: sites.map((site) => ({ ...site, qty: quantities.get(site.id) ?? 0 })),
  });
}));

app.post('/api/v1/purchase-orders', requireAuth, requireCentralStore, asyncHandler(async (req, res) => {
  const supplierName = typeof req.body?.supplierName === 'string' ? req.body.supplierName.trim() : '';
  const siteId = typeof req.body?.siteId === 'string' ? req.body.siteId : '';
  const rawLines = req.body?.lines;
  if (!supplierName || supplierName.length > 200 || !siteId || !Array.isArray(rawLines) || rawLines.length < 1 || rawLines.length > 100) {
    res.status(400).json({ error: 'supplierName, siteId, and 1–100 item lines are required' });
    return;
  }

  const lines: { productId: string; orderedQty: number }[] = [];
  for (const candidate of rawLines as unknown[]) {
    if (!candidate || typeof candidate !== 'object') {
      res.status(400).json({ error: 'each line requires a productId and positive orderedQty' });
      return;
    }
    const item = candidate as Record<string, unknown>;
    if (typeof item.productId !== 'string' || !item.productId || !Number.isSafeInteger(item.orderedQty) || (item.orderedQty as number) <= 0) {
      res.status(400).json({ error: 'each line requires a productId and positive orderedQty' });
      return;
    }
    lines.push({ productId: item.productId, orderedQty: item.orderedQty as number });
  }
  if (new Set(lines.map((line) => line.productId)).size !== lines.length) {
    res.status(400).json({ error: 'a product can appear only once on a purchase order' });
    return;
  }

  const companyId = req.authUser!.companyId;
  const site = await prisma.site.findFirst({ where: { id: siteId, companyId, active: true }, select: { id: true } });
  if (!site) {
    res.status(404).json({ error: 'site not found' });
    return;
  }
  const products = await prisma.product.findMany({
    where: { id: { in: lines.map((line) => line.productId) }, companyId, discontinued: false },
    select: { id: true },
  });
  if (products.length !== lines.length) {
    res.status(404).json({ error: 'one or more products not found' });
    return;
  }

  const order = await prisma.purchaseOrder.create({
    data: {
      companyId,
      supplierName,
      siteId,
      createdById: req.authUser!.id,
      lines: { create: lines.map((line) => ({ ...line, companyId })) },
    },
    include: purchaseOrderInclude,
  });
  res.status(201).json({ purchaseOrder: presentPurchaseOrder(order) });
}));

app.get('/api/v1/purchase-orders', requireAuth, requireReadAccess, asyncHandler(async (req, res) => {
  const orders = await prisma.purchaseOrder.findMany({
    where: { companyId: req.authUser!.companyId },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    take: 100,
    include: purchaseOrderInclude,
  });
  res.json({ purchaseOrders: orders.map(presentPurchaseOrder) });
}));

app.get('/api/v1/purchase-orders/:id', requireAuth, requireReadAccess, asyncHandler(async (req, res) => {
  const order = await prisma.purchaseOrder.findFirst({
    where: { id: req.params.id, companyId: req.authUser!.companyId },
    include: purchaseOrderInclude,
  });
  if (!order) {
    res.status(404).json({ error: 'purchase order not found' });
    return;
  }
  res.json({ purchaseOrder: presentPurchaseOrder(order) });
}));

app.post('/api/v1/receipts', requireAuth, requireCentralStore, asyncHandler(async (req, res) => {
  const purchaseOrderLineId = typeof req.body?.purchaseOrderLineId === 'string' ? req.body.purchaseOrderLineId : '';
  const rawQuantity: unknown = req.body?.quantity;
  const quantity = typeof rawQuantity === 'number'
    ? rawQuantity
    : typeof rawQuantity === 'string' && /^\d+$/.test(rawQuantity) ? Number(rawQuantity) : Number.NaN;
  if (!purchaseOrderLineId || !Number.isSafeInteger(quantity) || quantity <= 0) {
    res.status(400).json({ error: 'purchaseOrderLineId and a positive whole-number quantity are required' });
    return;
  }

  const companyId = req.authUser!.companyId;
  const line = await prisma.purchaseOrderLine.findFirst({
    where: { id: purchaseOrderLineId, companyId },
    select: {
      id: true,
      orderedQty: true,
      receivedQty: true,
      purchaseOrder: { select: { id: true, companyId: true, siteId: true } },
      product: { select: { id: true, companyId: true, category: true, tracking: true } },
    },
  });
  if (!line || line.purchaseOrder.companyId !== companyId || line.product.companyId !== companyId) {
    res.status(404).json({ error: 'purchase order line not found' });
    return;
  }

  const openQty = line.orderedQty - line.receivedQty;
  if (quantity > openQty) {
    res.status(409).json({ error: 'receipt exceeds outstanding quantity', openQty });
    return;
  }

  let units: ReceiptUnitInput[] = [];
  if (line.product.tracking === 'SERIAL') {
    let rawUnits: unknown = req.body?.units;
    if (!Array.isArray(rawUnits) && typeof req.body?.primarySerials === 'string') {
      const primaryValues = req.body.primarySerials.split(/\r?\n/).map((value: string) => value.trim());
      const secondaryValues = typeof req.body.secondarySerials === 'string'
        ? req.body.secondarySerials.split(/\r?\n/).map((value: string) => value.trim())
        : [];
      while (primaryValues.length > 0 && primaryValues[primaryValues.length - 1] === '') primaryValues.pop();
      while (secondaryValues.length > 0 && secondaryValues[secondaryValues.length - 1] === '') secondaryValues.pop();
      if (secondaryValues.length > quantity) {
        res.status(400).json({ error: 'secondary IMEI count cannot exceed the received quantity' });
        return;
      }
      rawUnits = primaryValues.map((primary: string, index: number) => ({
        primary,
        secondary: secondaryValues[index] || null,
      }));
    }
    if (!Array.isArray(rawUnits) || rawUnits.length !== quantity) {
      res.status(400).json({ error: 'serial-tracked receipts require one unit serial per received unit' });
      return;
    }
    for (const candidate of rawUnits as unknown[]) {
      if (!candidate || typeof candidate !== 'object') {
        res.status(400).json({ error: 'each serial-tracked unit requires a primary serial' });
        return;
      }
      const item = candidate as Record<string, unknown>;
      const primary = typeof item.primary === 'string' ? item.primary.trim().toUpperCase() : '';
      const secondary = item.secondary === undefined || item.secondary === null
        ? null
        : typeof item.secondary === 'string' ? item.secondary.trim().toUpperCase() : '';
      if (!primary || (secondary === '' && item.secondary !== undefined && item.secondary !== null)) {
        res.status(400).json({ error: 'each serial-tracked unit requires a primary serial' });
        return;
      }
      units.push({ primary, secondary });
    }
  } else if (req.body?.units !== undefined && req.body.units !== null
    && (!Array.isArray(req.body.units) || req.body.units.length > 0)) {
    res.status(400).json({ error: 'quantity-tracked receipts do not accept unit serials' });
    return;
  }

  const isMobile = line.product.category.trim().toLowerCase() === 'mobile';
  const identifiers = units.flatMap(({ primary, secondary }) => secondary ? [primary, secondary] : [primary]);
  const invalid: { value: string; reason: string }[] = [];
  for (const unit of units) {
    if (isMobile) {
      if (!/^\d{15}$/.test(unit.primary)) invalid.push({ value: unit.primary, reason: 'IMEI must be exactly 15 digits' });
      else if (!luhnOk(unit.primary)) invalid.push({ value: unit.primary, reason: 'IMEI fails check-digit test' });
      if (unit.secondary !== null) {
        if (!/^\d{15}$/.test(unit.secondary)) invalid.push({ value: unit.secondary, reason: 'IMEI must be exactly 15 digits' });
        else if (!luhnOk(unit.secondary)) invalid.push({ value: unit.secondary, reason: 'IMEI fails check-digit test' });
      }
    } else {
      if (!/^[A-Z0-9]{6,}$/.test(unit.primary)) invalid.push({ value: unit.primary, reason: 'maker serial must be 6 or more letters/digits' });
      if (unit.secondary !== null) invalid.push({ value: unit.secondary, reason: 'only mobile units can have a second IMEI' });
    }
  }
  if (invalid.length) {
    await createSerialHolds(companyId, line.id, invalid.map((entry) => entry.value), 'Invalid identifier: ' + invalid[0].reason);
    res.status(422).json({ error: 'invalid serial identifiers', holds: invalid });
    return;
  }

  const counts = new Map<string, number>();
  for (const value of identifiers) counts.set(value, (counts.get(value) ?? 0) + 1);
  const repeated = new Set([...counts].filter(([, count]) => count > 1).map(([value]) => value));
  if (repeated.size) {
    const values = [...repeated];
    await createSerialHolds(companyId, line.id, values, 'Identifier repeated in this receipt');
    res.status(409).json({ error: 'serial identifier is repeated in this receipt', holds: values });
    return;
  }
  if (identifiers.length > 0) {
    const existing = await prisma.unitIdentifier.findMany({
      where: { companyId, value: { in: identifiers } },
      select: { value: true },
    });
    if (existing.length) {
      const values = [...new Set(existing.map(({ value }) => value))];
      await createSerialHolds(companyId, line.id, values, 'Identifier already received');
      res.status(409).json({ error: 'serial identifier has already been received', holds: values });
      return;
    }
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      const updated = await tx.$queryRaw<Array<{ receivedQty: number }>>`
        UPDATE "PurchaseOrderLine"
        SET "receivedQty" = "receivedQty" + ${quantity}
        WHERE "id" = ${line.id}
          AND "companyId" = ${companyId}
          AND "receivedQty" + ${quantity} <= "orderedQty"
        RETURNING "receivedQty"
      `;
      if (!updated.length) throw new OverReceiptError();

      const receipt = await tx.receipt.create({
        data: {
          companyId,
          purchaseOrderId: line.purchaseOrder.id,
          siteId: line.purchaseOrder.siteId,
          receivedById: req.authUser!.id,
        },
        select: { id: true, createdAt: true },
      });
      const receiptLine = await tx.receiptLine.create({
        data: { companyId, receiptId: receipt.id, purchaseOrderLineId: line.id, qty: quantity },
        select: { id: true },
      });

      const stockTxnBase = {
        companyId,
        productId: line.product.id,
        siteId: line.purchaseOrder.siteId,
        receiptLineId: receiptLine.id,
        type: 'RECEIPT',
        reason: `Purchase order ${line.purchaseOrder.id} receipt`,
        userId: req.authUser!.id,
      };
      if (line.product.tracking === 'SERIAL') {
        for (const unit of units) {
          const createdUnit = await tx.unit.create({
            data: {
              companyId,
              productId: line.product.id,
              identity: unit.primary,
              serial2: unit.secondary,
              receiptLineId: receiptLine.id,
              siteId: line.purchaseOrder.siteId,
              state: 'SEALED',
              placeholder: false,
              siteGuessed: false,
            },
            select: { id: true },
          });
          const unitIdentifiers: Array<{
            companyId: string;
            unitId: string;
            kind: 'IMEI1' | 'IMEI2' | 'MAKER_SERIAL';
            value: string;
            last5: string;
          }> = [{
            companyId,
            unitId: createdUnit.id,
            kind: isMobile ? 'IMEI1' : 'MAKER_SERIAL',
            value: unit.primary,
            last5: unit.primary.slice(-5),
          }];
          if (unit.secondary) unitIdentifiers.push({
            companyId,
            unitId: createdUnit.id,
            kind: 'IMEI2',
            value: unit.secondary,
            last5: unit.secondary.slice(-5),
          });
          await tx.unitIdentifier.createMany({ data: unitIdentifiers });
          await tx.stockTxn.create({
            data: { ...stockTxnBase, unitId: createdUnit.id, qty: 1, idempotencyKey: `RECEIPT:${receipt.id}:${createdUnit.id}` },
          });
        }
      } else {
        await tx.stockTxn.create({
          data: { ...stockTxnBase, qty: quantity, idempotencyKey: `RECEIPT:${receipt.id}:${receiptLine.id}` },
        });
      }

      await tx.stockBalance.upsert({
        where: { productId_siteId: { productId: line.product.id, siteId: line.purchaseOrder.siteId } },
        create: { companyId, productId: line.product.id, siteId: line.purchaseOrder.siteId, qty: quantity, version: 1 },
        update: { qty: { increment: quantity }, version: { increment: 1 } },
      });

      return { receipt, receivedQty: updated[0].receivedQty };
    });
    publishStockChanged(companyId, line.product.id, [line.purchaseOrder.siteId]);
    res.status(201).json({
      receipt: result.receipt,
      line: {
        id: line.id,
        orderedQty: line.orderedQty,
        receivedQty: result.receivedQty,
        openQty: line.orderedQty - result.receivedQty,
      },
    });
  } catch (error) {
    if (error instanceof OverReceiptError) {
      const latestLine = await prisma.purchaseOrderLine.findFirst({
        where: { id: line.id, companyId },
        select: { orderedQty: true, receivedQty: true },
      });
      res.status(409).json({
        error: 'receipt exceeds outstanding quantity',
        openQty: latestLine ? latestLine.orderedQty - latestLine.receivedQty : 0,
      });
      return;
    }
    if (line.product.tracking === 'SERIAL' && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      await createSerialHolds(companyId, line.id, identifiers, 'Identifier was received concurrently');
      res.status(409).json({ error: 'serial identifier has already been received', holds: identifiers });
      return;
    }
    throw error;
  }
}));

const importsEnabled = process.env.IMPORTS_ENABLED === 'true';
if (importsEnabled) {
  // Start a load only in environments that run the BullMQ worker and Redis-compatible queue.
  app.post('/api/v1/imports', requireAuth, upload.single('file'), asyncHandler(async (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: 'Send the .xlsx as multipart field "file"' });
      return;
    }
    const staff = req.authUser!;
    const { company } = await ensureCompanyAndSites(staff.companySlug);
    const hash = crypto.createHash('sha256').update(fs.readFileSync(req.file.path)).digest('hex');
    const run = await prisma.loadRun.create({
      data: { companyId: company.id, fileName: req.file.originalname, fileHash: hash },
    });
    const { loadQueue } = await import('./queue');
    await loadQueue.add('load', { runId: run.id, companyId: company.id, slug: staff.companySlug, filePath: req.file.path }, {
      attempts: 2,
      removeOnComplete: 100,
    });
    res.status(202).json({ runId: run.id, status: 'QUEUED' });
  }));

  app.get('/api/v1/imports/:id', requireAuth, asyncHandler(async (req, res) => {
    const run = await prisma.loadRun.findFirst({ where: { id: req.params.id, companyId: req.authUser!.companyId } });
    if (!run) {
      res.status(404).json({ error: 'not found' });
      return;
    }
    res.json(run);
  }));

  app.get('/api/v1/imports/:id/report', requireAuth, asyncHandler(async (req, res) => {
    const run = await prisma.loadRun.findFirst({ where: { id: req.params.id, companyId: req.authUser!.companyId } });
    if (!run) {
      res.status(404).json({ error: 'not found' });
      return;
    }
    const rows = await prisma.loadRow.findMany({ where: { runId: run.id }, orderBy: { rowNo: 'asc' } });
    if (req.query.format === 'csv') {
      const esc = (value: unknown) => '"' + String(value ?? '').replace(/"/g, '""') + '"';
      const lines = ['row,status,model,product_key,corrections,warnings,held_serials,skip_reason'];
      for (const row of rows) {
        const notes = row.notes as { corrections: string[]; warnings: string[]; held: { value: string; reason: string }[]; skipReason: string | null };
        lines.push([
          row.rowNo,
          row.status,
          esc(row.modelRaw),
          esc(row.productKey),
          esc(notes.corrections.join('; ')),
          esc(notes.warnings.join('; ')),
          esc(notes.held.map((item) => item.value + ' (' + item.reason + ')').join('; ')),
          esc(notes.skipReason),
        ].join(','));
      }
      res.type('text/csv').attachment('load-report-' + run.id + '.csv').send(lines.join('\n'));
      return;
    }
    res.json({
      summary: {
        status: run.status,
        totalRows: run.totalRows,
        loaded: run.loaded,
        corrected: run.corrected,
        skipped: run.skipped,
        sum: run.loaded + run.corrected + run.skipped,
      },
      rows,
    });
  }));
} else {
  app.use('/api/v1/imports', (_req, res) => {
    res.status(503).json({ error: 'imports are disabled in this staging environment' });
  });
}

const webRoot = path.resolve(process.cwd(), 'web-dist');
const webIndex = path.join(webRoot, 'index.html');
if (fs.existsSync(webIndex)) {
  app.use(express.static(webRoot, { index: false, maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0 }));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) {
      next();
      return;
    }
    res.sendFile(webIndex, (error) => { if (error) next(error); });
  });
}

app.use((_req, res) => res.status(404).json({ error: 'not found' }));
app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  console.error('Request failed:', error);
  res.status(500).json({ error: 'internal server error' });
});

export { app };

