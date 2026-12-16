/**
 * Pure cleaning rules for ZD_STOCK_EXPORT_19NOV.xlsx. No database, no Redis, no I/O,
 * so every rule can be unit-tested and the row report is identical on every run
 * (this is what makes "load twice, same result" true).
 */
export const SITE_CODES = ['CS', 'HZ', 'AM', 'AL', 'GN', 'IN', 'MH', 'KN1', 'KN2'] as const;
export type SiteCode = (typeof SITE_CODES)[number];
export type Category = 'MOBILE' | 'LAPTOP' | 'TV' | 'ACCESSORY';
export type RowStatus = 'LOADED' | 'CORRECTED' | 'SKIPPED';

export interface RawRow {
  MODEL?: unknown; BRAND?: unknown; CAT?: unknown; MRP?: unknown; SERIALS?: unknown;
  DEMO?: unknown; DIST?: unknown; [k: string]: unknown;
}
export interface PlannedUnit {
  identity: string;          // IMEI / serial, or PH-... for a placeholder
  serial2: string | null;
  siteCode: SiteCode;
  state: 'SEALED' | 'DEMO';
  placeholder: boolean;      // true = file had a quantity but no serial (open point 5)
  siteGuessed: boolean;      // file does not say which site a serial belongs to
}
export interface HeldSerial { value: string; reason: string }
export interface RowResult {
  rowNo: number;
  status: RowStatus;
  modelRaw: string;
  productKey: string | null;
  product: null | {
    key: string; brand: string; category: Category; name: string; ram: number | null;
    storage: number | null; colour: string | null; mrp: number | null;
    serialTracked: boolean; distributor: string | null;
  };
  quantities: Partial<Record<SiteCode, number>>;   // quantity-tracked items only
  units: PlannedUnit[];                            // serial-tracked items only
  held: HeldSerial[];                              // serials held for correction (rule 3)
  corrections: string[];                           // what we changed
  warnings: string[];                              // what we could not fix
  skipReason: string | null;
}

const BRANDS = ['PIXO', 'VOLTA', 'GENERIC', 'ZENMARK', 'SOLARA', 'ORBIX', 'MERIDIAN', 'KIRAN', 'TAVISH', 'CORVID', 'LUMIO'];
const COLOURS: Record<string, string> = {
  BLK: 'BLACK', BLACK: 'BLACK', WHT: 'WHITE', WHITE: 'WHITE', BLUE: 'BLUE', GOLD: 'GOLD', GREEN: 'GREEN',
  GRAPHITE: 'GRAPHITE', LAVENDER: 'LAVENDER', SILVER: 'SILVER', GREY: 'GREY', GRAY: 'GREY',
};

const s = (v: unknown): string => (v === null || v === undefined ? '' : String(v)).trim();

export function canonBrand(raw: string): string | null {
  const u = s(raw).toUpperCase();
  if (!u) return null;
  if (BRANDS.includes(u)) return u;
  const hit = BRANDS.filter((b) => u.length >= 3 && b.startsWith(u));   // "Generi", "Zenmar", "Volt"
  return hit.length === 1 ? hit[0] : null;
}

export function canonDistributor(raw: string): string | null {
  const u = s(raw).toUpperCase();
  if (!u) return null;
  if (u.includes('GOMTI')) return 'GOMTI INFOTECH';
  if (u.includes('AWADH')) return 'AWADH TELECOM DISTRIBUTORS';
  if (u.includes('GANGA')) return 'GANGA DIGITAL SUPPLY';
  if (u.includes('KANPUR') || u === 'KMA') return 'KANPUR MOBILE AGENCY';
  return u;
}

export function inferCategory(rawCat: string, model: string, hasImeiLikeSerial: boolean): { cat: Category; inferred: boolean } {
  const c = rawCat.toUpperCase();
  if (['MOBILE', 'MOB', 'SMART PHONE'].includes(c)) return { cat: 'MOBILE', inferred: false };
  if (['LAPTOP', 'LAP'].includes(c)) return { cat: 'LAPTOP', inferred: false };
  if (['TV', 'LED TV', 'TELEVISION'].includes(c)) return { cat: 'TV', inferred: false };
  if (['ACCESSORY', 'ACCESSORIES', 'ACC'].includes(c)) return { cat: 'ACCESSORY', inferred: false };
  const m = model.toUpperCase();
  if (/\b(BAG|CHARGER|CABLE|COVER|CASE|MOUSE|NECKBAND|EARBUDS|POWER BANK|CLEANER|WATCH|HDMI|GUARD|STAND)\b/.test(m)) return { cat: 'ACCESSORY', inferred: true };
  if (/^TV\b/.test(m)) return { cat: 'TV', inferred: true };
  if (/\bLAPTOP\b|\bI[3579]\b|\bR[3579]\b/.test(m)) return { cat: 'LAPTOP', inferred: true };
  if (hasImeiLikeSerial || /\d+\s*\/\s*\d+|\d+\s*GB/.test(m)) return { cat: 'MOBILE', inferred: true };
  return { cat: 'ACCESSORY', inferred: true };
}

/** Pulls RAM, storage, colour and base name out of "Blue A15 128GB 6GB", "A15 6/128 Blue", "Neo 5 (8GB+256GB) Blue". */
export function parseSpec(model: string, brand: string | null) {
  let m = ' ' + model.toUpperCase().replace(/\s+/g, ' ') + ' ';
  let ram: number | null = null, storage: number | null = null;
  const toGb = (n: string, unit?: string) => (unit && unit.toUpperCase() === 'TB' ? Number(n) * 1024 : Number(n));
  let x = m.match(/\(?\s*(\d+)\s*(GB|TB)?\s*[+\/]\s*(\d+)\s*(GB|TB)?\s*\)?/);   // 6/128 or (8GB+256GB)
  if (x) { ram = toGb(x[1], x[2]); storage = toGb(x[3], x[4]); m = m.replace(x[0], ' '); }
  else {
    const g = [...m.matchAll(/(\d+)\s*(GB|TB)/g)];                                // 128GB 6GB (any order)
    if (g.length) {
      const v = g.map((a) => toGb(a[1], a[2])).sort((a, b) => b - a);
      storage = v[0]; ram = v.length > 1 ? v[1] : null;
      for (const a of g) m = m.replace(a[0], ' ');
    }
  }
  let colour: string | null = null;
  const words = m.split(/\s+/).filter(Boolean).filter((w) => {
    if (COLOURS[w] && colour === null) { colour = COLOURS[w]; return false; }
    return w !== brand;
  });
  return { ram, storage, colour, base: words.join(' ') };
}

const GB = (n: number | null) => (n === null ? '' : n >= 1024 ? `${n / 1024}TB` : `${n}`);

export function luhnOk(n: string): boolean {
  let t = 0;
  [...n].reverse().forEach((ch, i) => {
    let d = Number(ch);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    t += d;
  });
  return t % 10 === 0;
}

function splitSerials(raw: string): string[] {
  return raw.split(/[,;\s]+/).map((t) => t.trim().toUpperCase()).filter(Boolean);
}

/** Context carried across rows, so the same file always produces the same report. */
export interface LoadContext { seenKeys: Map<string, number>; seenSerials: Map<string, number> }
export const newContext = (): LoadContext => ({ seenKeys: new Map(), seenSerials: new Map() });

export function processRow(raw: RawRow, rowNo: number, ctx: LoadContext): RowResult {
  const out: RowResult = {
    rowNo, status: 'LOADED', modelRaw: s(raw.MODEL), productKey: null, product: null,
    quantities: {}, units: [], held: [], corrections: [], warnings: [], skipReason: null,
  };
  const skip = (why: string): RowResult => ({ ...out, status: 'SKIPPED', skipReason: why });

  if (!out.modelRaw) return skip('MODEL is blank');

  // brand
  const brandRaw = s(raw.BRAND);
  const brand = canonBrand(brandRaw);
  if (!brand) return skip(`BRAND "${brandRaw}" not recognised`);
  if (brand !== brandRaw) out.corrections.push(`BRAND "${brandRaw}" -> ${brand}`);

  // quantities (negative -> 0, rule R11: stock never below zero)
  const qty: Partial<Record<SiteCode, number>> = {};
  for (const site of SITE_CODES) {
    const cell = raw['Q_' + site];
    const txt = s(cell);
    const n = txt === '' ? 0 : Number(txt);
    if (!Number.isFinite(n) || !Number.isInteger(n)) return skip(`Q_${site} "${txt}" is not a whole number`);
    if (n < 0) { out.corrections.push(`Q_${site} ${n} -> 0 (negative stock not allowed)`); qty[site] = 0; }
    else qty[site] = n;
  }

  // serial tokens
  const tokens = splitSerials(s(raw.SERIALS));
  const catInfo = inferCategory(s(raw.CAT), out.modelRaw, tokens.some((t) => /^\d{14,16}$/.test(t)));
  if (catInfo.inferred) out.corrections.push(`CAT "${s(raw.CAT)}" blank/unknown -> ${catInfo.cat} (inferred from model text)`);
  const category = catInfo.cat;
  const serialTracked = category !== 'ACCESSORY';

  // product identity
  const spec = parseSpec(out.modelRaw, brand);
  const name = serialTracked ? spec.base : out.modelRaw.toUpperCase().replace(/\s+/g, ' ').trim();
  const mrpTxt = s(raw.MRP);
  const mrp = mrpTxt && Number(mrpTxt) > 0 ? Number(mrpTxt) : null;
  // MRP is part of the identity: the file has the same accessory name at different MRPs and
  // different quantities, which are separate SKUs. Merging them would lose stock.
  const key = [brand, category, name, GB(spec.ram) && `${GB(spec.ram)}/${GB(spec.storage)}`, spec.colour ?? '', mrp ? `MRP${mrp}` : 'MRP?'].filter(Boolean).join('|');
  if (mrp === null) out.warnings.push('MRP missing or zero; loaded without MRP');
  out.productKey = key;
  out.product = {
    key, brand, category, name, ram: spec.ram, storage: spec.storage, colour: spec.colour, mrp,
    serialTracked, distributor: canonDistributor(s(raw.DIST)),
  };

  const first = ctx.seenKeys.get(key);
  if (first !== undefined) return skip(`Duplicate of row ${first} (same brand, category, model, variant, colour and MRP)`);
  ctx.seenKeys.set(key, rowNo);

  if (!serialTracked) {
    out.quantities = qty;
    if (tokens.length) out.warnings.push(`Serial numbers on a quantity-tracked accessory ignored: ${tokens.length}`);
    if (s(raw.DEMO)) out.warnings.push(`DEMO flag "${s(raw.DEMO)}" ignored for accessory`);
    return finish(out);
  }

  // validate serials (rule 3 and R28)
  const good: { id: string; serial2: string | null }[] = [];
  for (const t of tokens) {
    let id = t;
    if (category === 'MOBILE') {
      if (/^\d{16}$/.test(t) && luhnOk(t.slice(0, 15))) { id = t.slice(0, 15); out.corrections.push(`IMEI ${t} (16 digits) -> ${id}`); }
      else if (!/^\d{15}$/.test(t)) { out.held.push({ value: t, reason: `IMEI must be 15 digits (length is ${t.length})` }); continue; }
      else if (!luhnOk(t)) { out.held.push({ value: t, reason: 'IMEI fails check-digit test' }); continue; }
    } else if (!/^[A-Z0-9]{6,}$/.test(t)) { out.held.push({ value: t, reason: 'Serial must be 6+ letters/digits' }); continue; }
    const seen = ctx.seenSerials.get(id);
    if (seen !== undefined) { out.held.push({ value: id, reason: `Already used in row ${seen}` }); continue; }
    ctx.seenSerials.set(id, rowNo);
    good.push({ id, serial2: null });
  }
  if (out.held.length) out.warnings.push(`${out.held.length} serial(s) held for correction`);

  // build one slot per unit of stock, site by site
  const slots: SiteCode[] = [];
  for (const site of SITE_CODES) for (let i = 0; i < (qty[site] ?? 0); i++) slots.push(site);
  if (slots.length === 0) {
    out.warnings.push('Total quantity is 0; product loaded with no units');
    out.held.push(...good.map((g) => ({ value: g.id, reason: 'Quantity is 0 so no unit to attach to' })));
    return finish(out);
  }
  if (good.length > slots.length) {
    const extra = good.splice(slots.length);
    out.held.push(...extra.map((g) => ({ value: g.id, reason: 'More serials than quantity' })));
    out.warnings.push(`${extra.length} serial(s) beyond quantity held for review`);
  }

  // demo flag: "1", "Y" or "1 at HZ"
  const demoTxt = s(raw.DEMO).toUpperCase();
  let demoSite: SiteCode | null = null;
  if (demoTxt) {
    const at = demoTxt.match(/AT\s+([A-Z0-9]+)/);
    if (at && (SITE_CODES as readonly string[]).includes(at[1]) && (qty[at[1] as SiteCode] ?? 0) > 0) demoSite = at[1] as SiteCode;
    else if (at) out.warnings.push(`DEMO "${s(raw.DEMO)}": that site has no stock, demo flag not applied`);
    else if (demoTxt === '1' || demoTxt === 'Y') {
      demoSite = slots[0];
      out.corrections.push(`DEMO "${s(raw.DEMO)}" has no site; one demo unit placed at ${demoSite} (to confirm with client)`);
    } else out.warnings.push(`DEMO "${s(raw.DEMO)}" not understood; ignored`);
  }

  const demoIdx = demoSite ? slots.indexOf(demoSite) : -1;
  const counters: Partial<Record<SiteCode, number>> = {};
  slots.forEach((site, i) => {
    const real = good[i];
    counters[site] = (counters[site] ?? 0) + 1;
    out.units.push({
      identity: real ? real.id : `PH-${key}-${site}-${counters[site]}`,
      serial2: null, siteCode: site, state: i === demoIdx ? 'DEMO' : 'SEALED',
      placeholder: !real, siteGuessed: !!real,
    });
  });
  const ph = out.units.filter((u) => u.placeholder).length;
  if (ph) out.corrections.push(`${ph} unit(s) have no serial in the file; created as placeholders (open point 5)`);
  if (good.length) out.corrections.push(`${good.length} serial(s) placed at sites in order ${SITE_CODES.join(',')} because the file does not say which site each belongs to`);
  return finish(out);
}

function finish(r: RowResult): RowResult {
  r.status = r.corrections.length || r.held.length ? 'CORRECTED' : 'LOADED';
  return r;
}

export function processAll(rows: RawRow[]) {
  const ctx = newContext();
  return rows.map((r, i) => processRow(r, i + 2, ctx));   // +2: row 1 is the header in Excel
}
