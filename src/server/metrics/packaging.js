import { DEFAULT_PACKAGING_PAISE } from '../db/db.js';

/**
 * Packaging per shipped packet (material, tape, label), dated like a cost price. Each
 * change is a row from a date, and a packet pays the row in force on its sale date, so
 * raising the figure from today never re-prices a packet sent before today.
 */

/** Every figure, oldest first: { from, paise, note }. */
export function packagingRates(db) {
  return db.prepare('SELECT effective_from AS "from", paise, note FROM packaging_costs ORDER BY effective_from').all();
}

/**
 * The row in force on a date (YYYY-MM-DD): the latest change on or before it. With no
 * date, the latest change, as a cost price does. rates are oldest first.
 */
export function packagingOn(rates, date) {
  let found = rates[0] || { from: '2000-01-01', paise: DEFAULT_PACKAGING_PAISE, note: null };
  for (const r of rates) if (date == null || r.from <= date) found = r;
  return found;
}

/** A new figure from a date. Packets sold before that date keep the figure they had. */
export function setPackaging(db, rupees, effectiveFrom, note = null) {
  const paise = Math.round(Number(rupees) * 100);
  if (rupees === '' || rupees == null || !Number.isFinite(paise) || paise < 0) {
    throw new Error('Packaging must be a number of rupees, 0 or more.');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom || '')) throw new Error('The date must be YYYY-MM-DD.');
  db.prepare(`INSERT INTO packaging_costs (effective_from, paise, note) VALUES (?, ?, ?)
              ON CONFLICT(effective_from) DO UPDATE SET paise = excluded.paise, note = excluded.note`)
    .run(effectiveFrom, paise, note || null);
}

/** Take back a change: packets from its date pay the figure before it again. */
export function removePackaging(db, effectiveFrom) {
  const first = db.prepare('SELECT MIN(effective_from) AS d FROM packaging_costs').get().d;
  if (effectiveFrom === first) throw new Error('The figure from the start can be changed but not removed.');
  if (!db.prepare('DELETE FROM packaging_costs WHERE effective_from = ?').run(effectiveFrom).changes) {
    throw new Error(`There is no packaging change from ${effectiveFrom}.`);
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const longDate = (d) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
const rupees = (paise) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/** "₹7 each", or "₹7 each, ₹9 from 27 Nov 2026" when the figure changed. */
export function packagingPhrase(rates) {
  return rates.map((r, i) => (i ? `${rupees(r.paise)} from ${longDate(r.from)}` : `${rupees(r.paise)} each`)).join(', ');
}

/**
 * The packets step's name for a set of payments, with the figures their packets paid:
 * "Packets (₹7 each)", or "Packets (₹7 each, ₹9 from 27 Nov 2026)" when they span a
 * change. A report uses one name for all its months, so its rows line up.
 */
export function packetsLabel(events, rates) {
  const used = new Set(events.filter((e) => e.packetFrom).map((e) => e.packetFrom));
  const shown = rates.filter((r) => used.has(r.from));
  return shown.length ? `Packets (${packagingPhrase(shown)})` : 'Packets';
}
