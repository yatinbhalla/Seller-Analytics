/**
 * Bank payments as a platform's own payments list shows them. Meesho's "Last 30 days
 * payments" (Supplier Panel → Payments, docs/auto-download.md) gives, for each payment,
 * the order amount, the recoveries (ads cost, program cost, loan settlements), the
 * compensations (referral, program benefits) and the net amount that reached the bank,
 * with its NEFT ID. The nightly run reads every row of it each night (payoutsReader).
 *
 * The payment Excel holds the orders and the ads but never the loan settlements: Meesho
 * Instant Cash repayments, taken out of the payout before it is sent. These rows are how
 * the app knows what reached the bank. A loan settlement pays a loan back: money out, but
 * not a cost of sales, so it never touches the profit from payments. The profit after
 * EMI takes it off, with the EMIs entered on the Other costs page.
 */

/**
 * The amounts a payment is made of. sign: a recovery is always money taken (negative)
 * and a compensation money added, whichever way the page prints it; 0 keeps the page's
 * own sign (an order amount can be negative when returns outweigh sales).
 */
export const PAYOUT_PARTS = {
  order: { label: 'Order amount', col: 'order_paise', match: /^order amount/i, sign: 0 },
  ads: { label: 'Ads cost', col: 'ads_paise', match: /^ads? cost/i, sign: -1 },
  programCost: { label: 'Program cost', col: 'program_cost_paise', match: /^program cost/i, sign: -1 },
  loan: { label: 'Loan settlements', col: 'loan_paise', match: /^loan/i, sign: -1 },
  referral: { label: 'Referral', col: 'referral_paise', match: /^referral/i, sign: 1 },
  programBenefits: { label: 'Program benefits', col: 'program_benefits_paise', match: /^program benefit/i, sign: 1 },
};
const PART_KEYS = Object.keys(PAYOUT_PARTS);
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
/** Meesho payment lines that are not orders; their reference is not the bank's. */
const NOT_ORDERS = new Set(['ads', 'referral', 'platform_adjustment']);

/** How many rows the reader returns at a time: the browser tool cuts a result at about 1,000 characters. */
export const READER_CHUNK = 8;

/**
 * The script the nightly run gives the browser on the payments list, once with __FROM__
 * set to 0 and again with each NEXT number until END. It prints the page's own text, a
 * row per line: cells split by |, the values inside a cell by ;. parsePayoutList reads it.
 */
export const payoutsReader = `await (async (from) => {
  for (let i = 0; i < 40 && !document.querySelector('table tbody tr'); i++) await new Promise((r) => setTimeout(r, 500));
  const t = document.querySelector('table');
  if (!t || !t.tHead || !t.tBodies.length) return 'NO TABLE';
  const text = (el) => el.innerText.split(/\\n+/).map((s) => s.trim()).filter(Boolean).join(';');
  const keep = [...t.tHead.rows[0].cells].map((c) => !/^action$/i.test(c.innerText.trim()));
  const line = (cells) => [...cells].filter((_, i) => keep[i]).map(text).join('|');
  const rows = [...t.tBodies[0].rows];
  const out = from === 0 ? ['ROWS ' + rows.length, 'HEAD ' + line(t.tHead.rows[0].cells)] : [];
  out.push(...rows.slice(from, from + ${READER_CHUNK}).map((r) => line(r.cells)));
  out.push(from + ${READER_CHUNK} < rows.length ? 'NEXT ' + (from + ${READER_CHUNK}) : 'END');
  return out.join('\\n');
})(__FROM__)`;

const rupees = (paise) => `${paise < 0 ? '-' : ''}₹${(Math.abs(paise) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function realDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** "– ₹1,234.50" → -123450. Null when it is not an amount. */
export function amountPaise(text) {
  const bare = String(text ?? '').replace(/Rs\.?|INR|[₹,\s]/gi, '');
  if (!bare) return null;
  const negative = /^[-–—−]/.test(bare) || /^\(.*\)$/.test(bare);
  const digits = bare.replace(/[()]/g, '').replace(/^[-–—−+]+/, '');
  if (!/^\d+(\.\d{1,2})?$/.test(digits)) return null;
  const p = Math.round(Number(digits) * 100);
  return negative && p ? -p : p;
}

/** "26 Nov 2026" (or 2026-11-26) → "2026-11-26". Null when it is not a real date. */
export function payoutDate(text) {
  const s = String(text ?? '').trim();
  let out = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) out = s;
  else {
    const m = s.match(/^(\d{1,2})[\s-]+([A-Za-z]{3})[A-Za-z]*[\s,-]+(\d{4})$/);
    const mon = m && MONTHS[m[2].toLowerCase()];
    if (mon) out = `${m[3]}-${String(mon).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  return out && realDate(out) ? out : null;
}

/** The names of a cell's values: its own, those under a group heading, or "A/B" split. */
function namesFor(head, count) {
  if (head.length === count) return head;
  if (head.length === count + 1) return head.slice(1);
  const split = head.length === 1 ? head[0].split('/').map((s) => s.trim()) : [];
  return split.length === count ? split : null;
}

function parseRow(head, line) {
  const cells = line.split('|').map((c) => c.split(';').map((p) => p.trim()));
  if (cells.length !== head.length) return { error: `${cells.length} columns where the HEAD line has ${head.length}` };
  let date = null;
  let ref = '';
  let net = null;
  const parts = Object.fromEntries(PART_KEYS.map((k) => [k, 0]));
  const extra = {};
  for (let i = 0; i < head.length; i++) {
    const names = namesFor(head[i], cells[i].length);
    if (!names) return { error: `the column "${head[i].join(' / ')}" has ${cells[i].length} values` };
    for (let j = 0; j < names.length; j++) {
      const name = names[j];
      const text = cells[i][j];
      if (/^action/i.test(name)) continue;
      if (/payment date|^date$/i.test(name)) {
        date = payoutDate(text);
        if (!date) return { error: `"${text}" is not a date` };
        continue;
      }
      if (/neft|utr|transaction id|reference/i.test(name)) {
        ref = text.slice(0, 40);
        continue;
      }
      const p = amountPaise(text);
      if (p == null) return { error: `${name}: "${text}" is not an amount` };
      if (/^(net|total) amount/i.test(name)) {
        net = p;
        continue;
      }
      const key = PART_KEYS.find((k) => PAYOUT_PARTS[k].match.test(name));
      if (key) parts[key] = (PAYOUT_PARTS[key].sign ? PAYOUT_PARTS[key].sign * Math.abs(p) : p) || 0;
      else extra[name] = (extra[name] || 0) + p;
    }
  }
  if (!date) return { error: 'no payment date' };
  if (net == null) return { error: `${date}: no net amount` };
  const sum = Object.values(parts).reduce((a, b) => a + b, 0) + Object.values(extra).reduce((a, b) => a + b, 0);
  if (sum !== net) return { error: `${date}: the amounts add up to ${rupees(sum)}, not the net amount ${rupees(net)}` };
  return { date, ref, parts, extra, net };
}

/**
 * What the reader printed, in order: "ROWS n", "HEAD …", a line per payment, and NEXT or
 * END after each chunk. A chunk copied twice is read once; the browser tool's own
 * "[javascript_tool:…]" labels are ignored. Every row must add up to its net amount to
 * the paisa, or it is refused with the reason, so a misread number never gets in.
 */
export function parsePayoutList(text) {
  const lines = String(text || '')
    .replace(/\[[a-z_]+:[a-z_]+\]/gi, '\n')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  let expected = null;
  let head = null;
  const byKey = new Map();
  const errors = [];
  for (const line of lines) {
    if (/^ROWS\s+\d+$/i.test(line)) expected = Number(line.split(/\s+/)[1]);
    else if (/^HEAD\s/i.test(line)) head = line.replace(/^HEAD\s+/i, '').split('|').map((c) => c.split(';').map((p) => p.trim()));
    else if (/^(NEXT\s+\d+|END|NO TABLE)$/i.test(line)) {
      if (/NO TABLE/i.test(line)) errors.push({ line, error: 'the page showed no payments table' });
    } else if (!head) errors.push({ line, error: 'a row came before the HEAD line, so its columns are not known' });
    else {
      const r = parseRow(head, line);
      if (r.error) errors.push({ line, error: r.error });
      else byKey.set(`${r.date}|${r.ref}`, r);
    }
  }
  if (!head && !errors.length) errors.push({ line: '', error: 'no HEAD line: run the reader from 0' });
  const rows = [...byKey.values()].sort((a, b) => b.date.localeCompare(a.date));
  return { expected, rows, errors };
}

const COLS = PART_KEYS.map((k) => PAYOUT_PARTS[k].col);

function toRow(platform, r, source) {
  const other = Object.values(r.extra).reduce((a, b) => a + b, 0);
  return {
    platform,
    payment_date: r.date,
    ref: r.ref || '',
    ...Object.fromEntries(PART_KEYS.map((k) => [PAYOUT_PARTS[k].col, r.parts[k]])),
    other_paise: other,
    other_json: Object.keys(r.extra).length ? JSON.stringify(r.extra) : null,
    net_paise: r.net,
    source,
  };
}

const SAME = [...COLS, 'other_paise', 'other_json', 'net_paise'];

/**
 * Save a payments list read by parsePayoutList: new payments are added, a payment read
 * again is left alone or, if Meesho changed it, updated. Every row seen is stamped with
 * when it was last read. A payment first seen without its NEFT ID is the same payment
 * once the ID shows. ok is false when rows were refused or fewer were read than the page
 * had, so the nightly run can say so.
 */
export function savePayouts(db, list, { platform = 'meesho', source = 'Meesho payments list' } = {}) {
  const out = { ok: true, read: list.rows.length, expected: list.expected, new: 0, changed: 0, unchanged: 0, missing: 0, rejected: list.errors, from: null, to: null, loanPaise: 0 };
  const byKey = db.prepare('SELECT * FROM payouts WHERE platform = ? AND payment_date = ? AND ref = ?');
  const byDate = db.prepare('SELECT * FROM payouts WHERE platform = ? AND payment_date = ?');
  const insert = db.prepare(`INSERT INTO payouts (platform, payment_date, ref, ${COLS.join(', ')}, other_paise, other_json, net_paise, source)
                             VALUES (@platform, @payment_date, @ref, ${COLS.map((c) => `@${c}`).join(', ')}, @other_paise, @other_json, @net_paise, @source)`);
  const update = db.prepare(`UPDATE payouts SET ref = @ref, ${SAME.map((c) => `${c} = @${c}`).join(', ')}, source = @source, read_at = datetime('now') WHERE id = @id`);
  const touch = db.prepare("UPDATE payouts SET read_at = datetime('now') WHERE id = ?");
  db.transaction(() => {
    for (const r of list.rows) {
      const row = toRow(platform, r, source);
      let old = byKey.get(platform, r.date, row.ref);
      if (!old) {
        // The same payment with or without its NEFT ID.
        const sameDay = byDate.all(platform, r.date).filter((o) => !o.ref || !row.ref);
        if (sameDay.length === 1) old = sameDay[0];
      }
      if (!old) {
        insert.run(row);
        out.new++;
      } else if (old.ref === row.ref && SAME.every((c) => old[c] === row[c])) {
        touch.run(old.id);
        out.unchanged++;
      } else {
        update.run({ ...row, ref: row.ref || old.ref, id: old.id });
        out.changed++;
      }
      out.loanPaise -= r.parts.loan;
      if (!out.from || r.date < out.from) out.from = r.date;
      if (!out.to || r.date > out.to) out.to = r.date;
    }
  })();
  out.missing = list.expected != null ? Math.max(0, list.expected - list.rows.length) : 0;
  out.ok = !out.rejected.length && !out.missing && list.rows.length > 0;
  return out;
}

function toPayout(r) {
  return {
    id: r.id,
    platform: r.platform,
    date: r.payment_date,
    ref: r.ref || null,
    ...Object.fromEntries(PART_KEYS.map((k) => [k, r[PAYOUT_PARTS[k].col]])),
    other: r.other_paise,
    otherParts: r.other_json ? JSON.parse(r.other_json) : {},
    net: r.net_paise,
    // What the payment came to before the loan was taken out of it.
    beforeLoan: r.net_paise - r.loan_paise,
    readAt: r.read_at,
  };
}

/** The payouts read so far, oldest first, optionally for one platform and a date range. */
export function loadPayouts(db, { platform = null, from = null, to = null } = {}) {
  return db.prepare('SELECT * FROM payouts ORDER BY payment_date, id').all()
    .filter((r) => (!platform || r.platform === platform) && (!from || r.payment_date >= from) && (!to || r.payment_date <= to))
    .map(toPayout);
}

/**
 * What reached the bank for a set of payment lines (already filtered as a report is),
 * using the payments lists read so far.
 *
 * A Meesho day on the list reached the bank as the list's net amount. Its payment file's
 * lines normally come to the list's amount before the loan, to the paisa; gap is any
 * difference (Meesho's own Excel and list disagree by a few rupees on some days). Loan
 * settlements count on every listed day, the file imported or not; withoutFile counts
 * listed days whose file is not in yet. Days not on a list (older ones, Flipkart) are
 * what their files say.
 *
 * A category, product or SKU filter leaves the lists out, as does a platform filter
 * without Meesho; leftOut says what was left out and why.
 */
export function bankSide(db, events, f = {}) {
  const net = events.reduce((a, e) => a + e.net, 0);
  const scoped = Boolean(f.categoryId || f.productId || f.code);
  const meeshoIn = !f.platforms?.length || f.platforms.includes('meesho');
  const listed = loadPayouts(db, { platform: 'meesho', from: f.from, to: f.to });
  const out = { listed: 0, loan: 0, gap: 0, gapDays: 0, withoutFile: 0, withoutFileNet: 0, reachedBank: net, leftOut: null, days: new Map(), payouts: [] };
  if (scoped || !meeshoIn) {
    if (listed.length) out.leftOut = { payouts: listed.length, loan: listed.reduce((a, p) => a - p.loan, 0), why: scoped ? 'category' : 'platform' };
    return out;
  }
  out.payouts = listed;
  const files = new Map();
  for (const e of events) if (e.platform === 'meesho') files.set(e.date, (files.get(e.date) || 0) + e.net);
  for (const p of listed) {
    let d = out.days.get(p.date);
    if (!d) out.days.set(p.date, (d = { date: p.date, net: 0, beforeLoan: 0, loan: 0, file: files.get(p.date) ?? null }));
    d.net += p.net;
    d.beforeLoan += p.beforeLoan;
    d.loan -= p.loan;
    out.listed++;
  }
  for (const d of out.days.values()) {
    out.loan += d.loan;
    if (d.file == null) {
      out.withoutFile++;
      out.withoutFileNet += d.beforeLoan;
      out.reachedBank += d.net;
    } else {
      d.gap = d.file - d.beforeLoan;
      if (d.gap) {
        out.gap += d.gap;
        out.gapDays++;
      }
      out.reachedBank += d.net - d.file;
    }
  }
  return out;
}

/** Whether a Meesho payment line came from the order sheet, whose reference is the bank payment's. */
export const isOrderLine = (e) => !NOT_ORDERS.has(e.txnType);

/**
 * For the nightly run after it imports: the listed Meesho days since `since`, those whose
 * payment file is still not in (a payment would be missing from the app), and the days
 * where Meesho's file and its list disagree.
 */
export function payoutCheck(db, since) {
  const files = new Map(db.prepare(`SELECT payment_date d, SUM(net_paise) s FROM settlement_lines WHERE platform = 'meesho' AND payment_date >= ? GROUP BY 1`)
    .all(since).map((r) => [r.d, r.s]));
  const days = new Map();
  for (const p of loadPayouts(db, { platform: 'meesho', from: since })) {
    const d = days.get(p.date) || { beforeLoan: 0, loan: 0 };
    d.beforeLoan += p.beforeLoan;
    d.loan -= p.loan;
    days.set(p.date, d);
  }
  const withoutFile = [];
  const gaps = [];
  let loan = 0;
  for (const [date, d] of [...days].sort()) {
    loan += d.loan;
    if (!files.has(date)) withoutFile.push(date);
    else if (files.get(date) !== d.beforeLoan) gaps.push({ date, fileMinusListRs: (files.get(date) - d.beforeLoan) / 100 });
  }
  return { since, listedDays: days.size, withoutFile, gaps, loanSettlementsRs: loan / 100 };
}
