import cookieParser from 'cookie-parser';
import crypto from 'node:crypto';
import express from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import type { Prisma } from '@prisma/client';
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
import { ensureCompanyAndSites } from './loader';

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
app.use(cookieParser(cookieSecret));

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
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

