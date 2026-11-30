import { describe, expect, it } from 'vitest';
import { makeDb } from './helpers.js';
import { naturalKey } from '../src/server/importers/keys.js';
import { amountPaise, bankSide, loadPayouts, parsePayoutList, payoutCheck, payoutDate, savePayouts } from '../src/server/metrics/payouts.js';
import { addOtherCost } from '../src/server/metrics/otherCosts.js';
import { loadPayments, paymentDay, paymentReport } from '../src/server/metrics/payments.js';
import { otherCostsReport, overview } from '../src/server/metrics/reports.js';

// Made-up amounts and references, laid out as the reader prints Meesho's list.
const HEAD = 'HEAD Payment Date|Order Amount|Platform Recovery;Ads Cost;Program Cost;Loan Settlements|Platform Compensation;Referral;Program Benefits|Net Amount/NEFT ID';
const LIST = [
  'ROWS 3',
  HEAD,
  '12 Nov 2026|₹10,000.00|– ₹300.50;₹0;– ₹2,000|₹0;₹0|₹7,699.50;UTRTEST0003',
  '11 Nov 2026|₹5,000.00|– ₹100;₹0;– ₹1,000|₹0;₹0|₹3,900.00;UTRTEST0002',
  'NEXT 2[javascript_tool:javascript_exec] 9 Nov 2026|– ₹50.00|₹0;₹0;– ₹1,000|₹20;₹0|– ₹1,030.00;UTRTEST0001',
  'END',
].join('\n');

/** Payment lines with no order behind them: a claim's profit is what it paid, an ads line's what it took. */
function seedLines(db, lines) {
  const imp = db.prepare("INSERT INTO imports (sha256, file_name, stored_path, status) VALUES (?, 'seed', 'x', 'committed')")
    .run(`seed-${Math.random()}`).lastInsertRowid;
  lines.forEach((l, i) => {
    db.prepare(`INSERT INTO settlement_lines (natural_key, platform, txn_type, payment_date, settlement_ref, sale_paise, refund_paise, commission_paise,
                shipping_paise, reverse_ship_paise, tax_withheld_paise, penalty_paise, claim_paise, ads_paise, net_paise, import_id, content_hash)
                VALUES (?, ?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, ?, ?, ?, ?, 'h')`)
      .run(naturalKey(l.platform, 'main', `${l.type}|${i}|${Math.random()}`), l.platform, l.type, l.date, l.ref ?? null,
        l.type === 'ads' ? 0 : l.paise, l.type === 'ads' ? l.paise : 0, l.paise, imp);
  });
}

describe("reading Meesho's payments list", () => {
  it('reads amounts and dates the way the page prints them', () => {
    expect(['₹12,345.67', '– ₹432.10', '₹0', '-₹1,234.56', '₹-20', '(₹5)', '₹1,00,000.5', 'abc', ''].map(amountPaise))
      .toEqual([1234567, -43210, 0, -123456, -2000, -500, 10000050, null, null]);
    expect(['26 Nov 2026', '3 Dec 2026', '2026-11-26', '31 Nov 2026', 'Nov 26'].map(payoutDate)).toEqual(['2026-11-26', '2026-12-03', '2026-11-26', null, null]);
  });

  it('splits each cell under its column, keeps every amount, and checks they add up to the net', () => {
    const list = parsePayoutList(LIST);
    expect([list.expected, list.rows.length, list.errors]).toEqual([3, 3, []]);
    expect(list.rows[0]).toEqual({
      date: '2026-11-12', ref: 'UTRTEST0003', net: 769950, extra: {},
      parts: { order: 1000000, ads: -30050, programCost: 0, loan: -200000, referral: 0, programBenefits: 0 },
    });
    // The browser tool's own label between two results is not a row.
    expect(list.rows[2]).toMatchObject({ date: '2026-11-09', net: -103000, parts: { order: -5000, loan: -100000, referral: 2000 } });
  });

  it('refuses a row that does not add up, or whose columns do not match, and keeps a column it does not know', () => {
    const list = parsePayoutList([
      HEAD,
      '12 Nov 2026|₹10,000.00|– ₹300.50;₹0;– ₹2,000|₹0;₹0|₹7,600.00;UTRTEST0003',
      '11 Nov 2026|₹5,000.00|– ₹100;– ₹1,000|₹0;₹0|₹3,900.00;UTRTEST0002',
    ].join('\n'));
    expect(list.rows).toEqual([]);
    expect(list.errors.map((e) => e.error)).toEqual([
      '2026-11-12: the amounts add up to ₹7,699.50, not the net amount ₹7,600.00',
      'the column "Platform Recovery / Ads Cost / Program Cost / Loan Settlements" has 2 values',
    ]);
    const wider = parsePayoutList(['HEAD Payment Date|Order Amount|Platform Recovery;Ads Cost;GST Recovery;Loan Settlements|Net Amount/NEFT ID',
      '12 Nov 2026|₹1,000|– ₹10;– ₹5;– ₹100|₹885;UTRX'].join('\n'));
    expect(wider.rows[0]).toMatchObject({ extra: { 'GST Recovery': -500 }, net: 88500 });
    expect(parsePayoutList('12 Nov 2026|₹1|₹0').errors[0].error).toMatch(/before the HEAD line/);
  });

  it('saves new payments, leaves known ones alone, and updates one Meesho changed', () => {
    const db = makeDb();
    const first = savePayouts(db, parsePayoutList(LIST));
    expect([first.ok, first.new, first.changed, first.unchanged, first.loanPaise, first.from, first.to]).toEqual([true, 3, 0, 0, 400000, '2026-11-09', '2026-11-12']);
    expect(savePayouts(db, parsePayoutList(LIST))).toMatchObject({ new: 0, changed: 0, unchanged: 3 });
    const changed = LIST.replace('– ₹2,000|₹0;₹0|₹7,699.50', '– ₹2,050|₹0;₹0|₹7,649.50');
    expect(savePayouts(db, parsePayoutList(changed))).toMatchObject({ new: 0, changed: 1, unchanged: 2 });
    expect(loadPayouts(db, { from: '2026-11-12' })).toMatchObject([{ date: '2026-11-12', loan: -205000, net: 764950, beforeLoan: 969950 }]);
    // Fewer rows than the page had is not ok, so the nightly run says so.
    const short = savePayouts(db, parsePayoutList(LIST.split('\n').slice(0, 3).join('\n')));
    expect([short.ok, short.missing]).toEqual([false, 2]);
    // A payment first seen without its NEFT ID is the same payment once the ID shows.
    savePayouts(db, parsePayoutList(`${HEAD}\n13 Nov 2026|₹100|₹0;₹0;₹0|₹0;₹0|₹100`));
    savePayouts(db, parsePayoutList(`${HEAD}\n13 Nov 2026|₹100|₹0;₹0;₹0|₹0;₹0|₹100;UTRTEST0004`));
    expect(loadPayouts(db, { from: '2026-11-13' }).map((p) => p.ref)).toEqual(['UTRTEST0004']);
  });
});

describe('what reached the bank', () => {
  function setup() {
    const db = makeDb();
    seedLines(db, [
      // 12 Nov: the order lines of one bank payment, and an ads line with its campaign number.
      { platform: 'meesho', type: 'claim', date: '2026-11-12', ref: 'UTRTEST0003', paise: 600000 },
      { platform: 'meesho', type: 'claim', date: '2026-11-12', ref: 'UTRTEST0003', paise: 400000 },
      { platform: 'meesho', type: 'ads', date: '2026-11-12', ref: '90000001', paise: -30050 },
      // 11 Nov: Meesho's file comes to ₹10 more than its own list.
      { platform: 'meesho', type: 'claim', date: '2026-11-11', ref: 'UTRTEST0002', paise: 501000 },
      { platform: 'meesho', type: 'ads', date: '2026-11-11', ref: '90000001', paise: -10000 },
      { platform: 'flipkart', type: 'claim', date: '2026-11-11', ref: 'NEFTTEST01', paise: 200000 },
    ]);
    savePayouts(db, parsePayoutList(LIST)); // 9 Nov is on the list, its file not imported
    return db;
  }

  it('shows a Meesho day as one bank payment, with the loan taken and what reached the bank', () => {
    const db = setup();
    const d = paymentDay(db, '2026-11-12');
    expect(d.bank.map((b) => [b.platform, b.ref, b.payments, b.net, b.loan, b.toBank, b.gap])).toEqual([['meesho', 'UTRTEST0003', 3, 969950, 200000, 769950, 0]]);
    expect([d.toBank, d.loanKept]).toEqual([769950, 200000]);
    const d11 = paymentDay(db, '2026-11-11');
    expect(d11.bank.map((b) => [b.platform, b.net, b.toBank, b.gap])).toEqual([['meesho', 491000, 390000, 1000], ['flipkart', 200000, 200000, 0]]);
    // A listed payment whose file is not in yet still shows, as not imported.
    expect(paymentDay(db, '2026-11-09').bank).toMatchObject([{ platform: 'meesho', noFile: true, payments: 0, loan: 100000, toBank: -103000 }]);
    // With a category picked, the list is left out.
    expect(paymentDay(db, '2026-11-12', { categoryId: 1 }).bankLeftOut).toMatchObject({ why: 'category' });
  });

  it('keeps a day whose order lines came with no bank reference as one payment, once the list has it', () => {
    const db = makeDb();
    seedLines(db, [
      { platform: 'meesho', type: 'claim', date: '2026-11-09', ref: null, paise: -1000 },
      { platform: 'meesho', type: 'claim', date: '2026-11-09', ref: null, paise: -2000 },
    ]);
    savePayouts(db, parsePayoutList(LIST));
    const d = paymentDay(db, '2026-11-09');
    expect(d.bank.map((b) => [b.ref, b.payments, b.net, b.loan, b.toBank, b.gap])).toEqual([['UTRTEST0001', 2, -3000, 100000, -103000, 0]]);
    expect(d.toBank).toBe(-103000);
  });

  it('takes the loan settlements off what reached the bank, not off the profit', () => {
    const db = setup();
    const r = paymentReport(db, { from: '2026-11-01', to: '2026-11-30' }, '2026-11-27');
    expect(r.total.net).toBe(969950 + 491000 + 200000);
    expect(r.total.profit).toBe(r.total.net);
    expect(r.bank).toMatchObject({ meeshoLoan: 400000, listed: 3, gap: 1000, gapDays: 1, withoutFile: 1, withoutFileNet: -3000 });
    // The bank got the list's amounts on listed days, and the Flipkart file's.
    expect(r.bank.reached).toBe(769950 + 390000 + -103000 + 200000);
    expect(bankSide(db, loadPayments(db), { platforms: ['flipkart'] }).leftOut).toEqual({ payouts: 3, loan: 400000, why: 'platform' });
  });

  it('gives the profit after every EMI in full, and the next one to expect', () => {
    const db = setup();
    addOtherCost(db, { kind: 'loan', label: 'Bank loan', rupees: 5000, repeats: 'monthly', times: 18, startDate: '2026-11-03' });
    addOtherCost(db, { kind: 'rent', label: 'Shop rent', rupees: 1000, startDate: '2026-11-05' });
    const f = { from: '2026-11-01', to: '2026-11-30' };
    const r = paymentReport(db, f, '2026-11-27');
    expect(r.emi).toMatchObject({ meeshoLoan: 400000, loans: 500000, total: 900000, otherCosts: 100000, next: { label: 'Bank loan', date: '2026-12-03' } });
    expect(r.emi.profitAfter).toBe(r.total.profit - 400000 - 500000 - 100000);
    expect(overview(db, f).emi.profitAfter).toBe(r.emi.profitAfter);
    const costs = otherCostsReport(db, f, '2026-11-27');
    expect(costs.profitAfterEmi).toBe(r.emi.profitAfter);
    expect(costs.meeshoLoan.days.map((d) => [d.date, d.loan])).toEqual([['2026-11-12', 200000], ['2026-11-11', 100000], ['2026-11-09', 100000]]);
  });

  it('tells the nightly run which listed payments have no file and where file and list disagree', () => {
    const db = setup();
    expect(payoutCheck(db, '2026-11-01')).toEqual({
      since: '2026-11-01', listedDays: 3, withoutFile: ['2026-11-09'], gaps: [{ date: '2026-11-11', fileMinusListRs: 10 }], loanSettlementsRs: 4000,
    });
  });
});
