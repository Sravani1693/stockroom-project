// Loads a file straight into the database (no Redis). Handy for a first test and for CI.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { prisma } from '../src/db';
import { ensureCompanyAndSites, runLoad } from '../src/loader';

(async () => {
  const file = process.argv[2];
  if (!file) { console.error('usage: npm run load:file -- path/to/file.xlsx'); process.exit(1); }
  const { company } = await ensureCompanyAndSites(process.env.DEFAULT_COMPANY_SLUG ?? 'zenmark');
  const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const run = await prisma.loadRun.create({ data: { companyId: company.id, fileName: file, fileHash: hash } });
  await runLoad(run.id, company.id, file, company.slug, (d, t) => console.log(`${d}/${t}`));
  console.log(await prisma.loadRun.findUnique({ where: { id: run.id } }));
  await prisma.$disconnect();
})();
