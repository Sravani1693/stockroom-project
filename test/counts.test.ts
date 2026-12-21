import request from 'supertest';
import cookieSignature from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  session: { findUnique: vi.fn() },
  product: { findFirst: vi.fn() },
  site: { findFirst: vi.fn() },
  stockBalance: { findUnique: vi.fn(), upsert: vi.fn() },
  stockTxn: { create: vi.fn() },
  stockCount: { create: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock('../src/db', () => ({ prisma: db }));

import { app } from '../src/app';
import { sessionSecret } from '../src/auth';

const signed = 's:token.' + cookieSignature.createHmac('sha256', sessionSecret()).update('token').digest('base64').replace(/=+$/, '');
const send = (url: string, body: object) =>
  request(app).post(url).set('Cookie', `stockroom_session=${encodeURIComponent(signed)}`).send(body);

describe('stock counts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.session.findUnique.mockResolvedValue({
      expiresAt: new Date(Date.now() + 60_000),
      staff: { id: 'u1', companyId: 'c1', role: 'CENTRAL_STORE', active: true, company: { slug: 'zenmark' } },
    });
    db.$transaction.mockImplementation((run: (tx: typeof db) => unknown) => run(db));
    db.product.findFirst.mockResolvedValue({ id: 'p1', tracking: 'QUANTITY' });
    db.site.findFirst.mockResolvedValue({ id: 's1' });
    db.stockBalance.findUnique.mockResolvedValue({ qty: 10 });
    db.stockCount.create.mockImplementation(({ data }) => ({ id: 'n1', ...data }));
  });

  it.each([[8, 'PENDING'], [10, 'NO_DIFFERENCE']])('counting %i gives %s and moves no stock', async (quantity, status) => {
    const res = await send('/api/v1/counts', { productId: 'p1', siteId: 's1', quantity });
    expect(res.body).toEqual({ id: 'n1', status });
    expect(db.stockTxn.create).not.toHaveBeenCalled();
    expect(db.stockBalance.upsert).not.toHaveBeenCalled();
  });

  it('approval creates one adjustment in the ledger', async () => {
    db.stockCount.findFirst.mockResolvedValue({
      id: 'n1', productId: 'p1', siteId: 's1', status: 'PENDING', countedQty: 8, systemQty: 10, missing: [], extra: [],
    });
    const res = await send('/api/v1/counts/n1/approve', { reason: 'miscount' });
    expect(res.status).toBe(200);
    expect(db.stockTxn.create).toHaveBeenCalledTimes(1);
    expect(db.stockTxn.create.mock.calls[0][0].data).toMatchObject({ qty: -2, type: 'ADJUSTMENT' });
  });

  it('a count with no difference cannot be approved', async () => {
    db.stockCount.findFirst.mockResolvedValue({ id: 'n1', status: 'NO_DIFFERENCE' });
    expect((await send('/api/v1/counts/n1/approve', { reason: 'miscount' })).status).toBe(409);
    expect(db.stockTxn.create).not.toHaveBeenCalled();
  });
});
