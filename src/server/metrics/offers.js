/**
 * Meesho's affiliate offer. The seller takes part in a running Meesho offer, and Meesho
 * recovers a small "Affiliate Fee" on the orders it brings: about 1% of the order (₹2–4
 * in the files), on a line of its own or on the sale's own line. Those fees are expected,
 * so they are never flagged as a penalty or recovery, past or future. They are still
 * money taken, so they still count against profit.
 *
 * A larger affiliate fee is not this offer: the files also hold some at 6–9% of the
 * price, and those are still flagged. A fee is measured against its line's listed price
 * (Meesho's "Listing Price (Incl. taxes)"). In the real files every fee of the offer
 * came to 1.2–2.2% of it and every other one to 3% or more, so the line is drawn at 2.5%.
 */
export const OFFER_MAX_SHARE = 0.025;

// Meesho's names for the fee: the payment of 31 Dec 2026 was the first to call it
// "Influencer Commission" (1.3–1.8% of the listed price). The seller confirmed on
// 1 Jan 2027 that it is the same offer. The 2.5% line applies to both names.
const OFFER_REASON = /affiliate fee|influencer commission/i;

const parse = (s) => {
  try {
    return JSON.parse(s || '{}') || {};
  } catch {
    return {};
  }
};

/** Whether a settlement_lines row's recovery is the affiliate offer's fee. */
export function isOfferFee(s) {
  if (s.platform !== 'meesho' || !(s.penalty_paise < 0)) return false;
  const b = parse(s.breakdown_json);
  if (!OFFER_REASON.test(b.reason || '')) return false;
  const listed = Number(b.listingPricePaise);
  return listed > 0 && -s.penalty_paise <= OFFER_MAX_SHARE * listed;
}

/**
 * The offer's fees per order, keyed by the order line's natural key (meesho|main|<order>,
 * as lines.js keys them), in paise (negative, the way a recovery is stored).
 */
export function offerFeesByOrder(db) {
  const out = new Map();
  const rows = db.prepare(`SELECT s.platform, s.penalty_paise, s.breakdown_json, COALESCE(lk.to_key, s.order_item_key) AS k
                             FROM settlement_lines s
                             LEFT JOIN v_order_links lk ON lk.fam = 'meesho' AND lk.from_key = s.order_item_key
                            WHERE s.platform = 'meesho' AND s.penalty_paise < 0 AND s.order_item_key IS NOT NULL`).all();
  for (const s of rows) {
    if (!isOfferFee(s)) continue;
    const key = `meesho|main|${s.k}`;
    out.set(key, (out.get(key) || 0) + s.penalty_paise);
  }
  return out;
}
