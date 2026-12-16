import { describe, it, expect } from 'vitest';
import { processAll, canonBrand, luhnOk, parseSpec } from '../src/normalise';

const row = (o: Record<string, string>) => ({ MODEL: '', BRAND: '', CAT: '', MRP: '', SERIALS: '', DEMO: '', DIST: '',
  Q_CS: '0', Q_HZ: '0', Q_AM: '0', Q_AL: '0', Q_GN: '0', Q_IN: '0', Q_MH: '0', Q_KN1: '0', Q_KN2: '0', ...o });

describe('normalise', () => {
  it('fixes brand short forms', () => { expect(canonBrand('Generi')).toBe('GENERIC'); expect(canonBrand('xyz')).toBeNull(); });
  it('treats three spellings of one phone as one product', () => {
    const k = ['A15 6/128 Blue', 'Blue A15 128GB 6GB', 'A15 (6GB+128GB) Blue'].map((m) => parseSpec(m, 'SOLARA'));
    expect(new Set(k.map((x) => `${x.base}|${x.ram}|${x.storage}|${x.colour}`)).size).toBe(1);
  });
  it('validates IMEI check digit (BRD sample IMEIs pass)', () => {
    expect(luhnOk('356938035643809')).toBe(true);
    expect(luhnOk('356938035643817')).toBe(true);
    expect(luhnOk('356938035643808')).toBe(false);
  });
  it('sets negative quantity to zero and says so', () => {
    const [r] = processAll([row({ MODEL: 'TC CABLE 1M', BRAND: 'Generic', CAT: 'ACC', MRP: '299', Q_HZ: '-1', Q_CS: '5' })]);
    expect(r.quantities.HZ).toBe(0);
    expect(r.corrections.join()).toMatch(/negative/);
  });
  it('creates placeholder units when serials are missing', () => {
    const [r] = processAll([row({ MODEL: 'A15 6/128 Blue', BRAND: 'Solara', CAT: 'MOBILE', MRP: '15999', Q_HZ: '3', Q_CS: '6', SERIALS: '356938035643809, 356938035643817' })]);
    expect(r.units).toHaveLength(9);
    expect(r.units.filter((u) => u.placeholder)).toHaveLength(7);
  });
  it('holds bad IMEIs instead of dropping them silently', () => {
    const [r] = processAll([row({ MODEL: 'A15 6/128 Blue', BRAND: 'Solara', CAT: 'MOBILE', Q_CS: '2', SERIALS: '356938035643808 35693803564382' })]);
    expect(r.held).toHaveLength(2);
  });
  it('marks a demo unit', () => {
    const [r] = processAll([row({ MODEL: 'Vivid 13 Pro 8/256 Blk', BRAND: 'Orbix', CAT: 'Smart Phone', MRP: '32999', Q_HZ: '2', DEMO: '1 at HZ' })]);
    expect(r.units.filter((u) => u.state === 'DEMO')).toHaveLength(1);
  });
  it('every row is accounted for and a second run gives the same report', () => {
    const rows = [row({ MODEL: 'A', BRAND: 'Pixo', CAT: 'ACC', Q_CS: '1' }), row({ MODEL: 'A', BRAND: 'Pixo', CAT: 'ACC', Q_CS: '2' }), row({ MODEL: '', BRAND: 'Pixo' })];
    const a = processAll(rows), b = processAll(rows);
    expect(a).toHaveLength(3);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.map((x) => x.status)).toEqual(['CORRECTED', 'SKIPPED', 'SKIPPED']);
  });
});
