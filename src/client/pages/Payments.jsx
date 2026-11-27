import { useState } from 'react';
import { Link } from 'react-router';
import { qs, useApi } from '../lib/api.js';
import { useFilters } from '../lib/filters.jsx';
import { n, niceDate, pct, rs } from '../lib/format.js';
import { Button, Card, Chip, Empty, ErrorBox, Input, KIND_TONE, Loading, Money, Notice, PageHeader, PlatformTag, Select, Tile } from '../components/ui.jsx';
import { KIND_LABEL, PaymentTable } from '../components/PaymentRows.jsx';

/**
 * Every payment received, and the profit it left. Profit is counted when the money
 * arrives, never when the order is sent. The SKU table shows why the same product is
 * paid differently; the list shows each payment against its SKU's usual one.
 */
export default function Payments() {
  const { filters } = useFilters();
  const { data, error, loading } = useApi(`/reports/payments${qs(filters)}`);
  const [code, setCode] = useState('');

  if (!data) return <><ErrorBox error={error} />{!error && <Empty>Loading…</Empty>}</>;
  const t = data.total;
  if (!t.payments) {
    return (
      <>
        <PageHeader title="Payments" />
        <Empty>No payments in this range. <Link to="/import" className="text-series underline">Import your payment files</Link>.</Empty>
      </>
    );
  }
  const kinds = Object.entries(t.byKind).filter(([, v]) => v.n);
  const oc = data.otherCosts;
  const bank = data.bank;
  const emi = data.emi;

  return (
    <Loading loading={loading}>
      <PageHeader title="Payments" subtitle="Every payment received in this range and the profit it left, by the date it was paid" />
      <ErrorBox error={error} />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Tile
          tone="green"
          label="Money received"
          value={rs(t.net)}
          sub={bank.meeshoLoan ? `${rs(bank.reached)} reached your bank; Meesho kept ${rs(bank.meeshoLoan)} for its loan` : `${n(t.payments)} payments`}
        />
        <Tile
          tone={t.profit < 0 ? 'red' : 'teal'}
          label="Profit from payments"
          value={rs(t.profit)}
          sub={oc?.counted
            ? <Link to="/payments/costs" className="underline">{rs(oc.profitAfter)} after {rs(oc.cost)} other costs</Link>
            : t.margin == null ? '—' : `${pct(t.margin)} of money received`}
        />
        <Tile tone={emi.profitAfter < 0 ? 'red' : 'indigo'} label="Profit after EMI" value={rs(emi.profitAfter)} sub={<EmiSub emi={emi} />} />
        <Tile tone="violet" label="Cost of goods and packets" value={rs(t.cost + t.packets)} sub={`${rs(t.packets)} of it packets`} />
        <Tile tone="blue" label="TCS / TDS to claim back" value={rs(t.taxBack)} sub={<Link to="/tax" className="underline">Held back from payments</Link>} />
      </div>

      <div className="mt-4 space-y-3 empty:hidden [&>div]:mb-0">
        {bank.withoutFile > 0 && (
          <Notice tone="amber">
            {n(bank.withoutFile)} Meesho payment{bank.withoutFile === 1 ? ' is' : 's are'} on Meesho's payments list but not in the app yet ({rs(bank.withoutFileNet)} before the
            loan). The nightly download fetches {bank.withoutFile === 1 ? 'it' : 'them'}, or <Link to="/import" className="underline">import the payment file</Link>.
          </Notice>
        )}
        {emi.leftOut && (
          <Notice tone="blue">
            {emi.leftOut.why === 'category'
              ? `EMIs and other costs aren't tied to a category, so Profit after EMI leaves them out while one is picked: ${rs(emi.leftOut.paid)} in this range.`
              : `Profit after EMI leaves out the EMIs and costs of the whole business or another platform while a platform is picked: ${rs(emi.leftOut.paid)} in this range.`}
          </Notice>
        )}
        {t.costMissing > 0 && (
          <Notice tone="amber">
            {n(t.costMissing)} payments ({rs(t.costMissingNet)}) are for products with no cost price, so they are left out of profit —{' '}
            <Link to="/health" className="underline">add the cost in Data health</Link>.
          </Notice>
        )}
      </div>

      <Card className="mt-4" title="By type of payment">
        <div className="flex flex-wrap gap-2">
          {kinds.map(([k, v]) => (
            <div key={k} className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm">
              <Chip tone={KIND_TONE[k]}>{KIND_LABEL[k]}</Chip>
              <span className="num text-ink-2">{n(v.n)}</span>
              <Money paise={v.net} />
              <span className="text-xs text-muted">profit</span>
              <Money paise={v.profit} />
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-ink-2">
          A return's payment holds the sale, the refund and the return shipping, so it is usually a small loss. An RTO's sale and refund cancel out;
          it costs its packet. Goods that come back in good condition are not charged.
        </p>
      </Card>

      <Card className="mt-4" title="By platform">
        <div className="overflow-x-auto">
          <table className="data">
            <thead>
              <tr>
                <th>Platform</th>
                <th className="r">Payments</th>
                <th className="r">Received</th>
                <th className="r">Profit</th>
                <th className="r">Margin</th>
              </tr>
            </thead>
            <tbody>
              {data.platforms.map((p) => (
                <tr key={p.platform}>
                  <td><PlatformTag platform={p.platform} /></td>
                  <td className="r">{n(p.payments)}</td>
                  <td className="r"><Money paise={p.net} /></td>
                  <td className="r"><Money paise={p.profit} /></td>
                  <td className="r">{pct(p.margin)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <SkuTable rows={data.skus} selected={code} onSelect={setCode} />
      <PaymentList filters={filters} code={code} onClear={() => setCode('')} />
    </Loading>
  );
}

/**
 * What the EMIs took from the profit, and the next one to expect. Every EMI counts in
 * full here, the part that pays the loan back too: this is what is left to keep.
 */
function EmiSub({ emi }) {
  const parts = [
    emi.meeshoLoan && `${rs(emi.meeshoLoan)} Meesho loan`,
    emi.loans && `${rs(emi.loans)} loan EMIs`,
    emi.otherCosts && `${rs(emi.otherCosts)} other costs`,
  ].filter(Boolean);
  return (
    <>
      {parts.length ? `Less ${parts.join(', ')}` : 'No EMIs paid in this range'}
      {emi.next && (
        <div>
          <Link to="/payments/costs" className="underline">
            Next EMI {rs(emi.next.amount)} on {niceDate(emi.next.date)}{emi.next.also ? `, and ${n(emi.next.also)} more` : ''}
          </Link>
        </div>
      )}
    </>
  );
}

/**
 * One row per SKU (platform, code, pack size): its usual payout, the range, and which
 * parts of the payment move it. All ranges share one scale so rows compare at a glance.
 */
function SkuTable({ rows, selected, onSelect }) {
  const withRange = rows.filter((r) => r.payout);
  const lo = Math.min(0, ...withRange.map((r) => r.payout.low));
  const hi = Math.max(1, ...withRange.map((r) => r.payout.high));
  const x = (v) => `${((v - lo) / (hi - lo)) * 100}%`;
  return (
    <Card className="mt-4" tone="green" title="Why the same SKU is paid differently">
      <p className="mb-1 text-xs text-ink-2">
        <b className="font-medium text-ink">Meesho</b> pays on your price: the buyer pays your price plus the shipping Meesho adds, so distance never
        changes your payout. Meesho then keeps only TCS/TDS. <b className="font-medium text-ink">Flipkart</b> pays on the price the buyer saw, less its
        fees and shipping.
      </p>
      <p className="mb-3 text-xs text-ink-2">
        Usual is the middle payment of kept sales. The bar runs from the lowest to the highest payment; the chips name the parts that move it. Pick a
        SKU to see its payments below.
      </p>
      <div className="overflow-x-auto">
        <table className="data">
          <thead>
            <tr>
              <th>SKU</th>
              <th className="r">Paid sales</th>
              <th className="r">Usual payout</th>
              <th className="r">Platform keeps</th>
              <th className="w-48">Lowest – highest</th>
              <th>Varies by</th>
              <th className="r">Returns · RTO</th>
              <th className="r">Profit per sale</th>
              <th className="r">Profit</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className={`cursor-pointer ${selected === r.code ? 'bg-green-50 dark:bg-green-950/40' : ''}`} onClick={() => onSelect(selected === r.code ? '' : r.code)}>
                <td>
                  <div className="font-medium text-ink">{r.code}{r.qty > 1 ? ` ×${r.qty}` : ''}</div>
                  <div className="flex items-center gap-2 text-xs text-muted"><PlatformTag platform={r.platform} />{r.product && <span className="truncate">{r.product}</span>}</div>
                </td>
                <td className="r">{n(r.sales)}</td>
                <td className="r">{r.payout ? rs(r.payout.usual) : '—'}</td>
                <td className="r" title={r.payout ? `of a usual ${r.platform === 'meesho' ? 'your price' : 'buyer price'} of ${rs(r.payout.usualPrice)}` : undefined}>
                  {r.payout ? rs(r.payout.usualKept) : '—'}
                  {r.payout && <div className="text-[11px] text-muted">of {rs(r.payout.usualPrice)}</div>}
                </td>
                <td>
                  {r.payout ? (
                    <div title={`${rs(r.payout.low)} – ${rs(r.payout.high)}`}>
                      <div className="relative h-2.5 rounded-full bg-wash">
                        <div className="absolute h-2.5 rounded-full bg-green-300 dark:bg-green-800" style={{ left: x(r.payout.low), width: `calc(${x(r.payout.high)} - ${x(r.payout.low)})` }} />
                        <div className="absolute -top-0.5 h-3.5 w-1 rounded bg-green-800 dark:bg-green-300" style={{ left: x(r.payout.usual) }} />
                      </div>
                      <div className="mt-0.5 flex justify-between text-[11px] text-muted"><span>{rs(r.payout.low)}</span><span>{rs(r.payout.high)}</span></div>
                    </div>
                  ) : <span className="text-xs text-muted">fewer than 3 sales</span>}
                </td>
                <td>
                  <div className="flex flex-wrap gap-1">
                    {r.payout?.drivers.slice(0, 3).map((d) => (
                      <Chip key={d.part} tone={d.part === 'shipping' ? 'coral' : d.part === 'price' ? 'violet' : 'blue'} title={`${rs(d.low)} to ${rs(d.high)}`}>{d.label}</Chip>
                    ))}
                  </div>
                  {listingSpread(r.payout) && (
                    <div className="mt-1 text-[11px] text-ink-2" title="Median payout of each listing copy of this code">
                      By listing: {r.payout.byListing.slice(0, 4).map((l) => `/${l.sku.split('/')[1] || l.sku} ${rs(l.payout)}`).join(' · ')}
                    </div>
                  )}
                </td>
                <td className="r text-ink-2">{n(r.returns)} · {n(r.rto)}</td>
                <td className="r">{r.profitPerSale == null ? '—' : <Money paise={r.profitPerSale} />}</td>
                <td className="r">{r.costMissing ? <span className="text-xs text-muted">no cost price</span> : <Money paise={r.profit} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/** Worth showing when the code's listing copies are paid at least ₹5 apart. */
function listingSpread(payout) {
  const l = payout?.byListing || [];
  return l.length > 1 && Math.max(...l.map((x) => x.payout)) - Math.min(...l.map((x) => x.payout)) >= 500;
}

/** Each payment, newest first, with what it left as profit and how it compares with its SKU's usual payment. */
function PaymentList({ filters, code, onClear }) {
  const [kind, setKind] = useState('');
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(100);
  const { data } = useApi(`/reports/payments/list${qs(filters, { kind, code, q, limit })}`);
  return (
    <Card
      className="mt-4"
      title={code ? `Payments for ${code}` : 'All payments'}
      action={
        <div className="flex flex-wrap items-center gap-2">
          {code && <Button variant="ghost" onClick={onClear}>Show all SKUs</Button>}
          <Select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Type of payment">
            <option value="">Every type</option>
            {Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </Select>
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Order ID or SKU" aria-label="Search payments" />
        </div>
      }
    >
      {!data ? <Empty>Loading…</Empty> : !data.rows.length ? <Empty>No payments match.</Empty> : (
        <>
          <p className="mb-2 text-xs text-ink-2">Click a payment to see how it adds up and the order it was for; click its date to see that whole day.</p>
          <PaymentTable rows={data.rows} showDate usualBasis="the middle of its kept sales in these dates" />
          {data.count > data.rows.length && (
            <div className="mt-3 flex items-center gap-3 text-sm text-ink-2">
              Showing {n(data.rows.length)} of {n(data.count)}
              <Button onClick={() => setLimit(limit + 200)}>Show more</Button>
            </div>
          )}
        </>
      )}
    </Card>
  );
}
