import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api, qs, useApi } from '../lib/api.js';
import { useFilters } from '../lib/filters.jsx';
import { n, niceDate, platformLabel, rs, today } from '../lib/format.js';
import { Button, Card, Chip, Empty, ErrorBox, Input, Loading, Money, Notice, PageHeader, PlatformTag, Select, Status, Tile } from '../components/ui.jsx';

/**
 * Money the business spends that no payment file shows: loan EMIs, ads paid from the
 * bank or a card, rent, staff, bills. The seller enters each once (or as a repeating
 * payment); every report takes them off the profit from payments on the dates they are
 * paid. Of a loan EMI only the interest and fees count; the rest pays the loan back.
 */
const KINDS = {
  loan: { label: 'Loan EMI', tone: 'amber' },
  ads: { label: 'Ads', tone: 'violet' },
  rent: { label: 'Rent', tone: 'blue' },
  staff: { label: 'Staff', tone: 'teal' },
  bills: { label: 'Bills', tone: 'coral' },
  other: { label: 'Other', tone: 'gray' },
};
const COST_CHOICES = [
  ['ads', 'Ads paid outside the payment files'],
  ['rent', 'Rent'],
  ['staff', 'Staff'],
  ['bills', 'Bills: electricity, internet, phone'],
  ['other', 'Something else'],
];
const STEP = { loan: 'Loan interest and fees', ads: 'Ads', rent: 'Rent', staff: 'Staff', bills: 'Bills', other: 'Other' };
const EVERY = { daily: 'a day', weekly: 'a week', monthly: 'a month' };
const exact = (paise) => rs(paise, { exact: paise % 100 !== 0 });

export default function OtherCosts() {
  const { filters } = useFilters();
  const { data, error, loading, reload } = useApi(`/reports/other-costs${qs(filters)}`);
  const [form, setForm] = useState(null);
  const [msg, setMsg] = useState(null);
  const [err, setErr] = useState(null);

  if (!data) return <><ErrorBox error={error} />{!error && <Empty>Loading…</Empty>}</>;
  const t = data.total;
  const open = (f) => {
    setMsg(null);
    setErr(null);
    setForm(f);
  };
  const saved = (text) => {
    setForm(null);
    setMsg(text);
    reload();
  };
  const act = async (fn, text) => {
    setErr(null);
    try {
      await fn();
      setMsg(text);
      reload();
    } catch (e) {
      setErr(e.message);
    }
  };

  return (
    <Loading loading={loading}>
      <PageHeader
        title="Other costs"
        subtitle="Money your business spends that no payment file shows. Profit after other costs takes these off the profit from payments, on the dates you paid them."
      >
        {!form && (
          <div className="flex gap-2">
            <Button variant="primary" onClick={() => open(blank('loan'))}>Add a loan</Button>
            <Button onClick={() => open(blank(''))}>Add a cost</Button>
          </div>
        )}
      </PageHeader>
      <ErrorBox error={error || err} />
      {msg && <div className="mb-3"><Status kind="good">{msg}</Status></div>}
      {form && <CostForm key={form.id || form.values.kind || 'new'} form={form} onCancel={() => setForm(null)} onSaved={saved} />}

      {data.costs.length === 0 ? (
        !form && <Intro />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Tile tone="teal" label="Profit from payments" value={rs(data.profitFromPayments)} sub={<Link to="/payments" className="underline">From the payments received</Link>} />
            <Tile
              tone="coral"
              label="Other costs"
              value={rs(t.cost)}
              sub={t.unsplit ? `Not counted yet: ${rs(t.unsplit)} of EMIs whose interest isn't known` : `${n(t.payments)} payment${t.payments === 1 ? '' : 's'} in this range`}
            />
            <Tile tone={data.profitAfter < 0 ? 'red' : 'green'} label="Profit after other costs" value={rs(data.profitAfter)} sub="Profit from payments less other costs" />
            <Tile
              tone={data.profitAfterEmi < 0 ? 'red' : 'indigo'}
              label="Profit after EMI"
              value={rs(data.profitAfterEmi)}
              sub={`After ${rs(t.paid + data.meeshoLoan.total)} paid out, every EMI in full`}
            />
          </div>
          {data.leftOut.payments > 0 && (
            <div className="mt-3">
              <Notice tone="blue">
                {data.leftOut.why === 'category'
                  ? `Other costs aren't tied to a category, so all of them are left out while one is picked: ${rs(data.leftOut.cost)} in this range.`
                  : `Costs for the whole business or another platform are left out while a platform is picked: ${rs(data.leftOut.cost)} in this range.`}
              </Notice>
            </div>
          )}

          <Card className="mt-4" tone="green" title="Your costs">
            <CostTable
              costs={data.costs}
              onEdit={(c) => open(fromCost(c))}
              onStop={(c) => {
                if (!window.confirm(`Stop ${c.label} after today? Payments after today won't be counted; the ones made so far stay.`)) return;
                act(() => api(`/other-costs/${c.id}`, { method: 'PUT', body: { ...fromCost(c).values, endDate: data.today } }), `${c.label} stopped after today.`);
              }}
              onRemove={(c) => {
                if (!window.confirm(`Remove ${c.label}? It comes out of every report, with the ${n(c.paidCount)} payment${c.paidCount === 1 ? '' : 's'} made so far.`)) return;
                act(() => api(`/other-costs/${c.id}`, { method: 'DELETE' }), `${c.label} removed.`);
              }}
            />
          </Card>

          <Months months={data.months} />
          <PaidList rows={data.rows} count={data.rowCount} />
        </>
      )}
      <MeeshoLoan loan={data.meeshoLoan} />
    </Loading>
  );
}

/** Meesho Instant Cash EMIs: taken out of the payouts, read from Meesho's payments list each night. */
function MeeshoLoan({ loan }) {
  if (!loan.days.length) return null;
  return (
    <Card className="mt-4" tone="amber" title={`Meesho loan, taken from your payouts: ${rs(loan.total)} in this range`}>
      <p className="mb-2 max-w-3xl text-xs text-ink-2">
        Meesho takes these out of its payments before sending them, and the app reads them from Meesho's payments list every night, so you don't add
        them here. They count in full in Profit after EMI. Their interest isn't counted against profit yet: that needs what the loan paid you, from
        Meesho's Instant Cash dashboard.
      </p>
      <div className="max-h-80 overflow-auto">
        <table className="data">
          <thead>
            <tr>
              <th>Payment</th>
              <th className="r">Taken for the loan</th>
              <th className="r">Reached your bank</th>
            </tr>
          </thead>
          <tbody>
            {loan.days.map((d) => (
              <tr key={d.date}>
                <td className="whitespace-nowrap"><Link to={`/payments/day/${d.date}`} className="underline">{niceDate(d.date)}</Link></td>
                <td className="r"><Money paise={-d.loan} exact={d.loan % 100 !== 0} /></td>
                <td className="r text-ink-2">{exact(d.net)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function Intro() {
  return (
    <Card tone="green" title="What to add here">
      <ul className="max-w-3xl list-disc space-y-2 pl-5 text-sm text-ink-2">
        <li>
          <b className="font-medium text-ink">Loan EMIs paid from your bank</b>, such as a business loan. Only the interest and fees count against profit;
          the rest of each EMI pays the loan back. Profit after EMI on the Payments page takes off every EMI in full. Meesho Instant Cash EMIs come out of
          your Meesho payouts, and the app reads them from Meesho's payments list every night, so don't add those here.
        </li>
        <li>
          <b className="font-medium text-ink">Ads paid from your bank or card</b>, such as Flipkart ads wallet top-ups. Meesho ads come out of your payouts
          and are already in the payment files.
        </li>
        <li><b className="font-medium text-ink">Rent, staff and bills</b> such as electricity, internet and phone.</li>
      </ul>
    </Card>
  );
}

/** The form's starting values for a new loan (kind 'loan') or a new cost (kind ''). */
function blank(kind) {
  return {
    id: null,
    values: {
      kind, label: '', platform: '', rupees: '', borrowedRupees: '', repeats: kind === 'loan' ? 'monthly' : 'once',
      times: '', startDate: today(), endDate: '', note: '',
    },
  };
}

function fromCost(c) {
  return {
    id: c.id,
    values: {
      kind: c.kind, label: c.label, platform: c.platform || '', rupees: c.amount / 100, borrowedRupees: c.borrowed == null ? '' : c.borrowed / 100,
      repeats: c.repeats, times: c.times ?? '', startDate: c.startDate, endDate: c.endDate || '', note: c.note || '',
    },
  };
}

function Field({ label, children, hint }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-xs text-ink-2">
      {label}
      {children}
      {hint && <span className="text-[11px] text-muted">{hint}</span>}
    </label>
  );
}

function CostForm({ form, onCancel, onSaved }) {
  const [v, setV] = useState(form.values);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const box = useRef(null);
  // The form opens above the list, so an Edit further down would open it out of sight.
  useEffect(() => {
    box.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const loan = v.kind === 'loan';
  const repeating = v.repeats !== 'once';

  const save = async () => {
    setErr(null);
    setBusy(true);
    try {
      const body = { ...v, times: loan && repeating ? v.times : null, endDate: !loan && repeating ? v.endDate : null };
      await api(form.id ? `/other-costs/${form.id}` : '/other-costs', { method: form.id ? 'PUT' : 'POST', body });
      onSaved(`${v.label.trim()} saved. Every report takes it off profit on the dates it is paid.`);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={box} className="scroll-mt-4">
      <Card className="mb-4" tone="green" title={form.id ? `Change ${form.values.label}` : loan ? 'Add a loan' : 'Add a cost'}>
        <ErrorBox error={err} />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {!loan && (
            <Field label="What it is for">
              <Select value={v.kind} onChange={set('kind')} className="w-full">
                <option value="" disabled>Pick one…</option>
                {COST_CHOICES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </Select>
            </Field>
          )}
          <Field label="Name">
            <Input value={v.label} onChange={set('label')} placeholder={loan ? 'Meesho Instant Cash' : v.kind === 'ads' ? 'Flipkart ads wallet' : 'Shop rent'} className="w-full" />
          </Field>
          <Field label="Platform" hint="Pick one when the cost belongs to it, so it shows with that platform's profit.">
            <Select value={v.platform} onChange={set('platform')} className="w-full">
              <option value="">Whole business</option>
              {['meesho', 'flipkart', 'shopsy'].map((p) => <option key={p} value={p}>{platformLabel(p)}</option>)}
            </Select>
          </Field>
          {loan && (
            <Field
              label="Loan amount that reached your bank (₹)"
              hint="After any processing fee taken off it. Leave it empty if you don't know it yet: the EMIs still count in Profit after EMI, and their interest counts once it's filled in."
            >
              <Input type="number" min="0" step="0.01" inputMode="decimal" value={v.borrowedRupees} onChange={set('borrowedRupees')} className="w-full" />
            </Field>
          )}
          <Field label={loan ? 'Each EMI (₹)' : 'Amount (₹)'}>
            <Input type="number" min="0" step="0.01" inputMode="decimal" value={v.rupees} onChange={set('rupees')} className="w-full" />
          </Field>
          <Field label={loan ? 'EMIs are paid' : 'How often'}>
            <Select value={v.repeats} onChange={set('repeats')} className="w-full">
              {(loan ? [['monthly', 'Every month'], ['weekly', 'Every week'], ['daily', 'Every day'], ['once', 'In one payment']] : [['once', 'Once'], ['monthly', 'Every month'], ['weekly', 'Every week'], ['daily', 'Every day']])
                .map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </Select>
          </Field>
          {loan && repeating && (
            <Field label="Number of EMIs">
              <Input type="number" min="1" step="1" inputMode="numeric" value={v.times} onChange={set('times')} className="w-full" />
            </Field>
          )}
          <Field label={loan ? (repeating ? 'First EMI on' : 'Paid on') : repeating ? 'First paid on' : 'Paid on'}>
            <Input type="date" value={v.startDate} onChange={set('startDate')} className="w-full" />
          </Field>
          {!loan && repeating && (
            <Field label="Last payment on" hint="Leave empty while it goes on.">
              <Input type="date" value={v.endDate} onChange={set('endDate')} className="w-full" />
            </Field>
          )}
          <Field label="Note (optional)">
            <Input value={v.note} onChange={set('note')} className="w-full" />
          </Field>
        </div>
        {loan && <LoanPreview v={v} />}
        {form.id && repeating && (
          <p className="mt-3 max-w-3xl text-xs text-ink-2">
            A change here applies to every payment of it, the ones already made too. If the amount changed from a date, set the last payment here to
            before that date, then add a new cost from it.
          </p>
        )}
        <p className="mt-3 max-w-3xl text-xs text-ink-2">
          {loan
            ? 'Add loans whose EMIs leave your bank account. Meesho Instant Cash EMIs are read from Meesho\'s payments list every night, so adding them here would count them twice. A loan insurance premium that Meesho took from a payout is already in the payment files, so it doesn\'t need adding.'
            : v.kind === 'ads'
              ? 'Only ads you pay from your bank or card, such as Flipkart ads wallet top-ups. Meesho ads come out of your payouts and are already in the payment files.'
              : 'Each payment counts against profit on the day it is paid, in the range that day falls in.'}
        </p>
        <div className="mt-3 flex gap-2">
          <Button variant="primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
          <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        </div>
      </Card>
    </div>
  );
}

/** What the loan costs, worked out as the seller types, the same way the reports do. */
function LoanPreview({ v }) {
  const emi = Math.round(Number(v.rupees) * 100);
  const count = v.repeats === 'once' ? 1 : Number(v.times);
  const got = Math.round(Number(v.borrowedRupees) * 100);
  if (!(emi > 0 && Number.isInteger(count) && count > 0)) return null;
  const total = emi * count;
  if (v.borrowedRupees === '' || v.borrowedRupees == null) {
    return (
      <div className="mt-3 rounded-lg bg-wash px-3 py-2 text-sm text-ink-2">
        You repay <b className="font-medium text-ink">{exact(total)}</b> in all. Each EMI counts in full in Profit after EMI. Add the loan amount that reached
        your bank to see how much of it is interest, which then counts against profit too.
      </div>
    );
  }
  if (!(got > 0)) return null;
  const extra = total - got;
  if (extra < 0) {
    return <div className="mt-3"><Status kind="warn">The EMIs add up to {exact(total)}, less than the {exact(got)} the loan put in your bank. Check the figures.</Status></div>;
  }
  const per = Math.round(extra / count);
  return (
    <div className="mt-3 rounded-lg bg-wash px-3 py-2 text-sm text-ink-2">
      You repay <b className="font-medium text-ink">{exact(total)}</b> in all. <b className="font-medium text-ink">{exact(extra)}</b> of that is interest and fees
      {count > 1 ? <>, about <b className="font-medium text-ink">{exact(per)}</b> of each EMI</> : ''}: that part counts against profit. The other{' '}
      {count > 1 ? `${exact(emi - per)} of each EMI` : exact(got)} pays the loan back.
    </div>
  );
}

function schedule(c) {
  if (c.repeats === 'once') return `On ${niceDate(c.startDate)}`;
  if (c.planned) return `${n(c.planned)} ${c.kind === 'loan' ? 'EMIs' : 'payments'}, ${niceDate(c.startDate)} to ${niceDate(c.lastDate)}`;
  if (c.endDate) return `${niceDate(c.startDate)} to ${niceDate(c.endDate)}`;
  return `From ${niceDate(c.startDate)}, no end date`;
}

function state(c) {
  if (c.status === 'upcoming') return `Starts ${niceDate(c.startDate)}`;
  if (c.status === 'running') return `Next ${niceDate(c.next)}`;
  return c.repeats === 'once' ? 'Paid' : c.endDate && (!c.lastDate || c.endDate < c.lastDate) ? 'Stopped' : 'Finished';
}

function CostTable({ costs, onEdit, onStop, onRemove }) {
  return (
    <div className="overflow-x-auto">
      <table className="data">
        <thead>
          <tr>
            <th>Cost</th>
            <th>Platform</th>
            <th className="r">Amount</th>
            <th>When</th>
            <th className="r">Paid so far</th>
            <th className="r">Counted against profit</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {costs.map((c) => (
            <tr key={c.id}>
              <td className="min-w-60">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-ink">{c.label}</span>
                  <Chip tone={KINDS[c.kind]?.tone || 'gray'}>{c.kindLabel}</Chip>
                </div>
                {c.loan && (c.loan.interestKnown ? (
                  <div className="mt-0.5 text-xs text-ink-2">
                    Got {exact(c.borrowed)}, repay {exact(c.loan.total)}: {exact(c.loan.extra)} interest and fees, about {exact(c.loan.perEmi)} of each EMI
                  </div>
                ) : (
                  <div className="mt-0.5 text-xs text-ink-2">
                    Repay {exact(c.loan.total)} in all. Interest not known yet: <button type="button" className="underline" onClick={() => onEdit(c)}>add the amount it put in your bank</button>
                  </div>
                ))}
                {c.note && <div className="mt-0.5 text-xs text-muted">{c.note}</div>}
              </td>
              <td>{c.platform ? <PlatformTag platform={c.platform} /> : <span className="whitespace-nowrap text-ink-2">Whole business</span>}</td>
              <td className="r">
                {exact(c.amount)}
                <div className="text-xs text-muted">{c.repeats === 'once' ? 'once' : EVERY[c.repeats]}</div>
              </td>
              <td className="whitespace-nowrap">
                {schedule(c)}
                <div className="text-xs text-muted">{state(c)}</div>
              </td>
              <td className="r">
                {rs(c.sofar.paid)}
                <div className="text-xs text-muted">{c.planned ? `${n(c.paidCount)} of ${n(c.planned)}` : `${n(c.paidCount)} payment${c.paidCount === 1 ? '' : 's'}`}</div>
              </td>
              <td className="r">
                {c.loan && !c.loan.interestKnown ? <span className="text-xs text-muted">interest not known yet</span> : <Money paise={-c.sofar.cost} />}
                {c.sofar.repaid > 0 && <div className="text-xs text-muted">{rs(c.sofar.repaid)} paid the loan back</div>}
              </td>
              <td className="r whitespace-nowrap">
                <Button variant="ghost" onClick={() => onEdit(c)}>Edit</Button>
                {c.kind !== 'loan' && c.repeats !== 'once' && c.status === 'running' && <Button variant="ghost" onClick={() => onStop(c)}>Stop</Button>}
                <Button variant="ghost" onClick={() => onRemove(c)}>Remove</Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Months({ months }) {
  if (!months.length) return null;
  const kinds = Object.keys(KINDS).filter((k) => months.some((m) => m.byKind[k]?.cost));
  return (
    <Card className="mt-4" title="Month by month (by the date paid)">
      <div className="overflow-x-auto">
        <table className="data">
          <thead>
            <tr>
              <th>Month</th>
              {kinds.map((k) => <th key={k} className="r">{STEP[k]}</th>)}
              <th className="r">Counted against profit</th>
              <th className="r">Loan paid back</th>
              <th className="r">All paid out</th>
            </tr>
          </thead>
          <tbody>
            {months.map((m) => (
              <tr key={m.month}>
                <td className="whitespace-nowrap">{monthName(m.month)}</td>
                {kinds.map((k) => <td key={k} className="r">{m.byKind[k]?.cost ? rs(m.byKind[k].cost) : '—'}</td>)}
                <td className="r font-medium">{rs(m.cost)}</td>
                <td className="r text-ink-2">{m.repaid ? rs(m.repaid) : '—'}</td>
                <td className="r text-ink-2">{rs(m.paid)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

const monthName = (ym) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });

function PaidList({ rows, count }) {
  if (!rows.length) return <Card className="mt-4" title="Payments in this range"><Empty>No other costs were paid in this range.</Empty></Card>;
  return (
    <Card className="mt-4" title={`Payments in this range (${n(count)})`}>
      <div className="overflow-x-auto">
        <table className="data">
          <thead>
            <tr>
              <th>Date</th>
              <th>Cost</th>
              <th>Platform</th>
              <th className="r">Paid</th>
              <th className="r">Counted against profit</th>
              <th className="r">Paid the loan back</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.id}|${r.n}`}>
                <td className="whitespace-nowrap">{niceDate(r.date)}</td>
                <td>
                  {r.label}
                  {r.kind === 'loan' && <span className="ml-2 text-xs text-muted">EMI {n(r.n)}</span>}
                </td>
                <td>{r.platform ? <PlatformTag platform={r.platform} /> : <span className="whitespace-nowrap text-ink-2">Whole business</span>}</td>
                <td className="r">{exact(r.paid)}</td>
                <td className="r">{r.unsplit ? <span className="text-xs text-muted">interest not known yet</span> : <Money paise={-r.cost} exact={r.cost % 100 !== 0} />}</td>
                <td className="r text-ink-2">{r.repaid ? exact(r.repaid) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {count > rows.length && <p className="mt-2 text-xs text-muted">Showing the latest {n(rows.length)}. Narrow the dates to see the others.</p>}
    </Card>
  );
}
