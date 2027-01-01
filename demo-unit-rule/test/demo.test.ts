import request from 'supertest';
import crypto from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  session: { findUnique: vi.fn() },
  unit: { findFirst: vi.fn(), updateMany: vi.fn() },
  stockBalance: { updateMany: vi.fn() },
  stockTxn: { create: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock('../src/db', () => ({ prisma: db }));

import { app } from '../src/app';
import { sessionSecret } from '../src/auth';

const signed = 's:token.' + crypto.createHmac('sha256', sessionSecret()).update('token').digest('base64').replace(/=+$/, '');
const send = (url: string, body: object = {}) =>
  request(app).post(url).set('Cookie', `stockroom_session=${encodeURIComponent(signed)}`).send(body);
const unitIs = (state: string) => db.unit.findFirst.mockResolvedValue({ id: 'x', productId: 'p', siteId: 's', state });

describe('demo units', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.session.findUnique.mockResolvedValue({
      expiresAt: new Date(Date.now() + 60_000),
      staff: { id: 'u1', companyId: 'c1', role: 'CENTRAL_STORE', active: true, company: { slug: 'zenmark' } },
    });
    db.$transaction.mockImplementation((run: (tx: typeof db) => unknown) => run(db));
    db.unit.updateMany.mockResolvedValue({ count: 1 });
  });

  it('refuses to sell a demo unit and changes nothing', async () => {
    unitIs('DEMO');
    const res = await send('/api/v1/units/abc123/sell', { billNumber: 'B1' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('a demo unit cannot be sold as new');
    expect(db.unit.updateMany).not.toHaveBeenCalled();
    expect(db.stockTxn.create).not.toHaveBeenCalled();
  });

  it.each([['demo', 'DEMO'], ['sell', 'SOLD']])('%s takes a sealed unit off sale', async (action, state) => {
    unitIs('SEALED');
    const res = await send(`/api/v1/units/abc123/${action}`, { billNumber: 'B1' });
    expect(res.body).toEqual({ serial: 'ABC123', state });
    expect(db.stockTxn.create.mock.calls[0][0].data).toMatchObject({ qty: -1 });
  });

  it('writes no ledger entry if the unit changed meanwhile', async () => {
    unitIs('SEALED');
    db.unit.updateMany.mockResolvedValue({ count: 0 });
    expect((await send('/api/v1/units/abc123/sell', { billNumber: 'B1' })).status).toBe(409);
    expect(db.stockTxn.create).not.toHaveBeenCalled();
  });
});
