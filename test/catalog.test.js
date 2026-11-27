import fs from 'fs';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/server/db/db.js';
import { syncCatalog } from '../src/server/catalog/sync.js';
import { SEED_COSTS } from '../src/server/seed/costs.js';
import { normCode } from '../src/server/catalog/sku.js';
import { makeDb } from './helpers.js';
import { addCode } from '../src/server/catalog/manage.js';

const LISTER = 'F:/Claude/Flipkart';
const hasLister = fs.existsSync(`${LISTER}/data/paths`);

describe.skipIf(!hasLister)("against the seller's real lister data", () => {
  const db = openDb(':memory:');
  syncCatalog(db, { flipkartDir: LISTER, meeshoDir: 'F:/Claude/Meesho' });

  it('resolves every SKU in both ledgers to a known code', () => {
    const unresolved = db.prepare('SELECT DISTINCT code FROM listings WHERE code NOT IN (SELECT raw FROM v_code_resolved)').all();
    expect(unresolved).toEqual([]);
  });

  it('gives every catalog code a cost, and the seeded figure for each', () => {
    expect(db.prepare('SELECT code FROM sku_codes WHERE code NOT IN (SELECT code FROM costs)').all()).toEqual([]);
    const cost = db.prepare('SELECT cost_paise FROM costs WHERE code = ?');
    for (const [code, rupees] of Object.entries(SEED_COSTS)) {
      const row = cost.get(normCode(code));
      if (row) expect(row.cost_paise).toBe(rupees * 100);
    }
  });

  it('puts all three organiser pack sizes and their SET codes on one shelf', () => {
    const rows = db.prepare(`SELECT r.code, r.qty, r.stock_item_id FROM pack_recipes r
                              WHERE r.code IN ('WH_1MFO','WH_MFO','WH_4MFO','WH_MFO_SET_1','WH_MFO_SET','WH_MFO_SET_4')`).all();
    expect(new Set(rows.map((r) => r.stock_item_id)).size).toBe(1);
    expect(Object.fromEntries(rows.map((r) => [r.code, r.qty]))).toEqual({
      WH_1MFO: 1, WH_MFO: 2, WH_4MFO: 4, WH_MFO_SET_1: 1, WH_MFO_SET: 2, WH_MFO_SET_4: 4,
    });
  });

  it('keeps the 40x60 and 60x90 PVC covers on separate shelves', () => {
    const a = db.prepare("SELECT stock_item_id FROM pack_recipes WHERE code = 'TC_BT'").get();
    const b = db.prepare("SELECT stock_item_id FROM pack_recipes WHERE code = 'TC_60*90_BT'").get();
    expect(a.stock_item_id).not.toBe(b.stock_item_id);
  });

  it('adds the codes first seen in the sample files, each with its cost and shelf', () => {
    const row = (code) => db.prepare(`SELECT cat.product_slug, (SELECT cost_paise FROM costs WHERE code = cat.code) AS cost, r.stock_item_id, r.qty
      FROM v_catalog cat JOIN pack_recipes r ON r.code = cat.code WHERE cat.code = ?`).get(code);
    expect(row('WH_NG')).toMatchObject({ cost: 10000, qty: 2 });
    expect(row('TC_NP')).toMatchObject({ cost: 5500, qty: 1 });
    expect(row('TC_NBG')).toMatchObject({ cost: 5500 });
    expect(row('PROBE')).toMatchObject({ cost: 10500 });
    // Two roll lengths of one print: one product, two shelves.
    expect(row('SL_GRF').product_slug).toBe(row('SL_5_GRF').product_slug);
    expect(row('SL_GRF').stock_item_id).not.toBe(row('SL_5_GRF').stock_item_id);
    expect([row('SL_GRF').cost, row('SL_5_GRF').cost]).toEqual([18000, 9000]);
    // The old Mauve codes still share the Mauve shelf.
    expect(row('WH_P4').stock_item_id).toBe(row('WH_P').stock_item_id);
  });

  it("takes each piece of a colour-combo pack off that colour's own shelf", () => {
    const recipe = (code) => db.prepare('SELECT stock_item_id AS shelf, qty FROM pack_recipes WHERE code = ? ORDER BY stock_item_id').all(code);
    const pack = (...singles) => singles.map((s) => ({ shelf: recipe(s)[0].shelf, qty: 1 })).sort((a, b) => a.shelf - b.shelf);
    expect(recipe('BBC_P+SK')).toEqual(pack('BBC_P', 'BBC_SK'));
    expect(recipe('BBC_P+BR')).toEqual(pack('BBC_P', 'BBC_BR'));
    expect(recipe('BBC_SK+BR')).toEqual(pack('BBC_SK', 'BBC_BR'));
    expect(recipe('BTC_H_2_SK+PK')).toEqual(pack('BTC_H_P', 'BTC_H_SK'));
    expect(recipe('BTC_H_2_P+OWT')).toEqual(pack('BTC_H_P', 'BTC_H_OW'));
    expect(recipe('BTC_H_2_SK+OWT')).toEqual(pack('BTC_H_SK', 'BTC_H_OW'));
    expect(recipe('BTC_H_3_ALL')).toEqual(pack('BTC_H_P', 'BTC_H_SK', 'BTC_H_OW'));
    expect(db.prepare("SELECT COUNT(*) AS n FROM recipe_todo WHERE reason LIKE 'Pack of different designs%'").get().n).toBe(0);
  });

  it('is safe to run twice', () => {
    const again = syncCatalog(db, { flipkartDir: LISTER, meeshoDir: 'F:/Claude/Meesho' });
    expect(again).toMatchObject({ products: 0, codes: 0, costs: 0, recipes: 0 });
  });
});

describe('set listings that only the SKU ledger still knows', () => {
  // Since 31 October 2026 the listers' variation paths carry the plain codes (WH_MFO,
  // not WH_MFO_SET), so the older _SET listings are left only in used_skus.json.
  const paths = [{
    id: 'wall-hanging-organizer-black-floral', name: 'Wall Hanging Organizer (black floral, 10x30 in)',
    vertical: 'Hanging Organizers', skuPattern: 'WH_MFO/{X}', meesho: { sellingPrice: '200' },
    variants: [
      { key: 'pack2', label: 'Pack of 2 - 10 x 30 inch', skuPattern: 'WH_MFO/{X}', packOf: '2', mrp: '599', sellingPrice: '289' },
      { key: 'pack1', label: 'Pack of 1 - 10 x 30 inch', axis: 'Number of Holders', skuPattern: 'WH_1MFO/{X}', packOf: '1', mrp: '399', sellingPrice: '199' },
      { key: 'pack4', label: 'Pack of 4 - 10 x 30 inch', axis: 'Number of Holders', skuPattern: 'WH_4MFO/{X}', packOf: '4' },
    ],
  }];
  const ledgers = [{ source: 'test', skus: ['WH_MFO/1', 'WH_MFO_SET/2', 'WH_MFO_SET_1/3', 'WH_MFO_SET_4/4', 'WH_MFO_SET_3/5', 'ZZ_SET/6'] }];
  const costs = { WH_1MFO: 60, WH_MFO: 120, WH_4MFO: 240, WH_MFO_SET: 120, WH_MFO_SET_1: 60 };
  const db = openDb(':memory:');
  syncCatalog(db, { paths, ledgers, costs });
  const code = (c) => db.prepare(`SELECT s.variant_id, s.is_set_listing, s.flipkart_price_paise, s.meesho_price_paise, r.stock_item_id, r.qty,
      (SELECT cost_paise FROM costs WHERE code = s.code) AS cost
    FROM sku_codes s LEFT JOIN pack_recipes r ON r.code = s.code WHERE s.code = ?`).get(c);

  it('puts each one on its twin pack size and shelf', () => {
    expect(code('WH_MFO_SET')).toMatchObject({ variant_id: code('WH_MFO').variant_id, is_set_listing: 1, qty: 2, flipkart_price_paise: 28900 });
    expect(code('WH_MFO_SET_1')).toMatchObject({ variant_id: code('WH_1MFO').variant_id, is_set_listing: 1, qty: 1, flipkart_price_paise: 19900 });
    expect(code('WH_MFO_SET_4')).toMatchObject({ variant_id: code('WH_4MFO').variant_id, is_set_listing: 1, qty: 4 });
    const shelves = ['WH_1MFO', 'WH_MFO', 'WH_4MFO', 'WH_MFO_SET_1', 'WH_MFO_SET', 'WH_MFO_SET_4'].map((c) => code(c).stock_item_id);
    expect(new Set(shelves).size).toBe(1);
  });

  it('keeps the Meesho price off a set listing, which only Flipkart has', () => {
    expect(code('WH_MFO').meesho_price_paise).toBe(20000);
    expect(code('WH_MFO_SET').meesho_price_paise).toBeNull();
  });

  it('takes costs from the cost sheet only, never from the twin', () => {
    expect(code('WH_MFO_SET').cost).toBe(12000);
    expect(code('WH_MFO_SET_1').cost).toBe(6000);
    expect(code('WH_MFO_SET_4').cost).toBeNull();
  });

  it('leaves a set code with no twin unknown', () => {
    const unresolved = db.prepare('SELECT code FROM listings WHERE code NOT IN (SELECT raw FROM v_code_resolved) ORDER BY code').all();
    expect(unresolved.map((r) => r.code)).toEqual(['WH_MFO_SET_3', 'ZZ_SET']);
  });

  it('leaves alone a set code the seller already mapped as an alias', () => {
    const own = openDb(':memory:');
    syncCatalog(own, { paths, ledgers: [], costs });
    own.prepare("INSERT INTO sku_aliases (alias, code, confirmed) VALUES ('WH_MFO_SET', 'WH_4MFO', 1)").run();
    syncCatalog(own, { paths, ledgers, costs });
    expect(own.prepare("SELECT code FROM v_code_resolved WHERE raw = 'WH_MFO_SET'").all()).toEqual([{ code: 'WH_4MFO' }]);
  });

  it('is safe to run twice', () => {
    expect(syncCatalog(db, { paths, ledgers, costs })).toMatchObject({ codes: 0, recipes: 0, costs: 0 });
  });
});

describe('packs of different designs', () => {
  // As the lister writes them: each single in a path of its own, the pack in one of its
  // own, and a variation path listing them side by side with one brand colour per piece.
  const single = (id, code, colour) => ({
    id, name: `Baby Blanket with Cap (${colour.toLowerCase()}, 29 x 48 in)`, vertical: 'Blanket', skuPattern: `${code}/{X}`,
    variants: [{ key: id, label: `${colour} — 29 x 48 inch`, skuPattern: `${code}/{X}`, packOf: '1', brandColor: [colour] }],
  });
  const packVariant = { key: 'pack2-pink-sky-blue', label: 'Pack of 2 — Pink + Sky Blue (29 x 48 inch each)', skuPattern: 'BBC_P+SK/{X}', packOf: '2', brandColor: ['Pink', 'Sky Blue'] };
  const lone = [
    single('baby-blanket-cap-pink', 'BBC_P', 'Pink'),
    single('baby-blanket-cap-sky-blue', 'BBC_SK', 'Sky Blue'),
    { id: 'baby-blanket-cap-2-pink-sky-blue', name: 'Baby Blanket with Cap (pack of 2 — pink + sky blue, 29 x 48 in each)', vertical: 'Blanket', skuPattern: 'BBC_P+SK/{X}', variants: [packVariant] },
  ];
  const variation = {
    id: 'baby-blanket-cap-variation', name: 'Baby Blanket with Cap variation (pink, sky blue + a pair)', vertical: 'Blanket', skuPattern: 'BBC_P/{X}',
    variants: [lone[0].variants[0], { ...lone[1].variants[0], axis: 'Brand Color' }, { ...packVariant, axis: 'Brand Color' }],
  };
  const sync = (db, paths) => syncCatalog(db, { paths, ledgers: [], costs: {} });
  const recipe = (db, code) => db.prepare(`SELECT si.key, r.qty FROM pack_recipes r JOIN stock_items si ON si.id = r.stock_item_id
    WHERE r.code = ? ORDER BY si.key`).all(code);
  const todo = (db, code) => db.prepare('SELECT reason FROM recipe_todo WHERE code = ?').get(code)?.reason ?? null;
  const packShelves = (db) => db.prepare("SELECT COUNT(*) AS n FROM stock_items WHERE key LIKE 'baby-blanket-cap-2-pink-sky-blue|%'").get().n;
  const fromPieces = [{ key: 'baby-blanket-cap-pink|pink29x48inch', qty: 1 }, { key: 'baby-blanket-cap-sky-blue|skyblue29x48inch', qty: 1 }];
  const ownShelf = [{ key: 'baby-blanket-cap-2-pink-sky-blue|pinkskyblue29x48incheach', qty: 2 }];

  it("takes one piece off each colour's shelf and has no shelf of its own", () => {
    const db = openDb(':memory:');
    sync(db, [...lone, variation]);
    expect(recipe(db, 'BBC_P+SK')).toEqual(fromPieces);
    expect(packShelves(db)).toBe(0);
    expect(todo(db, 'BBC_P+SK')).toBeNull();
    expect(sync(db, [...lone, variation])).toMatchObject({ recipes: 0, stockItems: 0, todo: 0 });
  });

  it('keeps a shelf of its own, and asks, when no path names its pieces', () => {
    const db = openDb(':memory:');
    sync(db, lone);
    expect(recipe(db, 'BBC_P+SK')).toEqual(ownShelf);
    expect(todo(db, 'BBC_P+SK')).toMatch(/^Pack of different designs/);
  });

  it('moves the shelf of its own an older sync made onto the pieces, and removes that shelf', () => {
    const db = openDb(':memory:');
    sync(db, lone);
    sync(db, [...lone, variation]);
    expect(recipe(db, 'BBC_P+SK')).toEqual(fromPieces);
    expect(packShelves(db)).toBe(0);
    expect(todo(db, 'BBC_P+SK')).toBeNull();
  });

  it('leaves alone a shelf of its own that holds stock, and a recipe the seller changed', () => {
    const counted = openDb(':memory:');
    sync(counted, lone);
    counted.prepare(`INSERT INTO stock_moves (stock_item_id, qty, kind, move_date)
      SELECT stock_item_id, 5, 'opening', '2026-11-01' FROM pack_recipes WHERE code = 'BBC_P+SK'`).run();
    sync(counted, [...lone, variation]);
    expect(recipe(counted, 'BBC_P+SK')).toEqual(ownShelf);

    const changed = openDb(':memory:');
    sync(changed, lone);
    changed.prepare("UPDATE pack_recipes SET qty = 1 WHERE code = 'BBC_P+SK'").run(); // counted in packs
    sync(changed, [...lone, variation]);
    expect(recipe(changed, 'BBC_P+SK')).toEqual([{ ...ownShelf[0], qty: 1 }]);
  });
});

describe('adding a new SKU code', () => {
  it('creates product, variant, shelf and cost, and refuses a duplicate', () => {
    const db = makeDb();
    addCode(db, { code: 'cushion_red', costRupees: 95, newProductName: 'Cushion Cover (red)', categoryName: 'Cushion Covers', variantLabel: 'Single', packOf: 1 });
    expect(db.prepare("SELECT cost_paise FROM costs WHERE code = 'CUSHION_RED'").get().cost_paise).toBe(9500);
    expect(db.prepare("SELECT qty FROM pack_recipes WHERE code = 'CUSHION_RED'").get().qty).toBe(1);
    expect(() => addCode(db, { code: 'CUSHION_RED', costRupees: 1 })).toThrow(/already/);
    expect(() => addCode(db, { code: 'X/123', costRupees: 1 })).toThrow(/without the listing number/);
  });
});
