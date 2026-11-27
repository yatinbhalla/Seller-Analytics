import { localToday } from '../lib/today.js';

/**
 * Other costs: money the business spends that no payment file shows, entered by the
 * seller — loan EMIs, ads paid by topping up a wallet, rent, staff, bills. Profit after
 * other costs is the profit from payments less these, each on the date it was paid, the
 * same cash basis the payments use.
 *
 * A loan's EMIs mostly pay the loan back. Only what they add up to above the money the
 * loan put in the bank (interest, and any fee taken off the loan) is a cost, spread
 * evenly over the EMIs; the rest of each EMI is the loan paid back, which is money out
 * but not a cost. Taking off whole EMIs would count the stock bought with the loan
 * twice: once in the EMIs and again as cost of goods when it sells.
 *
 * While the money a loan put in the bank is not known, its interest cannot be worked
 * out: its EMIs are paid out (and so in the profit after EMI) but split into neither
 * cost nor loan paid back ("unsplit") until the amount is filled in.
 *
 * Only payments made up to today count. A cost tied to a platform counts with that
 * platform; one that is not (rent, most loans) belongs to the whole business, so it is
 * left out while a platform is picked. No other cost belongs to a category, product or
 * SKU, so all of them are left out while one of those is picked.
 */

/** What a cost is for: its name in lists, and its step in the profit breakdown. */
export const COST_KINDS = {
  loan: { label: 'Loan EMI', step: 'Loan interest and fees' },
  ads: { label: 'Ads', step: 'Ads paid outside the payment files' },
  rent: { label: 'Rent', step: 'Rent' },
  staff: { label: 'Staff', step: 'Staff' },
  bills: { label: 'Bills', step: 'Bills' },
  other: { label: 'Other', step: 'Other costs' },
};

export const REPEATS = { once: 'Once', daily: 'Every day', weekly: 'Every week', monthly: 'Every month' };
const PLATFORMS = ['flipkart', 'shopsy', 'meesho'];
/** A daily cost for 13 years; keeps a mistyped entry from running for ever. */
export const MAX_PAYMENTS = 5000;

/**
 * Totals for a group of other-cost payments: none yet. counted is how many of them have
 * a known cost; unsplit is what loans of unknown interest paid out.
 */
export const NO_COSTS = Object.freeze({ payments: 0, counted: 0, paid: 0, cost: 0, repaid: 0, unsplit: 0, byKind: Object.freeze({}) });

const pad = (v) => String(v).padStart(2, '0');
const rupees = (paise) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

function realDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

function addDays(s, n) {
  const d = new Date(`${s}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The same day of the month k months on, or that month's last day when it is shorter. */
function addMonths(s, k) {
  const [y, m, d] = s.split('-').map(Number);
  const t = m - 1 + k;
  const year = y + Math.floor(t / 12);
  const month = t - Math.floor(t / 12) * 12 + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${pad(month)}-${pad(Math.min(d, last))}`;
}

/** The date of a cost's k-th payment, k from 0. */
export function paymentDate(c, k) {
  if (c.repeats === 'daily') return addDays(c.start_date, k);
  if (c.repeats === 'weekly') return addDays(c.start_date, 7 * k);
  if (c.repeats === 'monthly') return addMonths(c.start_date, k);
  return c.start_date;
}

/** How many payments a cost makes in all; null while it repeats with no end. */
function plannedCount(c) {
  return c.repeats === 'once' ? 1 : c.times ?? null;
}

/** A cost's payments up to and including `until`, each with its number k. */
export function paymentsUpTo(c, until) {
  const out = [];
  const n = Math.min(plannedCount(c) ?? Infinity, MAX_PAYMENTS);
  for (let k = 0; k < n; k++) {
    const date = paymentDate(c, k);
    if (date > until || (c.end_date && date > c.end_date)) break;
    out.push({ k, date });
  }
  return out;
}

/**
 * One payment of a cost: what was paid, the part of it that is a cost, and for a loan
 * the part that paid the loan back. A loan's extra over what it put in the bank is
 * spread over its EMIs to the paisa, the first EMIs carrying the leftover paise, so
 * across all its EMIs the costs add up to the extra and the rest to the loan.
 */
export function splitPayment(c, k) {
  if (c.kind !== 'loan') return { paid: c.amount_paise, cost: c.amount_paise, repaid: 0, unsplit: 0 };
  if (c.borrowed_paise == null) return { paid: c.amount_paise, cost: 0, repaid: 0, unsplit: c.amount_paise };
  const n = plannedCount(c);
  const extra = c.amount_paise * n - c.borrowed_paise;
  const base = Math.floor(extra / n);
  const cost = base + (k < extra - base * n ? 1 : 0);
  return { paid: c.amount_paise, cost, repaid: c.amount_paise - cost, unsplit: 0 };
}

const toPaise = (v) => (v === '' || v == null ? NaN : Math.round(Number(v) * 100));

/** A cost as typed in the app (rupees, camelCase), checked and turned into a row. */
function clean(input = {}) {
  const kind = String(input.kind || '');
  if (!COST_KINDS[kind]) throw new Error('Pick what the cost is for.');
  const label = String(input.label || '').trim();
  if (!label) throw new Error(kind === 'loan' ? 'Give the loan a name, e.g. Meesho Instant Cash.' : 'Give the cost a name, e.g. Shop rent.');
  if (label.length > 80) throw new Error('Keep the name under 80 characters.');
  const platform = input.platform ? String(input.platform) : null;
  if (platform && !PLATFORMS.includes(platform)) throw new Error('The platform must be Flipkart, Shopsy or Meesho, or none for the whole business.');
  const amount = toPaise(input.rupees);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error(kind === 'loan' ? 'The EMI must be more than ₹0.' : 'The amount must be more than ₹0.');
  const start = String(input.startDate || '');
  if (!realDate(start)) throw new Error('The date must be a real date, YYYY-MM-DD.');
  const repeats = String(input.repeats || 'once');
  if (!REPEATS[repeats]) throw new Error('How often must be once, every day, every week or every month.');

  let times = input.times === '' || input.times == null ? null : Number(input.times);
  if (times != null && (!Number.isInteger(times) || times < 1 || times > MAX_PAYMENTS)) {
    throw new Error(`The number of payments must be a whole number from 1 to ${MAX_PAYMENTS}.`);
  }
  let end = input.endDate ? String(input.endDate) : null;
  if (end && !realDate(end)) throw new Error('The last date must be a real date, YYYY-MM-DD.');
  if (end && end < start) throw new Error('The last date is before the first payment.');
  if (repeats === 'once') {
    times = null;
    end = null;
  }

  let borrowed = null;
  if (kind === 'loan') {
    if (repeats !== 'once' && times == null) throw new Error('Give the number of EMIs, so the loan has an end and the interest in each can be worked out.');
    // Left empty while the seller doesn't know it: the EMIs still count as paid out.
    const given = !(input.borrowedRupees === '' || input.borrowedRupees == null);
    borrowed = given ? toPaise(input.borrowedRupees) : null;
    if (given && (!Number.isFinite(borrowed) || borrowed <= 0)) throw new Error('The loan amount that reached your bank must be more than ₹0, or left empty.');
    const n = times ?? 1;
    if (borrowed != null && amount * n < borrowed) {
      throw new Error(`${n} EMI${n === 1 ? '' : 's'} of ${rupees(amount)} add up to ${rupees(amount * n)}, less than the ${rupees(borrowed)} the loan put in your bank. Check the EMI, the number of EMIs and the amount received.`);
    }
    // A loan runs its EMIs; its interest is spread over all of them.
    end = null;
  }
  const note = String(input.note || '').trim().slice(0, 200) || null;
  return { kind, label, platform, amount_paise: amount, start_date: start, repeats, times, end_date: end, borrowed_paise: borrowed, note };
}

const COLS = ['kind', 'label', 'platform', 'amount_paise', 'start_date', 'repeats', 'times', 'end_date', 'borrowed_paise', 'note'];
const notFound = () => Object.assign(new Error('There is no such cost. It may have been removed.'), { status: 404 });

export function addOtherCost(db, input) {
  const row = clean(input);
  const id = db.prepare(`INSERT INTO other_costs (${COLS.join(', ')}) VALUES (${COLS.map((k) => `@${k}`).join(', ')})`).run(row).lastInsertRowid;
  return { id: Number(id) };
}

export function updateOtherCost(db, id, input) {
  const row = clean(input);
  const r = db.prepare(`UPDATE other_costs SET ${COLS.map((k) => `${k} = @${k}`).join(', ')}, updated_at = datetime('now') WHERE id = @id`)
    .run({ ...row, id: Number(id) });
  if (!r.changes) throw notFound();
  return { id: Number(id) };
}

export function removeOtherCost(db, id) {
  if (!db.prepare('DELETE FROM other_costs WHERE id = ?').run(Number(id)).changes) throw notFound();
}

/** Totals per key for other-cost payments, the way moneyBy groups payments. */
export function costsBy(rows, keyFn) {
  const out = new Map();
  for (const r of rows) {
    for (const key of [].concat(keyFn(r))) {
      if (key == null) continue;
      let g = out.get(key);
      if (!g) out.set(key, (g = { payments: 0, counted: 0, paid: 0, cost: 0, repaid: 0, unsplit: 0, byKind: {} }));
      const k = (g.byKind[r.kind] ||= { payments: 0, counted: 0, paid: 0, cost: 0, repaid: 0, unsplit: 0 });
      for (const t of [g, k]) {
        t.payments++;
        if (!r.unsplit) t.counted++;
        t.paid += r.paid;
        t.cost += r.cost;
        t.repaid += r.repaid;
        t.unsplit += r.unsplit;
      }
    }
  }
  return out;
}

/**
 * The other costs paid in a date range, under the reports' filters: totals (cost is
 * what counts against profit, paid all the money out, repaid the loans paid back), by
 * kind, and each payment oldest first. leftOut holds the payments in the range that
 * the filters leave out and why ('platform' or 'category'), so a page can say so.
 */
export function otherCostsIn(db, f = {}, today = localToday()) {
  const until = f.to && f.to < today ? f.to : today;
  const productScoped = Boolean(f.categoryId || f.productId || f.code);
  const platforms = f.platforms?.length ? f.platforms : null;
  const costs = db.prepare('SELECT * FROM other_costs ORDER BY start_date, id').all();
  const rows = [];
  const leftOut = { payments: 0, cost: 0, paid: 0, why: null };
  for (const c of costs) {
    const counts = !productScoped && (!platforms || (c.platform != null && platforms.includes(c.platform)));
    for (const p of paymentsUpTo(c, until)) {
      if (f.from && p.date < f.from) continue;
      const s = splitPayment(c, p.k);
      if (!counts) {
        leftOut.payments++;
        leftOut.cost += s.cost;
        leftOut.paid += s.paid;
        continue;
      }
      rows.push({ id: c.id, n: p.k + 1, date: p.date, kind: c.kind, label: c.label, platform: c.platform, ...s });
    }
  }
  if (leftOut.payments) leftOut.why = productScoped ? 'category' : 'platform';
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  return { entered: costs.length, ...(costsBy(rows, () => 'all').get('all') || NO_COSTS), rows, leftOut };
}

/**
 * The steps that follow the profit from payments in a breakdown: each kind of other
 * cost in a fixed order, then the profit after them. They add up like every other step.
 */
export function otherCostSteps(profit, other) {
  const steps = [{ label: '= Profit from payments', value: profit, subtotal: true }];
  for (const kind of Object.keys(COST_KINDS)) {
    const v = other.byKind[kind];
    if (v?.cost) steps.push({ label: COST_KINDS[kind].step, value: -v.cost });
  }
  steps.push({ label: '= Profit after other costs', value: profit - other.cost, subtotal: true });
  return steps;
}

/** Every cost, newest first, with how far it has got by today. */
export function listOtherCosts(db, today = localToday()) {
  return db.prepare('SELECT * FROM other_costs ORDER BY start_date DESC, id DESC').all().map((c) => {
    const done = paymentsUpTo(c, today);
    const sofar = { paid: 0, cost: 0, repaid: 0, unsplit: 0 };
    for (const p of done) {
      const s = splitPayment(c, p.k);
      sofar.paid += s.paid;
      sofar.cost += s.cost;
      sofar.repaid += s.repaid;
      sofar.unsplit += s.unsplit;
    }
    const planned = plannedCount(c);
    const nextDate = planned == null || done.length < planned ? paymentDate(c, done.length) : null;
    const next = nextDate && (!c.end_date || nextDate <= c.end_date) ? nextDate : null;
    const extra = c.kind === 'loan' && c.borrowed_paise != null ? c.amount_paise * planned - c.borrowed_paise : null;
    return {
      id: c.id,
      kind: c.kind,
      kindLabel: COST_KINDS[c.kind]?.label || c.kind,
      label: c.label,
      platform: c.platform,
      amount: c.amount_paise,
      startDate: c.start_date,
      repeats: c.repeats,
      times: c.times,
      endDate: c.end_date,
      borrowed: c.borrowed_paise,
      note: c.note,
      planned,
      lastDate: planned != null ? paymentDate(c, planned - 1) : null,
      paidCount: done.length,
      sofar,
      next,
      status: c.start_date > today ? 'upcoming' : next ? 'running' : 'finished',
      // A loan: interest and fees in all, and about how much of each EMI they are; null
      // while the amount it put in the bank is not known.
      loan: c.kind !== 'loan' ? null : {
        extra, perEmi: extra == null ? null : Math.round(extra / planned), total: c.amount_paise * planned, interestKnown: extra != null,
      },
    };
  });
}

/**
 * The next EMI to expect among the loans that count under the filters (the same rule as
 * otherCostsIn): the soonest one after today, or null when none is due.
 */
export function nextEmi(db, f = {}, today = localToday()) {
  if (f.categoryId || f.productId || f.code) return null;
  const platforms = f.platforms?.length ? f.platforms : null;
  const due = listOtherCosts(db, today)
    .filter((c) => c.kind === 'loan' && c.next && c.next > today && (!platforms || (c.platform && platforms.includes(c.platform))))
    .sort((a, b) => a.next.localeCompare(b.next) || a.id - b.id);
  return due.length ? { label: due[0].label, date: due[0].next, amount: due[0].amount, also: due.length - 1 } : null;
}
