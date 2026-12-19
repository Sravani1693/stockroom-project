import argon2 from 'argon2';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  transactionQueryRaw: vi.fn(),
  transaction: vi.fn(),
  staffFindUnique: vi.fn(),
  sessionCreate: vi.fn(),
  sessionFindUnique: vi.fn(),
  sessionDeleteMany: vi.fn(),
  productFindMany: vi.fn(),
  productFindFirst: vi.fn(),
  siteFindMany: vi.fn(),
  siteFindFirst: vi.fn(),
  stockBalanceFindMany: vi.fn(),
  purchaseOrderCreate: vi.fn(),
  purchaseOrderFindMany: vi.fn(),
  purchaseOrderFindFirst: vi.fn(),
  purchaseOrderLineFindFirst: vi.fn(),
  unitIdentifierFindMany: vi.fn(),
  serialHoldCreateMany: vi.fn(),
  receiptCreate: vi.fn(),
  receiptLineCreate: vi.fn(),
  unitCreate: vi.fn(),
  unitIdentifierCreateMany: vi.fn(),
  stockTxnCreate: vi.fn(),
  stockBalanceUpsert: vi.fn(),
}));

vi.mock('../src/db', () => ({
  prisma: {
    $queryRaw: mocks.queryRaw,
    $transaction: mocks.transaction,
    staff: { findUnique: mocks.staffFindUnique },
    session: {
      create: mocks.sessionCreate,
      findUnique: mocks.sessionFindUnique,
      deleteMany: mocks.sessionDeleteMany,
    },
    product: { findMany: mocks.productFindMany, findFirst: mocks.productFindFirst },
    site: { findMany: mocks.siteFindMany, findFirst: mocks.siteFindFirst },
    stockBalance: { findMany: mocks.stockBalanceFindMany },
    purchaseOrder: {
      create: mocks.purchaseOrderCreate,
      findMany: mocks.purchaseOrderFindMany,
      findFirst: mocks.purchaseOrderFindFirst,
    },
    purchaseOrderLine: { findFirst: mocks.purchaseOrderLineFindFirst },
    unitIdentifier: { findMany: mocks.unitIdentifierFindMany },
    serialHold: { createMany: mocks.serialHoldCreateMany },
  },
}));

describe('staging API', () => {
  let app: typeof import('../src/app').app;
  let staff: {
    id: string;
    companyId: string;
    email: string;
    name: string;
    passwordHash: string;
    role: 'VIEWER' | 'CENTRAL_STORE';
    active: boolean;
    company: { slug: string };
  };

  beforeAll(async () => {
    process.env.IMPORTS_ENABLED = 'false';
    process.env.NODE_ENV = 'test';
    const module = await import('../src/app');
    app = module.app;
    staff = {
      id: 'staff_1',
      companyId: 'company_1',
      email: 'viewer@example.test',
      name: 'Staging Viewer',
      passwordHash: await argon2.hash('a-correct-password'),
      role: 'VIEWER',
      active: true,
      company: { slug: 'zenmark' },
    };
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.queryRaw.mockResolvedValue([{ '?column?': 1 }]);
    mocks.staffFindUnique.mockResolvedValue(staff);
    mocks.sessionCreate.mockResolvedValue({ id: 'session_1' });
    mocks.sessionFindUnique.mockResolvedValue({
      id: 'session_1',
      staffId: staff.id,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      staff,
    });
    mocks.sessionDeleteMany.mockResolvedValue({ count: 1 });
    mocks.productFindMany.mockResolvedValue([]);
    mocks.productFindFirst.mockResolvedValue({
      id: 'product_1', brand: 'StockRoom Demo', category: 'Mobile', name: 'Demo Phone A', tracking: 'QUANTITY',
    });
    mocks.siteFindMany.mockResolvedValue([
      { id: 'site_cs', code: 'CS', name: 'Central Store' },
      { id: 'site_hz', code: 'HZ', name: 'Hazratganj' },
    ]);
    mocks.siteFindFirst.mockResolvedValue({ id: 'site_cs' });
    mocks.stockBalanceFindMany.mockResolvedValue([{ siteId: 'site_cs', qty: 4 }]);
    mocks.purchaseOrderCreate.mockReset();
    mocks.purchaseOrderFindMany.mockResolvedValue([]);
    mocks.purchaseOrderFindFirst.mockResolvedValue(null);
    mocks.purchaseOrderLineFindFirst.mockResolvedValue(null);
    mocks.unitIdentifierFindMany.mockResolvedValue([]);
    mocks.serialHoldCreateMany.mockResolvedValue({ count: 0 });
    mocks.transactionQueryRaw.mockReset();
    mocks.receiptCreate.mockResolvedValue({ id: 'receipt_1', createdAt: new Date('2026-12-17T10:00:00.000Z') });
    mocks.receiptLineCreate.mockResolvedValue({ id: 'receipt_line_1' });
    mocks.unitCreate.mockResolvedValue({ id: 'unit_1' });
    mocks.unitIdentifierCreateMany.mockResolvedValue({ count: 1 });
    mocks.stockTxnCreate.mockResolvedValue({ id: 'txn_1' });
    mocks.stockBalanceUpsert.mockResolvedValue({ qty: 3, version: 1 });
    mocks.transaction.mockImplementation((run: (tx: unknown) => unknown) => Promise.resolve(run({
      $queryRaw: mocks.transactionQueryRaw,
      receipt: { create: mocks.receiptCreate },
      receiptLine: { create: mocks.receiptLineCreate },
      unit: { create: mocks.unitCreate },
      unitIdentifier: { createMany: mocks.unitIdentifierCreateMany },
      stockTxn: { create: mocks.stockTxnCreate },
      stockBalance: { upsert: mocks.stockBalanceUpsert },
    })));
    staff.role = 'VIEWER';
  });

  it('returns OK when PostgreSQL responds and 503 when it does not', async () => {
    await request(app).get('/api/v1/health').expect(200, { status: 'ok' });
    mocks.queryRaw.mockRejectedValueOnce(new Error('database unavailable'));
    await request(app).get('/api/v1/health').expect(503, { status: 'down' });
  });

  it('sets a signed, HTTP-only same-site cookie for a valid viewer login', async () => {
    const agent = request.agent(app);
    const response = await agent.post('/api/v1/auth/login')
      .send({ email: staff.email, password: 'a-correct-password' })
      .expect(200);

    expect(response.body.staff).toEqual({ id: staff.id, name: staff.name, email: staff.email, role: 'VIEWER' });
    const cookie = response.headers['set-cookie'][0] as string;
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('stockroom_session=s%3A');
    await agent.get('/api/v1/auth/me').expect(200, {
      staff: { id: staff.id, name: staff.name, email: staff.email, role: 'VIEWER' },
    });
  });

  it('rejects invalid passwords without issuing a session cookie', async () => {
    const response = await request(app).post('/api/v1/auth/login')
      .send({ email: staff.email, password: 'incorrect-password' })
      .expect(401);
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.body).toEqual({ error: 'invalid email or password' });
  });

  it('requires a session for product and stock data', async () => {
    await request(app).get('/api/v1/products').expect(401);
    await request(app).get('/api/v1/stock?productId=product_1').expect(401);
  });

  it('searches products within the authenticated company', async () => {
    mocks.productFindMany.mockResolvedValue([{
      id: 'product_1',
      brand: 'StockRoom Demo',
      category: 'Mobile',
      name: 'Demo Phone A',
      ram: null,
      storage: null,
      colour: null,
      tracking: 'QUANTITY',
      balances: [{ qty: 4 }, { qty: 2 }],
    }]);
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').send({ email: staff.email, password: 'a-correct-password' }).expect(200);
    const response = await agent.get('/api/v1/products?search=phone&companyId=other_company').expect(200);

    expect(response.body.products[0]).toMatchObject({ id: 'product_1', totalOnHand: 6 });
    const query = mocks.productFindMany.mock.calls[0][0];
    expect(query.where.companyId).toBe(staff.companyId);
    expect(query.where.OR[0].name.contains).toBe('phone');
  });

  it('returns zero quantities for empty site balances and hides foreign-company products', async () => {
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').send({ email: staff.email, password: 'a-correct-password' }).expect(200);
    const response = await agent.get('/api/v1/stock?productId=product_1').expect(200);
    expect(response.body.sites).toEqual([
      { id: 'site_cs', code: 'CS', name: 'Central Store', qty: 4 },
      { id: 'site_hz', code: 'HZ', name: 'Hazratganj', qty: 0 },
    ]);
    expect(mocks.productFindFirst.mock.calls[0][0].where.companyId).toBe(staff.companyId);

    mocks.productFindFirst.mockResolvedValueOnce(null);
    await agent.get('/api/v1/stock?productId=foreign_product').expect(404, { error: 'product not found' });
  });

  it('revokes a session on logout', async () => {
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').send({ email: staff.email, password: 'a-correct-password' }).expect(200);
    await agent.post('/api/v1/auth/logout').expect(204);
    expect(mocks.sessionDeleteMany).toHaveBeenCalledWith({ where: { tokenHash: expect.any(String) } });
  });

  it('creates a company-scoped purchase order and returns each line open quantity', async () => {
    staff.role = 'CENTRAL_STORE';
    mocks.productFindMany.mockResolvedValueOnce([{ id: 'product_1' }]);
    mocks.purchaseOrderCreate.mockResolvedValueOnce({
      id: 'po_1',
      companyId: staff.companyId,
      supplierName: 'Gomti Infotech',
      siteId: 'site_cs',
      createdById: staff.id,
      createdAt: new Date('2026-12-17T10:00:00.000Z'),
      site: { id: 'site_cs', code: 'CS', name: 'Central Store' },
      lines: [{
        id: 'po_line_1', companyId: staff.companyId, purchaseOrderId: 'po_1', productId: 'product_1',
        orderedQty: 5, receivedQty: 0, createdAt: new Date('2026-12-17T10:00:00.000Z'),
        product: { id: 'product_1', brand: 'StockRoom Demo', category: 'Accessory', name: 'Demo Charger B', tracking: 'QUANTITY' },
      }],
    });
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').send({ email: staff.email, password: 'a-correct-password' }).expect(200);
    const response = await agent.post('/api/v1/purchase-orders').send({
      supplierName: 'Gomti Infotech',
      siteId: 'site_cs',
      companyId: 'other_company',
      lines: [{ productId: 'product_1', orderedQty: 5 }],
    }).expect(201);

    expect(response.body.purchaseOrder).toMatchObject({
      id: 'po_1', supplierName: 'Gomti Infotech', status: 'OPEN',
      lines: [{ id: 'po_line_1', orderedQty: 5, receivedQty: 0, openQty: 5 }],
    });
    expect(mocks.purchaseOrderCreate.mock.calls[0][0].data).toMatchObject({
      companyId: staff.companyId,
      createdById: staff.id,
      lines: { create: [{ companyId: staff.companyId, productId: 'product_1', orderedQty: 5 }] },
    });
  });

  it('lists and reads only purchase orders belonging to the authenticated company', async () => {
    const order = {
      id: 'po_1', companyId: staff.companyId, supplierName: 'Gomti Infotech', siteId: 'site_cs', createdById: staff.id,
      createdAt: new Date('2026-12-17T10:00:00.000Z'),
      site: { id: 'site_cs', code: 'CS', name: 'Central Store' },
      lines: [{
        id: 'po_line_1', companyId: staff.companyId, purchaseOrderId: 'po_1', productId: 'product_1',
        orderedQty: 5, receivedQty: 3, createdAt: new Date('2026-12-17T10:00:00.000Z'),
        product: { id: 'product_1', brand: 'StockRoom Demo', category: 'Accessory', name: 'Demo Charger B', tracking: 'QUANTITY' },
      }],
    };
    mocks.purchaseOrderFindMany.mockResolvedValue([order]);
    mocks.purchaseOrderFindFirst.mockResolvedValueOnce(order);
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').send({ email: staff.email, password: 'a-correct-password' }).expect(200);
    const list = await agent.get('/api/v1/purchase-orders').expect(200);
    expect(list.body.purchaseOrders[0].lines[0].openQty).toBe(2);
    expect(mocks.purchaseOrderFindMany.mock.calls[0][0].where.companyId).toBe(staff.companyId);

    const detail = await agent.get('/api/v1/purchase-orders/po_1').expect(200);
    expect(detail.body.purchaseOrder.status).toBe('OPEN');
    expect(mocks.purchaseOrderFindFirst.mock.calls[0][0].where).toEqual({ id: 'po_1', companyId: staff.companyId });

    await agent.get('/api/v1/purchase-orders/foreign_po').expect(404, { error: 'purchase order not found' });
  });

  it('keeps purchase-order reads available to viewers but blocks PO creation', async () => {
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').send({ email: staff.email, password: 'a-correct-password' }).expect(200);
    await agent.get('/api/v1/purchase-orders').expect(200);
    await agent.post('/api/v1/purchase-orders').send({
      supplierName: 'Gomti Infotech', siteId: 'site_cs', lines: [{ productId: 'product_1', orderedQty: 5 }],
    }).expect(403, { error: 'central store access required' });
    expect(mocks.purchaseOrderCreate).not.toHaveBeenCalled();
  });

  it('receives a partial quantity-tracked delivery and returns the remaining open quantity', async () => {
    staff.role = 'CENTRAL_STORE';
    mocks.purchaseOrderLineFindFirst.mockResolvedValueOnce({
      id: 'po_line_1', orderedQty: 5, receivedQty: 0,
      purchaseOrder: { id: 'po_1', companyId: staff.companyId, siteId: 'site_cs' },
      product: { id: 'product_1', companyId: staff.companyId, category: 'Accessory', tracking: 'QUANTITY' },
    });
    mocks.transactionQueryRaw.mockResolvedValueOnce([{ receivedQty: 3 }]);
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').send({ email: staff.email, password: 'a-correct-password' }).expect(200);

    const response = await agent.post('/api/v1/receipts').send({ purchaseOrderLineId: 'po_line_1', quantity: 3 }).expect(201);

    expect(response.body.line).toEqual({ id: 'po_line_1', orderedQty: 5, receivedQty: 3, openQty: 2 });
    expect(mocks.purchaseOrderLineFindFirst.mock.calls[0][0].where).toEqual({ id: 'po_line_1', companyId: staff.companyId });
    expect(mocks.receiptCreate.mock.calls[0][0].data).toMatchObject({
      companyId: staff.companyId, purchaseOrderId: 'po_1', siteId: 'site_cs', receivedById: staff.id,
    });
    expect(mocks.receiptLineCreate.mock.calls[0][0].data).toMatchObject({
      purchaseOrderLineId: 'po_line_1', qty: 3,
    });
    expect(mocks.stockTxnCreate.mock.calls[0][0].data).toMatchObject({ type: 'RECEIPT', qty: 3, receiptLineId: 'receipt_line_1' });
    expect(mocks.stockBalanceUpsert.mock.calls[0][0].create).toMatchObject({ qty: 3, siteId: 'site_cs' });
  });

  it('accepts a standard URL-encoded receipt form as a progressive fallback', async () => {
    staff.role = 'CENTRAL_STORE';
    mocks.purchaseOrderLineFindFirst.mockResolvedValueOnce({
      id: 'po_line_1', orderedQty: 5, receivedQty: 0,
      purchaseOrder: { id: 'po_1', companyId: staff.companyId, siteId: 'site_cs' },
      product: { id: 'product_1', companyId: staff.companyId, category: 'Accessory', tracking: 'QUANTITY' },
    });
    mocks.transactionQueryRaw.mockResolvedValueOnce([{ receivedQty: 2 }]);
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').send({ email: staff.email, password: 'a-correct-password' }).expect(200);

    const response = await agent.post('/api/v1/receipts').type('form').send({
      purchaseOrderLineId: 'po_line_1', quantity: '2',
    }).expect(201);

    expect(response.body.line).toEqual({ id: 'po_line_1', orderedQty: 5, receivedQty: 2, openQty: 3 });
  });

  it('rejects the next receipt when it would take the PO line above its ordered quantity', async () => {
    staff.role = 'CENTRAL_STORE';
    mocks.purchaseOrderLineFindFirst.mockResolvedValueOnce({
      id: 'po_line_1', orderedQty: 5, receivedQty: 3,
      purchaseOrder: { id: 'po_1', companyId: staff.companyId, siteId: 'site_cs' },
      product: { id: 'product_1', companyId: staff.companyId, category: 'Accessory', tracking: 'QUANTITY' },
    });
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').send({ email: staff.email, password: 'a-correct-password' }).expect(200);

    const response = await agent.post('/api/v1/receipts').send({ purchaseOrderLineId: 'po_line_1', quantity: 3 }).expect(409);

    expect(response.body).toEqual({ error: 'receipt exceeds outstanding quantity', openQty: 2 });
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.receiptCreate).not.toHaveBeenCalled();
    expect(mocks.stockTxnCreate).not.toHaveBeenCalled();
    expect(mocks.stockBalanceUpsert).not.toHaveBeenCalled();
  });

  it('rejects a concurrent over-receipt atomically and leaves receipt and stock unchanged', async () => {
    staff.role = 'CENTRAL_STORE';
    mocks.purchaseOrderLineFindFirst
      .mockResolvedValueOnce({
        id: 'po_line_1', orderedQty: 5, receivedQty: 0,
        purchaseOrder: { id: 'po_1', companyId: staff.companyId, siteId: 'site_cs' },
        product: { id: 'product_1', companyId: staff.companyId, category: 'Accessory', tracking: 'QUANTITY' },
      })
      .mockResolvedValueOnce({ orderedQty: 5, receivedQty: 3 });
    mocks.transactionQueryRaw.mockResolvedValueOnce([]);
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').send({ email: staff.email, password: 'a-correct-password' }).expect(200);

    const response = await agent.post('/api/v1/receipts').send({ purchaseOrderLineId: 'po_line_1', quantity: 3 }).expect(409);

    expect(response.body).toEqual({ error: 'receipt exceeds outstanding quantity', openQty: 2 });
    expect(mocks.receiptCreate).not.toHaveBeenCalled();
    expect(mocks.receiptLineCreate).not.toHaveBeenCalled();
    expect(mocks.stockTxnCreate).not.toHaveBeenCalled();
    expect(mocks.stockBalanceUpsert).not.toHaveBeenCalled();
  });

  it('requires one valid serial for each received serial-tracked unit', async () => {
    staff.role = 'CENTRAL_STORE';
    mocks.purchaseOrderLineFindFirst.mockResolvedValue({
      id: 'po_line_1', orderedQty: 5, receivedQty: 0,
      purchaseOrder: { id: 'po_1', companyId: staff.companyId, siteId: 'site_cs' },
      product: { id: 'product_1', companyId: staff.companyId, category: 'Mobile', tracking: 'SERIAL' },
    });
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').send({ email: staff.email, password: 'a-correct-password' }).expect(200);

    await agent.post('/api/v1/receipts').send({ purchaseOrderLineId: 'po_line_1', quantity: 1 }).expect(400, {
      error: 'serial-tracked receipts require one unit serial per received unit',
    });

    mocks.transactionQueryRaw.mockResolvedValueOnce([{ receivedQty: 1 }]);
    await agent.post('/api/v1/receipts').send({
      purchaseOrderLineId: 'po_line_1', quantity: 1, units: [{ primary: '490154203237518' }],
    }).expect(201);
    expect(mocks.unitCreate.mock.calls[0][0].data).toMatchObject({ identity: '490154203237518', siteId: 'site_cs' });
    expect(mocks.unitIdentifierCreateMany.mock.calls[0][0].data[0]).toMatchObject({ kind: 'IMEI1', value: '490154203237518' });
    expect(mocks.stockTxnCreate.mock.calls[0][0].data).toMatchObject({ unitId: 'unit_1', qty: 1, type: 'RECEIPT' });
  });
});
