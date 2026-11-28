import { Fragment, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { niceDate, rs } from '../lib/format.js';
import { Chip, KIND_TONE, Money, PlatformTag } from './ui.jsx';

export const KIND_LABEL = {
  sale: 'Sale', return: 'Return', rto: 'RTO', cancelled: 'Cancelled', penalty: 'Penalty', offer: 'Offer fee', claim: 'Claim', ads: 'Ads', tax: 'TCS / TDS', other: 'Other',
};

/** What a line of each type is, for the opened payment. */
const KIND_NOTE = {
  return: "A return's payment holds the sale, the refund and the return shipping.",
  rto: "An RTO's sale and refund cancel out. It costs the packet, and the goods if they did not come back fine.",
  penalty: 'Taken off your payment by the platform. Nothing else is charged for it.',
  offer: "Meesho's running affiliate offer: about 1% of the order, taken on the orders it brings. It is expected, so it is never flagged; it still counts against profit.",
  claim: 'Paid to you by the platform.',
  ads: 'Ads, paid for out of your payment.',
  cancelled: 'Money for an order cancelled after it was paid.',
};

const exact = { exact: true };

/** "15 Nov 26, 10 days before this payment" */
function soldOn(saleDate, paidOn) {
  const days = Math.round((Date.parse(`${paidOn}T00:00:00Z`) - Date.parse(`${saleDate.slice(0, 10)}T00:00:00Z`)) / 86400000);
  return `${niceDate(saleDate)}, ${days === 0 ? 'the day of this payment' : `${days === 1 ? '1 day' : `${days} days`} before this payment`}`;
}

/**
 * Payment lines and the profit each left. A click opens a line: how it adds up, the
 * order it was for, how it compares with its SKU's usual payment and the order's other
 * payments. With `showDate`, each date links to its payment day.
 */
export function PaymentTable({ rows, showDate = false, usualBasis }) {
  const [open, setOpen] = useState(() => new Set());
  const toggle = (id) =>
    setOpen((was) => {
      const next = new Set(was);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  // An opened payment is as wide as the visible part of the table, not the whole table,
  // so on a phone it reads without scrolling sideways.
  const box = useRef(null);
  const [boxWidth, setBoxWidth] = useState(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const watch = new ResizeObserver(() => setBoxWidth(el.clientWidth));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return (
    <div ref={box} className="overflow-x-auto">
      <table className="data">
        <thead>
          <tr>
            <th className="w-6"><span className="sr-only">Open</span></th>
            {showDate && <th>Paid on</th>}
            <th>Type</th>
            <th>SKU</th>
            <th className="r">Price</th>
            <th className="r">Taken off</th>
            <th className="r">Received</th>
            <th className="r">Cost and packet</th>
            <th className="r">Profit</th>
            <th>Against usual</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => {
            const isOpen = open.has(p.id);
            // On Meesho the price is the seller's own (buyer price less Meesho's shipping).
            const price = p.view.price + p.view.refund;
            const takenOff = p.net - price;
            return (
              <Fragment key={p.id}>
                <tr className={`cursor-pointer ${isOpen ? 'bg-wash' : ''}`} onClick={() => toggle(p.id)}>
                  <td className="text-muted">
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      aria-label={isOpen ? 'Close this payment' : 'Open this payment'}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggle(p.id);
                      }}
                    >
                      {isOpen ? '▾' : '▸'}
                    </button>
                  </td>
                  {showDate && (
                    <td className="whitespace-nowrap">
                      <Link
                        to={`/payments/day/${p.date}`}
                        onClick={(e) => e.stopPropagation()}
                        className="underline decoration-dotted underline-offset-2 hover:text-ink"
                        title="Every payment of this day"
                      >
                        {niceDate(p.date)}
                      </Link>
                    </td>
                  )}
                  <td><Chip tone={KIND_TONE[p.kind]}>{KIND_LABEL[p.kind]}</Chip></td>
                  <td>
                    <div className="text-ink">{p.sku || '—'}</div>
                    <div className="flex items-center gap-2 text-xs text-muted">
                      <PlatformTag platform={p.platform} />
                      {p.orderId && <span>{p.orderId}</span>}
                    </div>
                  </td>
                  <td className="r">
                    {price ? rs(price) : '—'}
                    {p.buyerShipping > 0 && price > 0 && <div className="text-[11px] text-muted">buyer paid +{rs(p.buyerShipping)} shipping</div>}
                  </td>
                  <td className="r">{takenOff ? <Money paise={takenOff} /> : '—'}</td>
                  <td className="r"><Money paise={p.net} /></td>
                  <td className="r text-ink-2">{p.cost || p.packet ? rs(-(p.cost || 0) - p.packet) : '—'}</td>
                  <td className="r">{p.profit == null ? <span className="text-xs text-muted">no cost price</span> : <Money paise={p.profit} />}</td>
                  <td className="text-xs"><AgainstUsual v={p.vsUsual} /></td>
                </tr>
                {isOpen && (
                  <tr className="bg-wash">
                    <td colSpan={showDate ? 10 : 9} style={{ padding: 0 }}>
                      <div className="sticky left-0 px-3 py-2" style={{ width: boxWidth || undefined }}>
                        <PaymentDetail p={p} usualBasis={usualBasis} />
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function AgainstUsual({ v }) {
  if (!v) return <span className="text-muted">—</span>;
  if (v.gap === 0) return <span className="text-muted">usual</span>;
  const part = (x) => `${x.label} ${x.diff > 0 ? '+' : '−'}${rs(Math.abs(x.diff))}`;
  return (
    <span title={v.parts.map(part).join(', ')}>
      <Money paise={v.gap} />
      <span className="text-ink-2"> · {v.parts.slice(0, 2).map((x) => part(x).toLowerCase()).join(', ')}</span>
    </span>
  );
}

/** One payment opened up: how it adds up, the order it was for, and how it compares. */
export function PaymentDetail({ p, usualBasis = 'the middle of its kept sales' }) {
  const order = [p, ...(p.others || [])];
  const orderProfit = p.others?.length && order.every((o) => o.profit != null) ? order.reduce((a, o) => a + o.profit, 0) : null;
  const gap = p.vsUsual?.gap;
  return (
    <div className="grid gap-x-8 gap-y-4 md:grid-cols-3">
      <section>
        <h3 className="mb-1.5 text-xs font-semibold text-ink">How this payment adds up</h3>
        <div className="space-y-0.5 text-xs">
          {p.steps.map((s) => (
            <Line key={s.label} label={s.label} strong={s.subtotal}>
              {s.value == null ? <span className="font-normal text-muted">not known</span> : <Money paise={s.value} exact />}
            </Line>
          ))}
        </div>
      </section>

      <section>
        <h3 className="mb-1.5 text-xs font-semibold text-ink">The order</h3>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
          <Fact label="Order">{p.orderId || 'None (not for an order)'}</Fact>
          {p.sku && <Fact label="Listing">{p.sku}{p.qty > 1 ? ` · pack of ${p.qty}` : ''}</Fact>}
          {p.productName && <Fact label="Product">{p.productName}</Fact>}
          {p.saleDate && <Fact label="Sold">{soldOn(p.saleDate, p.date)}</Fact>}
          {p.buyerState && <Fact label="Sent to">{p.buyerState}</Fact>}
          {p.shippingZone && <Fact label="Shipping zone">{p.shippingZone}</Fact>}
          {p.buyerShipping > 0 && <Fact label="Buyer paid">{rs(p.buyerShipping, exact)} shipping on top of your price</Fact>}
          {(p.kind === 'return' || p.kind === 'rto') && (
            <Fact label="Goods">{p.restocked ? 'Back on the shelf in good condition, so not lost' : 'Not back on the shelf in good condition (yet), so counted as lost'}</Fact>
          )}
          {p.ref && (
            // Meesho's ads lines carry their campaign number; referral lines their reward ID.
            <Fact label={p.platform === 'meesho' && p.txnType === 'ads' ? 'Ad campaign' : p.platform === 'meesho' && p.txnType === 'referral' ? 'Reward ID' : 'Bank payment'}>
              <span className="font-mono">{p.ref}</span>
            </Fact>
          )}
          {p.costMissing && <Fact label="Cost price"><Link to="/health" className="underline">None yet for {p.code}: add it in Data health</Link></Fact>}
        </dl>
      </section>

      <section className="space-y-4">
        {KIND_NOTE[p.kind] && <p className="text-xs text-ink-2">{KIND_NOTE[p.kind]}</p>}
        {p.vsUsual && (
          <div>
            <h3 className="mb-1.5 text-xs font-semibold text-ink">Against its usual payout</h3>
            <p className="text-xs text-ink-2">
              Usual for this SKU is {rs(p.vsUsual.usual, exact)}, {usualBasis}.{' '}
              {gap === 0 ? (
                'This one was paid exactly that.'
              ) : (
                <>
                  This one was paid{' '}
                  <span className={gap > 0 ? 'text-green-700 dark:text-green-400' : 'text-red-600 dark:text-red-400'}>
                    {rs(Math.abs(gap), exact)} {gap > 0 ? 'more' : 'less'}
                  </span>
                  :
                </>
              )}
            </p>
            {p.vsUsual.parts.length > 0 && (
              <div className="mt-1 space-y-0.5 text-xs">
                {p.vsUsual.parts.map((x) => (
                  <Line key={x.part} label={x.label}><Money paise={x.diff} exact /></Line>
                ))}
              </div>
            )}
          </div>
        )}
        {p.others?.length > 0 && (
          <div>
            <h3 className="mb-1.5 text-xs font-semibold text-ink">This order's other payments</h3>
            <div className="space-y-1 text-xs">
              {p.others.map((o) => (
                <div key={o.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                  <Link to={`/payments/day/${o.date}`} className="underline decoration-dotted underline-offset-2">{niceDate(o.date)}</Link>
                  <Chip tone={KIND_TONE[o.kind]}>{KIND_LABEL[o.kind]}</Chip>
                  <Money paise={o.net} exact />
                  <span className="text-ink-2">profit {o.profit == null ? '—' : <Money paise={o.profit} exact />}</span>
                </div>
              ))}
            </div>
            {orderProfit != null && (
              <p className="mt-1 text-xs text-ink-2">The whole order so far: <Money paise={orderProfit} exact /> profit</p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

/** A label and its amount on one line; `strong` for a running total. */
function Line({ label, strong = false, children }) {
  return (
    <div className={`flex justify-between gap-3 ${strong ? 'border-t border-line pt-0.5 font-semibold text-ink' : 'text-ink-2'}`}>
      <span className="min-w-0">{label}</span>
      <span className="shrink-0 text-right">{children}</span>
    </div>
  );
}

function Fact({ label, children }) {
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 break-words text-ink">{children}</dd>
    </>
  );
}
