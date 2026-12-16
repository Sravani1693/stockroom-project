import ExcelJS from 'exceljs';
import type { RawRow } from './normalise';

function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') {
    if ('richText' in v) return v.richText.map((r) => r.text).join('');
    if ('result' in v) return cellText(v.result as ExcelJS.CellValue);
    if ('text' in v) return String((v as { text: unknown }).text);
    if (v instanceof Date) return v.toISOString();
  }
  return String(v);
}

/** Reads the first sheet; row 1 = headers. Everything is kept as text so nothing is silently coerced. */
export async function readStockFile(path: string): Promise<RawRow[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(path);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error('Workbook has no sheets');
  const headers: string[] = [];
  ws.getRow(1).eachCell({ includeEmpty: true }, (c, i) => { headers[i] = cellText(c.value).trim(); });
  const need = ['MODEL', 'BRAND', 'CAT', 'MRP', 'SERIALS', 'DEMO', 'DIST'];
  const missing = need.filter((h) => !headers.includes(h));
  if (missing.length) throw new Error(`Missing columns: ${missing.join(', ')}`);
  const rows: RawRow[] = [];
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const obj: RawRow = {};
    headers.forEach((h, i) => { if (h) obj[h] = cellText(row.getCell(i).value); });
    rows.push(obj);
  }
  return rows;
}
