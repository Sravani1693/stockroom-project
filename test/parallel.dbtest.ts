import argon2 from 'argon2';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server } from 'socket.io';
import { io as connect, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { prisma } from '../src/db';
import { attachLive } from '../src/live';

const ENTRIES = 50;
const PASSWORD = 'parallel-test-password';
const server = createServer(app);
const companyIds: string[] = [];
const sockets: Socket[] = [];
let live: Server;
let url: string;

// Each run works in companies of its own, so it never touches other data in the database.
async function createCompany() {
  const slug = `parallel-test-${randomUUID()}`;
  const company = await prisma.company.create({ data: { slug, name: slug } });
  companyIds.push(company.id);
  const email = `${slug}@example.test`;
  await prisma.staff.create({
    data: { companyId: company.id, email, name: 'Parallel Test', role: 'CENTRAL_STORE', passwordHash: await argon2.hash(PASSWORD) },
  });
  const login = await request(url).post('/api/v1/auth/login').send({ email, password: PASSWORD });
  expect(login.status).toBe(200);
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const [from, to] = await Promise.all(['A', 'B'].map((code) =>
    prisma.site.create({ data: { companyId: company.id, code, name: code } })));
  const product = await prisma.product.create({
    data: { companyId: company.id, key: 'item', brand: 'Test', category: 'Accessory', name: 'Item', tracking: 'QUANTITY' },
  });
  const post = (path: string, body: object = {}) => request(url).post(path).set('Cookie', cookie).send(body);
  return { cookie, from, to, product, post };
}

async function openScreen(cookie?: string) {
  const socket = connect(url, { extraHeaders: cookie ? { Cookie: cookie } : {}, forceNew: true, reconnection: false });
  sockets.push(socket);
  const events: Array<{ productId: string; siteIds: string[] }> = [];
  socket.on('stock:changed', (event) => events.push(event));
  await new Promise<void>((resolve, reject) => {
    socket.on('connect', resolve);
    socket.on('connect_error', reject);
  });
  return events;
}

/** Stock on hand as the screen shows it, and the sum of the ledger, for one item at one site. */
async function figures(company: Awaited<ReturnType<typeof createCompany>>, siteId: string) {
  const productId = company.product.id;
  const screen = await request(url).get('/api/v1/stock').query({ productId }).set('Cookie', company.cookie);
  const ledger = await prisma.stockTxn.aggregate({ where: { productId, siteId }, _sum: { qty: true }, _count: true });
  return {
    onHand: screen.body.sites.find((site: { id: string }) => site.id === siteId).qty as number,
    movementSum: ledger._sum.qty ?? 0,
    movements: ledger._count,
  };
}

describe('50 parallel entries on one item', () => {
  let company: Awaited<ReturnType<typeof createCompany>>;
  let other: Awaited<ReturnType<typeof createCompany>>;

  beforeAll(async () => {
    live = attachLive(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    company = await createCompany();
    other = await createCompany();
  });

  afterAll(async () => {
    sockets.forEach((socket) => socket.disconnect());
    await live?.close();
    const mine = { where: { companyId: { in: companyIds } } };
    await prisma.stockTxn.deleteMany(mine);
    await prisma.receiptLine.deleteMany(mine);
    await prisma.receipt.deleteMany(mine);
    await prisma.purchaseOrderLine.deleteMany(mine);
    await prisma.purchaseOrder.deleteMany(mine);
    await prisma.transfer.deleteMany(mine);
    await prisma.stockBalance.deleteMany(mine);
    await prisma.staff.deleteMany(mine);
    await prisma.product.deleteMany(mine);
    await prisma.site.deleteMany(mine);
    await prisma.company.deleteMany({ where: { id: { in: companyIds } } });
    await prisma.$disconnect();
  });

  it('saves every receipt, and stock equals the sum of its movements', async () => {
    const quantities = Array.from({ length: ENTRIES }, (_, index) => (index % 3) + 1);
    const expected = quantities.reduce((sum, quantity) => sum + quantity, 0);
    const order = await company.post('/api/v1/purchase-orders', {
      supplierName: 'Test', siteId: company.from.id, lines: [{ productId: company.product.id, orderedQty: expected }],
    });
    const purchaseOrderLineId = order.body.purchaseOrder.lines[0].id;
    const screens = [await openScreen(company.cookie), await openScreen(company.cookie)];
    const otherCompanyScreen = await openScreen(other.cookie);

    const responses = await Promise.all(quantities.map((quantity) =>
      company.post('/api/v1/receipts', { purchaseOrderLineId, quantity })));

    expect(responses.map((response) => response.status)).toEqual(Array(ENTRIES).fill(201));
    expect(await figures(company, company.from.id)).toEqual({ onHand: expected, movementSum: expected, movements: ENTRIES });

    for (const events of screens) {
      await expect.poll(() => events.length).toBe(ENTRIES);
      expect(events[0]).toEqual({ productId: company.product.id, siteIds: [company.from.id] });
    }
    expect(otherCompanyScreen).toEqual([]);
  });

  it('never sends out more than is in stock, and stock still equals the sum of its movements', async () => {
    const before = await figures(company, company.from.id);
    const quantity = 3; // 50 x 3 is more than the 99 in stock, so some must be refused
    const { companyId, id: productId } = company.product;
    const { id: createdById } = await prisma.staff.findFirstOrThrow({ where: { companyId } });
    const drafts = await prisma.transfer.createManyAndReturn({
      data: Array.from({ length: ENTRIES }, () => ({
        companyId, productId, fromSiteId: company.from.id, toSiteId: company.to.id, quantity, createdById,
      })),
    });

    const responses = await Promise.all(drafts.map(({ id }) => company.post(`/api/v1/transfers/${id}/dispatch`)));

    const sent = responses.filter((response) => response.status === 200).length;
    const refused = responses.filter((response) => response.status === 409).length;
    expect(sent).toBeGreaterThan(0);
    expect(sent + refused).toBe(ENTRIES);
    const after = await figures(company, company.from.id);
    expect(after.onHand).toBe(before.onHand - sent * quantity);
    expect(after.onHand).toBeGreaterThanOrEqual(0);
    expect(after.onHand).toBe(after.movementSum);
  });

  it('refuses a live connection without a session', async () => {
    await expect(openScreen()).rejects.toThrow('authentication required');
  });
});
