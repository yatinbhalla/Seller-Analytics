import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { qs, useApi } from '../lib/api.js';
import { useFilters } from '../lib/filters.jsx';
import { n, niceDate, pct, platformLabel, rs } from '../lib/format.js';
import { Button, Card, Chip, Empty, ErrorBox, Input, KIND_TONE, Loading, Money, Notice, PageHeader, PlatformTag, Select, Tile } from '../components/ui.jsx';
import { KIND_LABEL, PaymentTable } from '../components/PaymentRows.jsx';

const SORTS = {
  profit: { label: 'Lowest profit first', by: (a, b) => (a.profit ?? Infinity) - (b.profit ?? Infinity) || a.id - b.id },
  amount: { label: 'Biggest payment first', by: (a, b) => b.net - a.net || a.id - b.id },
  sku: { label: 'By SKU', by: (a, b) => (a.sku || '~').localeCompare(b.sku || '~') || b.net - a.net },
};

const skuKeyOf = (r) => `${r.platform}|${r.code}|${r.qty}`;
const count = (v, one, many) => `${n(v)} ${v === 1 ? one : many}`;

/** "Thu, 12 Nov 2026" */
function longDate(ymd) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd || '')) return ymd;
  const d = new Date(`${ymd}T00:00:00Z`);
  const part = (o) => d.toLocaleDateString('en-IN', { ...o, timeZone: 'UTC' });
  return `${part({ weekday: 'short' })}, ${d.getUTCDate()} ${part({ month: 'short' })} ${d.getUTCFullYear()}`;
}

/**
 * One payment day, opened from the profit chart or a payment's date: what came in and in
 * which bank payments, what it was for, by SKU, and every payment line, each of which
 * opens to show how it adds up. The platform and category filters apply.
 */
export default function PaymentDay() {
  const { date } = useParams();
  const { filters } = useFilters();
  const { data, error, loading } = useApi(`/reports/payments/day/${date}${qs({ platforms: filters.platforms, categoryId: filters.categoryId })}`);
  const [kind, setKind] = useState('');
  const [sku, setSku] = useState(null);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('profit');
  const [limit, setLimit] = useState(100);
  const [allSkus, setAllSkus] = useState(false);
  // A new day starts with its whole list; the type and order picked stay while stepping.
  useEffect(() => {
    setSku(null);
    setQ('');
    setLimit(100);
    setAllSkus(false);
  }, [date]);

  const header = (
    <PageHeader title={`Payments on ${longDate(date)}`} subtitle="What came in, what it was for and the profit it left">
      <div className="flex gap-2">
        <DayLink day={data?.prev} label={data?.prev ? `← ${niceDate(data.prev)}` : '← No earlier day'} title="The payment day before" />
        <DayLink day={data?.next} label={data?.next ? `${niceDate(data.next)} →` : 'No later day →'} title="The next payment day" />
      </div>
    </PageHeader>
  );
  if (!data) return <>{header}<ErrorBox error={error} />{!error && <Empty>Loading…</Empty>}</>;
  const t = data.total;
  const only = filters.platforms.length ? ` for ${filters.platforms.map(platformLabel).join(', ')}` : '';
  if (!t.payments) {
    return (
      <Loading loading={loading}>
        {header}
        <Empty>No payments on this day{only}. Use the buttons above to go to the payment days either side.</Empty>
      </Loading>
    );
  }

  const k = t.byKind;
  const kinds = Object.entries(k).filter(([, v]) => v.n);
  const sales = data.rows.filter((r) => r.kind === 'sale' && r.profit != null);
  const perSale = sales.length ? Math.round(sales.reduce((a, r) => a + r.profit, 0) / sales.length) : null;
  const lostN = k.return.n + k.rto.n + k.penalty.n;
  const lost = k.return.profit + k.rto.profit + k.penalty.profit;
  const needle = q.trim().toLowerCase();
  const shown = data.rows
    .filter(
      (r) =>
        (!kind || r.kind === kind) &&
        (!sku || skuKeyOf(r) === sku) &&
        (!needle || `${r.orderId || ''} ${r.itemKey || ''} ${r.sku || ''} ${r.productName || ''} ${r.ref || ''}`.toLowerCase().includes(needle)),
    )
    .sort(SORTS[sort].by);
  const picked = sku && data.skus.find((s) => s.key === sku);
  const listTitle = `${kind ? `${KIND_LABEL[kind]} payments` : 'Every payment'}${picked ? ` for ${picked.code}${picked.qty > 1 ? ` ×${picked.qty}` : ''}` : ''} (${n(shown.length)})`;

  return (
    <Loading loading={loading}>
      {header}
      <ErrorBox error={error} />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile
          tone="green"
          label="Reached your bank"
          value={rs(data.toBank)}
          sub={data.loanKept
            ? `${rs(t.net)} in the payment ${data.bank.length === 1 ? 'file' : 'files'}; Meesho kept ${rs(data.loanKept)} for its loan`
            : `${count(t.payments, 'line', 'lines')} in ${count(data.bank.length, 'bank payment', 'bank payments')}`}
        />
        <Tile tone={t.profit < 0 ? 'red' : 'teal'} label="Profit" value={rs(t.profit)} sub={t.margin == null ? '—' : `${pct(t.margin)} of money received`} />
        <Tile tone="blue" label="Sales paid" value={n(k.sale.n)} sub={perSale == null ? '—' : `${rs(perSale)} profit per sale`} />
        <Tile
          tone={lostN ? 'red' : 'green'}
          label="Returns, RTO and penalties"
          value={lostN ? rs(lost) : 'None'}
          sub={lostN ? `${count(k.return.n, 'return', 'returns')} · ${n(k.rto.n)} RTO · ${count(k.penalty.n, 'penalty', 'penalties')}` : 'Nothing came back'}
        />
      </div>

      {t.costMissing > 0 && (
        <Notice tone="amber">
          {n(t.costMissing)} payments ({rs(t.costMissingNet)}) are for products with no cost price, so they are left out of profit —{' '}
          <Link to="/health" className="underline">add the cost in Data health</Link>.
        </Notice>
      )}

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title="Bank payments" tone="green">
          <div className="overflow-x-auto">
            <table className="data">
              <thead>
                <tr>
                  <th>Platform</th>
                  <th>Payment ref (NEFT / UTR)</th>
                  <th className="r">Lines</th>
                  <th className="r">In the file</th>
                  {data.loanKept > 0 && <th className="r">Loan</th>}
                  <th className="r">Reached bank</th>
                  <th className="r">Profit</th>
                </tr>
              </thead>
              <tbody>
                {data.bank.map((b) => (
                  <tr key={`${b.platform}|${b.ref}`}>
                    <td>
                      <PlatformTag platform={b.platform} />
                      {b.shopsy && <div className="text-xs text-muted">with Shopsy orders</div>}
                    </td>
                    <td className="font-mono text-xs">{b.ref || '—'}</td>
                    <td className="r">{n(b.payments)}</td>
                    <td className="r">
                      {b.noFile ? <span className="text-xs text-muted">not imported yet</span> : <Money paise={b.net} />}
                      {b.gap !== 0 && (
                        <div className="text-[11px] text-muted" title="Meesho's payments list, before the loan, against the lines of its payment Excel">
                          List: {rs(b.listed.beforeLoan)}, {rs(Math.abs(b.gap))} {b.gap > 0 ? 'less' : 'more'}
                        </div>
                      )}
                    </td>
                    {data.loanKept > 0 && <td className="r">{b.loan ? <Money paise={-b.loan} /> : '—'}</td>}
                    <td className="r font-medium">{rs(b.toBank)}</td>
                    <td className="r"><Money paise={b.profit} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.loanKept > 0 && (
            <p className="mt-2 text-xs text-ink-2">
              Meesho takes the Instant Cash loan's EMIs out of the payment before sending it. They are on Meesho's payments list, which the nightly download
              reads, not in the payment file. They pay the loan back, so the profit here stays as it is; <Link to="/payments" className="underline">Profit after
              EMI</Link> takes them off.
            </p>
          )}
          {data.bankLeftOut && (
            <p className="mt-2 text-xs text-muted">
              {data.bankLeftOut.why === 'category' ? 'With a category picked' : 'With another platform picked'}, the amounts are what the files hold for it; Meesho's loan
              settlement for the day is left out.
            </p>
          )}
        </Card>

        <Card title="What the money was for">
          <div className="overflow-x-auto">
            <table className="data">
              <thead>
                <tr>
                  <th>Type</th>
                  <th className="r">Lines</th>
                  <th className="r">Amount</th>
                  <th className="r">Profit</th>
                </tr>
              </thead>
              <tbody>
                {kinds.map(([kk, v]) => (
                  <tr key={kk} className={`cursor-pointer ${kind === kk ? 'bg-green-50 dark:bg-green-950/40' : ''}`} onClick={() => setKind(kind === kk ? '' : kk)}>
                    <td><Chip tone={KIND_TONE[kk]}>{KIND_LABEL[kk]}</Chip></td>
                    <td className="r">{n(v.n)}</td>
                    <td className="r"><Money paise={v.net} /></td>
                    <td className="r"><Money paise={v.profit} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-muted">Pick a type to list only those payments below.</p>
          <details className="mt-3">
            <summary className="cursor-pointer text-xs text-ink-2">Step by step, from price to profit</summary>
            <table className="data mt-2">
              <tbody>
                {data.breakdown.steps.map((s) => (
                  <tr key={s.label} className={s.subtotal ? 'font-semibold' : ''}>
                    <td>{s.label}</td>
                    <td className="r">{s.subtotal ? rs(s.value) : <Money paise={s.value} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </Card>
      </div>

      <Card
        className="mt-4"
        tone="violet"
        title="By SKU"
        action={
          data.skus.length > 10 && (
            <Button variant="ghost" onClick={() => setAllSkus(!allSkus)}>
              {allSkus ? 'Show the top 10' : `Show all ${n(data.skus.length)}`}
            </Button>
          )
        }
      >
        <p className="mb-2 text-xs text-ink-2">Usual payout is the middle of all its kept sales. Pick a SKU to list only its payments below.</p>
        <div className="overflow-x-auto">
          <table className="data">
            <thead>
              <tr>
                <th>SKU</th>
                <th className="r">Sales</th>
                <th className="r">Returns · RTO</th>
                <th className="r">Received</th>
                <th className="r">Profit</th>
                <th className="r">Paid per sale</th>
                <th className="r">Usual payout</th>
              </tr>
            </thead>
            <tbody>
              {(allSkus ? data.skus : data.skus.slice(0, 10)).map((s) => {
                const perSku = s.sales ? Math.round(s.salesNet / s.sales) : null;
                const below = perSku != null && s.payout && perSku <= s.payout.usual - 500;
                return (
                  <tr key={s.key} className={`cursor-pointer ${sku === s.key ? 'bg-violet-50 dark:bg-violet-950/40' : ''}`} onClick={() => setSku(sku === s.key ? null : s.key)}>
                    <td>
                      <div className="font-medium text-ink">{s.code}{s.qty > 1 ? ` ×${s.qty}` : ''}</div>
                      <div className="flex items-center gap-2 text-xs text-muted">
                        <PlatformTag platform={s.platform} />
                        {s.product && <span className="truncate">{s.product}</span>}
                      </div>
                    </td>
                    <td className="r">{n(s.sales)}</td>
                    <td className="r text-ink-2">{n(s.returns)} · {n(s.rto)}</td>
                    <td className="r"><Money paise={s.received} /></td>
                    <td className="r">{s.costMissing ? <span className="text-xs text-muted">no cost price</span> : <Money paise={s.profit} />}</td>
                    <td className={`r ${below ? 'text-red-600 dark:text-red-400' : ''}`} title={below ? 'At least ₹5 under its usual payout' : undefined}>
                      {perSku == null ? '—' : rs(perSku)}
                    </td>
                    <td className="r text-ink-2">{s.payout ? rs(s.payout.usual) : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <Card
        className="mt-4"
        title={listTitle}
        action={
          <div className="flex flex-wrap items-center gap-2">
            {(kind || sku || q) && (
              <Button variant="ghost" onClick={() => { setKind(''); setSku(null); setQ(''); }}>
                Show all
              </Button>
            )}
            <Select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Type of payment">
              <option value="">Every type</option>
              {kinds.map(([kk]) => (
                <option key={kk} value={kk}>{KIND_LABEL[kk]}</option>
              ))}
            </Select>
            <Select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Order of the list">
              {Object.entries(SORTS).map(([kk, s]) => (
                <option key={kk} value={kk}>{s.label}</option>
              ))}
            </Select>
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Order ID or SKU" aria-label="Search this day's payments" />
          </div>
        }
      >
        <p className="mb-2 text-xs text-ink-2">Click a payment to see how it adds up, the order it was for and its usual payout.</p>
        {!shown.length ? (
          <Empty>No payments match.</Empty>
        ) : (
          <>
            <PaymentTable key={date} rows={shown.slice(0, limit)} usualBasis="the middle of all its kept sales" />
            {shown.length > limit && (
              <div className="mt-3 flex items-center gap-3 text-sm text-ink-2">
                Showing {n(limit)} of {n(shown.length)}
                <Button onClick={() => setLimit(limit + 200)}>Show more</Button>
              </div>
            )}
          </>
        )}
      </Card>
    </Loading>
  );
}

function DayLink({ day, label, title }) {
  const cls = 'inline-flex items-center whitespace-nowrap rounded-md border border-line px-3 py-1.5 text-sm font-medium';
  if (!day) return <span className={`${cls} text-muted opacity-60`}>{label}</span>;
  return (
    <Link to={`/payments/day/${day}`} className={`${cls} bg-raised text-ink hover:bg-wash`} title={title}>
      {label}
    </Link>
  );
}
