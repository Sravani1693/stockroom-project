import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { prisma } from './db';
import { loadQueue } from './queue';
import { ensureCompanyAndSites } from './loader';

const app = express();
const uploadDir = path.resolve(process.env.UPLOAD_DIR ?? './uploads');
fs.mkdirSync(uploadDir, { recursive: true });
const upload = multer({ dest: uploadDir, limits: { fileSize: 20 * 1024 * 1024 } });
const slug = process.env.DEFAULT_COMPANY_SLUG ?? 'zenmark';   // placeholder until login (Week 1/3 work) supplies the company

app.get('/api/v1/health', async (_req, res) => {
  try { await prisma.$queryRaw`SELECT 1`; res.json({ status: 'ok' }); }
  catch { res.status(503).json({ status: 'down' }); }
});

// Start a load: uploads the xlsx and queues a BullMQ job. Returns at once with the run id.
app.post('/api/v1/imports', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Send the .xlsx as multipart field "file"' });
  const { company } = await ensureCompanyAndSites(slug);
  const hash = crypto.createHash('sha256').update(fs.readFileSync(req.file.path)).digest('hex');
  const run = await prisma.loadRun.create({ data: { companyId: company.id, fileName: req.file.originalname, fileHash: hash } });
  await loadQueue.add('load', { runId: run.id, companyId: company.id, slug, filePath: req.file.path }, { attempts: 2, removeOnComplete: 100 });
  res.status(202).json({ runId: run.id, status: 'QUEUED' });
});

app.get('/api/v1/imports/:id', async (req, res) => {
  const run = await prisma.loadRun.findUnique({ where: { id: req.params.id } });
  if (!run) return res.status(404).json({ error: 'not found' });
  res.json(run);
});

// Row-by-row report. ?format=csv for Accounts to open in Excel (R39).
app.get('/api/v1/imports/:id/report', async (req, res) => {
  const run = await prisma.loadRun.findUnique({ where: { id: req.params.id } });
  if (!run) return res.status(404).json({ error: 'not found' });
  const rows = await prisma.loadRow.findMany({ where: { runId: run.id }, orderBy: { rowNo: 'asc' } });
  if (req.query.format === 'csv') {
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = ['row,status,model,product_key,corrections,warnings,held_serials,skip_reason'];
    for (const r of rows) {
      const n = r.notes as { corrections: string[]; warnings: string[]; held: { value: string; reason: string }[]; skipReason: string | null };
      lines.push([r.rowNo, r.status, esc(r.modelRaw), esc(r.productKey), esc(n.corrections.join('; ')), esc(n.warnings.join('; ')),
        esc(n.held.map((h) => `${h.value} (${h.reason})`).join('; ')), esc(n.skipReason)].join(','));
    }
    res.type('text/csv').attachment(`load-report-${run.id}.csv`).send(lines.join('\n'));
    return;
  }
  res.json({ summary: { status: run.status, totalRows: run.totalRows, loaded: run.loaded, corrected: run.corrected, skipped: run.skipped, sum: run.loaded + run.corrected + run.skipped }, rows });
});

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => console.log(`API on http://localhost:${port}`));
