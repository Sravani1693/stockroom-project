import argon2 from 'argon2';
import { prisma } from '../src/db';

type StagingAccount = { name: string; email: string; password: string; role: 'VIEWER' | 'CENTRAL_STORE' };

function readAccounts(): StagingAccount[] {
  const raw = process.env.STAGING_USERS_JSON;
  if (!raw) throw new Error('STAGING_USERS_JSON is required to seed staging accounts');
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('STAGING_USERS_JSON must be a non-empty JSON array');
  }

  const accounts = value.map((item, index) => {
    if (!item || typeof item !== 'object') throw new Error('Invalid staging account at index ' + index);
    const candidate = item as Record<string, unknown>;
    const name = typeof candidate.name === 'string' ? candidate.name.trim() : '';
    const email = typeof candidate.email === 'string' ? candidate.email.trim().toLowerCase() : '';
    const password = typeof candidate.password === 'string' ? candidate.password : '';
    const roleValue: unknown = candidate.role === undefined ? 'VIEWER' : candidate.role;
    if (!name || name.length > 100 || !/^\S+@\S+\.\S+$/.test(email) || email.length > 254 || password.length < 12 || password.length > 200) {
      throw new Error('Each staging account needs a name, valid email, and password of 12–200 characters');
    }
    if (roleValue !== 'VIEWER' && roleValue !== 'CENTRAL_STORE') {
      throw new Error('Each staging account role must be VIEWER or CENTRAL_STORE');
    }
    const role = roleValue as StagingAccount['role'];
    return { name, email, password, role };
  });
  if (new Set(accounts.map((account) => account.email)).size !== accounts.length) {
    throw new Error('STAGING_USERS_JSON contains duplicate email addresses');
  }
  return accounts;
}

async function seed(): Promise<void> {
  if (process.env.APP_ENV !== 'staging') {
    throw new Error('Refusing to run the staging seed outside APP_ENV=staging');
  }

  const accounts = readAccounts();
  const company = await prisma.company.upsert({
    where: { slug: 'zenmark' },
    update: { name: 'Zenmark Digital (Staging)' },
    create: { slug: 'zenmark', name: 'Zenmark Digital (Staging)' },
  });
  const siteRows = [
    { code: 'CS', name: 'Central Store' },
    { code: 'HZ', name: 'Hazratganj' },
  ];
  const sites = await Promise.all(siteRows.map((site) => prisma.site.upsert({
    where: { companyId_code: { companyId: company.id, code: site.code } },
    update: { name: site.name, active: true },
    create: { companyId: company.id, ...site },
  })));

  const demoProducts = [
    { key: 'staging|mobile|demo-phone-a', brand: 'StockRoom Demo', category: 'Mobile', name: 'Demo Phone A', quantities: [4, 2] },
    { key: 'staging|accessory|demo-charger-b', brand: 'StockRoom Demo', category: 'Accessory', name: 'Demo Charger B', quantities: [8, 3] },
  ];
  for (const demo of demoProducts) {
    const product = await prisma.product.upsert({
      where: { companyId_key: { companyId: company.id, key: demo.key } },
      update: {
        brand: demo.brand,
        category: demo.category,
        name: demo.name,
        tracking: 'QUANTITY',
        discontinued: false,
      },
      create: {
        companyId: company.id,
        key: demo.key,
        brand: demo.brand,
        category: demo.category,
        name: demo.name,
        tracking: 'QUANTITY',
      },
    });
    for (const [index, site] of sites.entries()) {
      const where = { productId_siteId: { productId: product.id, siteId: site.id } };
      const quantity = demo.quantities[index];
      const balance = await prisma.stockBalance.findUnique({
        where,
        select: { companyId: true, qty: true },
      });
      if (!balance) {
        await prisma.stockBalance.create({
          data: { companyId: company.id, productId: product.id, siteId: site.id, qty: quantity },
        });
      } else if (balance.companyId !== company.id) {
        throw new Error('A staging stock balance is assigned to another company');
      } else if (balance.qty !== quantity) {
        await prisma.stockBalance.update({ where, data: { qty: quantity, version: { increment: 1 } } });
      }
    }
  }

  // One serial-tracked model so the demo unit rule can be tried. Existing units keep their state.
  const phone = await prisma.product.upsert({
    where: { companyId_key: { companyId: company.id, key: 'staging|mobile|serial-phone' } },
    update: {},
    create: { companyId: company.id, key: 'staging|mobile|serial-phone', brand: 'StockRoom Demo', category: 'Mobile', name: 'Serial Phone', tracking: 'SERIAL' },
  });
  for (const identity of ['DEMOSERIAL001', 'DEMOSERIAL002']) {
    const existingUnit = await prisma.unit.findFirst({ where: { companyId: company.id, identity } });
    if (existingUnit) continue;
    await prisma.$transaction(async (tx) => {
      const unit = await tx.unit.create({ data: { companyId: company.id, productId: phone.id, siteId: sites[0].id, identity } });
      await tx.stockBalance.upsert({
        where: { productId_siteId: { productId: phone.id, siteId: sites[0].id } },
        create: { companyId: company.id, productId: phone.id, siteId: sites[0].id, qty: 1 },
        update: { qty: { increment: 1 } },
      });
      await tx.stockTxn.create({
        data: { companyId: company.id, productId: phone.id, siteId: sites[0].id, unitId: unit.id, qty: 1, type: 'OPENING', reason: 'Staging sample', idempotencyKey: `OPEN:${identity}` },
      });
    });
  }

  const accountEmails = accounts.map((account) => account.email);
  const removedAccounts = await prisma.staff.findMany({
    where: { companyId: company.id, email: { notIn: accountEmails }, active: true },
    select: { id: true },
  });
  if (removedAccounts.length) {
    const removedIds = removedAccounts.map((account) => account.id);
    await prisma.staff.updateMany({ where: { id: { in: removedIds } }, data: { active: false } });
    await prisma.session.deleteMany({ where: { staffId: { in: removedIds } } });
  }

  for (const account of accounts) {
    const existing = await prisma.staff.findUnique({ where: { email: account.email } });
    if (existing) {
      if (existing.companyId !== company.id) {
        throw new Error('A staging account email is already assigned to another company');
      }
      let passwordMatches = false;
      try {
        passwordMatches = await argon2.verify(existing.passwordHash, account.password);
      } catch {
        passwordMatches = false;
      }
      if (!passwordMatches || !existing.active) {
        await prisma.session.deleteMany({ where: { staffId: existing.id } });
      }
      await prisma.staff.update({
        where: { id: existing.id },
        data: {
          name: account.name,
          active: true,
          role: account.role,
          ...(!passwordMatches ? { passwordHash: await argon2.hash(account.password, { type: argon2.argon2id }) } : {}),
        },
      });
      continue;
    }
    const passwordHash = await argon2.hash(account.password, { type: argon2.argon2id });
    await prisma.staff.create({
      data: {
        companyId: company.id,
        name: account.name,
        email: account.email,
        passwordHash,
        role: account.role,
      },
    });
  }

  console.log('Staging sample data and ' + accounts.length + ' account(s) are ready.');
}

seed()
  .catch((error: unknown) => {
    console.error('Staging seed failed:', error instanceof Error ? error.message : 'unknown error');
    process.exitCode = 1;
  })
  .finally(async () => { await prisma.$disconnect(); });
