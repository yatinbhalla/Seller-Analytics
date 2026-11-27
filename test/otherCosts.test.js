import { describe, expect, it } from 'vitest';
import { makeDb } from './helpers.js';
import { naturalKey } from '../src/server/importers/keys.js';
import {
  addOtherCost, listOtherCosts, otherCostsIn, paymentsUpTo, removeOtherCost, splitPayment, updateOtherCost,
} from '../src/server/metrics/otherCosts.js';
import { otherCostsReport, overview, pnl } from '../src/server/metrics/reports.js';
import { paymentReport } from '../src/server/metrics/payments.js';

/** Payment lines that need no order or cost price: a claim's profit is what it paid. */
function seedClaims(db, claims) {
  const imp = db.prepare("INSERT INTO imports (sha256, file_name, stored_path, status) VALUES (?, 'seed', 'x', 'committed')")
    .run(`seed-${Math.random()}`).lastInsertRowid;
  claims.forEach((c, i) => {
    db.prepare(`INSERT INTO settlement_lines (natural_key, platform, txn_type, payment_date, sale_paise, refund_paise, commission_paise,
                shipping_paise, reverse_ship_paise, tax_withheld_paise, penalty_paise, claim_paise, ads_paise, net_paise, import_id, content_hash)
                VALUES (?, ?, 'claim', ?, 0, 0, 0, 0, 0, 0, 0, ?, 0, ?, ?, 'h')`)
      .run(naturalKey(c.platform, 'main', `claim|${i}`), c.platform, c.date, c.paise, c.paise, imp);
  });
}

const row = (c) => ({ repeats: 'once', times: null, end_date: null, borrowed_paise: null, ...c });
const dates = (c, until) => paymentsUpTo(row(c), until).map((p) => p.date);

/** Walks a breakdown: every subtotal must equal the steps before it. */
function checkAddsUp(steps) {
  let running = 0;
  for (const s of steps) {
    if (s.subtotal) expect([s.label, running]).toEqual([s.label, s.value]);
    else running += s.value;
  }
}

describe('when other costs are paid', () => {
  it('every month on the same day, or the month’s last day when it is shorter', () => {
    expect(dates({ repeats: 'monthly', start_date: '2026-01-31', times: 4 }, '2030-01-01')).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
    expect(dates({ repeats: 'monthly', start_date: '2028-01-31', times: 2 }, '2030-01-01')).toEqual(['2028-01-31', '2028-02-29']);
    expect(dates({ repeats: 'monthly', start_date: '2026-11-15' }, '2027-02-14')).toEqual(['2026-11-15', '2026-12-15', '2027-01-15']);
  });

  it('every week or day, until the last date, and never after today', () => {
    expect(dates({ repeats: 'weekly', start_date: '2026-11-02' }, '2026-11-23')).toEqual(['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23']);
    expect(dates({ repeats: 'daily', start_date: '2026-11-01', end_date: '2026-11-03' }, '2026-12-01')).toEqual(['2026-11-01', '2026-11-02', '2026-11-03']);
    expect(dates({ start_date: '2026-11-20' }, '2026-11-19')).toEqual([]);
    expect(dates({ start_date: '2026-11-20' }, '2026-11-20')).toEqual(['2026-11-20']);
  });
});

describe('a loan', () => {
  // ₹50,000 reached the bank; 12 EMIs of ₹4,700 repay ₹56,400.
  const loan = row({ kind: 'loan', repeats: 'monthly', start_date: '2026-01-05', times: 12, amount_paise: 470000, borrowed_paise: 5000000 });

  it('counts only its interest and fees as a cost, spread over the EMIs to the paisa', () => {
    const parts = Array.from({ length: 12 }, (_, k) => splitPayment(loan, k));
    expect(parts.reduce((a, p) => a + p.cost, 0)).toBe(640000);
    expect(parts.reduce((a, p) => a + p.repaid, 0)).toBe(5000000);
    expect(parts.map((p) => p.cost)).toEqual([53334, 53334, 53334, 53334, 53333, 53333, 53333, 53333, 53333, 53333, 53333, 53333]);
    expect(parts.every((p) => p.paid === 470000 && p.cost + p.repaid === 470000)).toBe(true);
  });

  it('shows how far it has got', () => {
    const db = makeDb();
    addOtherCost(db, { kind: 'loan', label: 'Meesho Instant Cash', platform: 'meesho', rupees: 4700, borrowedRupees: 50000, repeats: 'monthly', times: 12, startDate: '2026-01-05' });
    const [c] = listOtherCosts(db, '2026-03-10');
    expect([c.paidCount, c.planned, c.next, c.lastDate, c.status]).toEqual([3, 12, '2026-04-05', '2026-12-05', 'running']);
    expect(c.sofar).toEqual({ paid: 1410000, cost: 160002, repaid: 1249998, unsplit: 0 });
    expect(c.loan).toEqual({ extra: 640000, perEmi: 53333, total: 5640000, interestKnown: true });
    expect(listOtherCosts(db, '2027-01-01')[0].status).toBe('finished');
    expect(listOtherCosts(db, '2025-12-31')[0].status).toBe('upcoming');
  });
});

describe('entering a cost', () => {
  const rent = { kind: 'rent', label: 'Shop rent', rupees: 8000, repeats: 'monthly', startDate: '2026-04-01' };

  it('refuses what cannot be worked out', () => {
    const db = makeDb();
    const err = (input) => { try { addOtherCost(db, input); return null; } catch (e) { return e.message; } };
    expect(err({ ...rent, label: ' ' })).toMatch(/name/);
    expect(err({ ...rent, rupees: 0 })).toMatch(/more than ₹0/);
    expect(err({ ...rent, startDate: '2026-02-30' })).toMatch(/real date/);
    expect(err({ ...rent, kind: 'snacks' })).toMatch(/what the cost is for/);
    expect(err({ ...rent, endDate: '2026-03-01' })).toMatch(/before the first payment/);
    expect(err({ ...rent, kind: 'loan', borrowedRupees: 50000 })).toMatch(/number of EMIs/);
    expect(err({ ...rent, kind: 'loan', times: 6, borrowedRupees: 50000 })).toMatch(/add up to ₹48,000, less than the ₹50,000/);
    expect(err({ ...rent, kind: 'loan', times: 12, borrowedRupees: -5 })).toMatch(/more than ₹0, or left empty/);
    expect(db.prepare('SELECT COUNT(*) AS n FROM other_costs').get().n).toBe(0);
  });

  it('takes a loan whose amount received is not known yet: its EMIs are paid out, their interest waits', () => {
    const db = makeDb();
    // A bank loan: 18 EMIs on the 3rd, the first one paid.
    addOtherCost(db, { kind: 'loan', label: 'Bank loan', rupees: 5000, repeats: 'monthly', times: 18, startDate: '2026-11-03' });
    const oc = otherCostsIn(db, {}, '2026-11-27');
    expect([oc.payments, oc.counted, oc.paid, oc.cost, oc.repaid, oc.unsplit]).toEqual([1, 0, 500000, 0, 0, 500000]);
    const [c] = listOtherCosts(db, '2026-11-27');
    expect([c.paidCount, c.planned, c.next, c.lastDate]).toEqual([1, 18, '2026-12-03', '2028-04-03']);
    expect(c.loan).toEqual({ extra: null, perEmi: null, total: 9000000, interestKnown: false });
    expect(c.sofar).toEqual({ paid: 500000, cost: 0, repaid: 0, unsplit: 500000 });

    seedClaims(db, [{ platform: 'meesho', date: '2026-11-10', paise: 2000000 }]);
    const f = { from: '2026-11-01', to: '2026-11-30' };
    // No cost to show yet, so the breakdown ends as it did; the EMI is in the profit after EMI.
    expect(pnl(db, f, '2026-11-27').total.steps.at(-1).label).toBe('= Profit');
    const pay = paymentReport(db, f, '2026-11-27');
    expect([pay.emi.loans, pay.emi.total, pay.emi.profitAfter]).toEqual([500000, 500000, 2000000 - 500000]);
    expect(pay.emi.next).toEqual({ label: 'Bank loan', date: '2026-12-03', amount: 500000, also: 0 });
    // A platform picked leaves the whole-business loan out, and says so.
    const meesho = paymentReport(db, { ...f, platforms: ['meesho'] }, '2026-11-27');
    expect([meesho.emi.profitAfter, meesho.emi.next, meesho.emi.leftOut]).toEqual([2000000, null, { paid: 500000, why: 'platform' }]);
  });

  it('can be changed, stopped and removed', () => {
    const db = makeDb();
    const { id } = addOtherCost(db, rent);
    updateOtherCost(db, id, { ...rent, rupees: 9000, endDate: '2026-06-30' });
    expect(otherCostsIn(db, {}, '2026-12-31').rows.map((r) => [r.date, r.paid])).toEqual([['2026-04-01', 900000], ['2026-05-01', 900000], ['2026-06-01', 900000]]);
    removeOtherCost(db, id);
    expect(otherCostsIn(db, {}, '2026-12-31').payments).toBe(0);
    expect(() => removeOtherCost(db, id)).toThrow(/no such cost/);
    expect(() => updateOtherCost(db, 999, rent)).toThrow(/no such cost/);
  });
});

describe('other costs in a range', () => {
  function setup() {
    const db = makeDb();
    addOtherCost(db, { kind: 'rent', label: 'Shop rent', rupees: 8000, repeats: 'monthly', startDate: '2026-09-01' });
    addOtherCost(db, { kind: 'loan', label: 'Meesho Instant Cash', platform: 'meesho', rupees: 4700, borrowedRupees: 50000, repeats: 'monthly', times: 12, startDate: '2026-10-05' });
    addOtherCost(db, { kind: 'ads', label: 'Flipkart ads wallet', platform: 'flipkart', rupees: 2000, startDate: '2026-10-20' });
    return db;
  }

  it('counts what was paid between the dates, up to today', () => {
    const db = setup();
    const oc = otherCostsIn(db, { from: '2026-10-01', to: '2026-10-31' }, '2026-11-27');
    expect(oc.rows.map((r) => [r.date, r.label])).toEqual([['2026-10-01', 'Shop rent'], ['2026-10-05', 'Meesho Instant Cash'], ['2026-10-20', 'Flipkart ads wallet']]);
    expect([oc.cost, oc.repaid, oc.paid]).toEqual([800000 + 53334 + 200000, 470000 - 53334, 800000 + 470000 + 200000]);
    expect(oc.byKind.loan).toEqual({ payments: 1, counted: 1, paid: 470000, cost: 53334, repaid: 416666, unsplit: 0 });
    // A range running past today stops at today.
    expect(otherCostsIn(db, { from: '2026-11-01' }, '2026-11-27').rows.map((r) => r.date)).toEqual(['2026-11-01', '2026-11-05']);
  });

  it('keeps a platform’s own costs when one is picked, and says what was left out', () => {
    const db = setup();
    const oc = otherCostsIn(db, { from: '2026-10-01', to: '2026-10-31', platforms: ['meesho'] }, '2026-11-27');
    expect(oc.rows.map((r) => r.label)).toEqual(['Meesho Instant Cash']);
    expect(oc.leftOut).toEqual({ payments: 2, cost: 1000000, paid: 1000000, why: 'platform' });
    const byCategory = otherCostsIn(db, { from: '2026-10-01', to: '2026-10-31', categoryId: 1 }, '2026-11-27');
    expect([byCategory.payments, byCategory.leftOut.why]).toEqual([0, 'category']);
  });

  it('takes them off the profit from payments on Home and in the profit breakdown', () => {
    const db = setup();
    seedClaims(db, [{ platform: 'meesho', date: '2026-10-12', paise: 1500000 }, { platform: 'flipkart', date: '2026-09-20', paise: 300000 }]);
    const f = { from: '2026-09-01', to: '2026-10-31' };
    const costs = 800000 * 2 + 53334 + 200000;

    const home = overview(db, f);
    expect(home.money.profit).toBe(1800000);
    expect([home.otherCosts.cost, home.otherCosts.profitAfter]).toEqual([costs, 1800000 - costs]);
    expect(paymentReport(db, f).otherCosts.profitAfter).toBe(1800000 - costs);

    const p = pnl(db, f, '2026-11-27');
    checkAddsUp(p.total.steps);
    expect(p.total.steps.slice(-5).map((s) => [s.label, s.value])).toEqual([
      ['= Profit from payments', 1800000],
      ['Loan interest and fees', -53334],
      ['Ads paid outside the payment files', -200000],
      ['Rent', -1600000],
      ['= Profit after other costs', 1800000 - costs],
    ]);
    expect([p.total.profit, p.total.profitFromPayments, p.total.loanRepaid]).toEqual([1800000 - costs, 1800000, 416666]);
    for (const m of p.months) checkAddsUp(m.steps);
    const month = (k) => p.months.find((m) => `${m.month}|${m.platform}` === k);
    expect(month('2026-09|all').profit).toBe(300000 - 800000);
    expect(month('2026-10|meesho').steps.map((s) => s.label)).toEqual(expect.arrayContaining(['Loan interest and fees']));
    expect(month('2026-10|meesho').steps.map((s) => s.label)).not.toContain('Rent');
    // Flipkart was paid nothing in October but its ads were: the month still shows.
    expect(month('2026-10|flipkart').profit).toBe(-200000);
  });

  it('leaves the profit breakdown as it was when nothing was paid in the range', () => {
    const db = setup();
    seedClaims(db, [{ platform: 'meesho', date: '2026-08-12', paise: 1500000 }]);
    const p = pnl(db, { from: '2026-08-01', to: '2026-08-31' }, '2026-11-27');
    expect(p.total.steps.at(-1)).toEqual({ label: '= Profit', value: 1500000, subtotal: true });
    expect(p.total.profit).toBe(1500000);
  });

  it('the Other costs page has the list, the months and the profit before and after', () => {
    const db = setup();
    seedClaims(db, [{ platform: 'meesho', date: '2026-10-12', paise: 1500000 }]);
    const r = otherCostsReport(db, { from: '2026-10-01', to: '2026-11-30' }, '2026-11-27');
    expect(r.costs.map((c) => c.label)).toEqual(['Flipkart ads wallet', 'Meesho Instant Cash', 'Shop rent']);
    expect(r.months.map((m) => [m.month, m.payments])).toEqual([['2026-11', 2], ['2026-10', 3]]);
    expect(r.rows[0]).toMatchObject({ date: '2026-11-05', label: 'Meesho Instant Cash', n: 2 });
    expect(r.profitAfter).toBe(1500000 - r.total.cost);
  });
});
