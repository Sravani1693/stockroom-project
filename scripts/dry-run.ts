// No database or Redis needed. Shows what the loader WOULD do with the file.
import { readStockFile } from '../src/excel';
import { processAll } from '../src/normalise';

(async () => {
  const file = process.argv[2];
  if (!file) { console.error('usage: npm run dry-run -- path/to/ZD_STOCK_EXPORT_19NOV.xlsx'); process.exit(1); }
  const rows = await readStockFile(file);
  const res = processAll(rows);
  const by = (s: string) => res.filter((r) => r.status === s).length;
  console.log(`Rows read      : ${rows.length}`);
  console.log(`LOADED         : ${by('LOADED')}`);
  console.log(`CORRECTED      : ${by('CORRECTED')}`);
  console.log(`SKIPPED        : ${by('SKIPPED')}`);
  console.log(`Total          : ${by('LOADED') + by('CORRECTED') + by('SKIPPED')}`);
  console.log(`Units to create: ${res.reduce((n, r) => n + r.units.length, 0)} (placeholders: ${res.reduce((n, r) => n + r.units.filter((u) => u.placeholder).length, 0)})`);
  console.log(`Serials held   : ${res.reduce((n, r) => n + r.held.length, 0)}`);
  console.log('First 5 rows of the file:'); console.table(rows.slice(0, 5).map((r) => ({ MODEL: r.MODEL, BRAND: r.BRAND, CAT: r.CAT, MRP: r.MRP })));
})();
