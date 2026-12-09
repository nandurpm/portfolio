import { useMemo, useState, type FormEvent } from 'react';
import { CalendarDays, Plus } from 'lucide-react';
import { money } from '../domain/calculate';
import { displayDate, today } from '../domain/dates';
import { liquidKinds } from '../domain/ledger';
import { addBillReminder, billCandidates, linkBillReceipt, recordBillPayment, upcomingDues,
  type BillDue, type BillReceipt, type DueRange } from '../domain/upcoming-dues';
import { userError } from '../domain/user-error';
import { store, usePlan } from '../store';
import { Badge, Field, Modal, Section, useUi } from './UI';
import './upcoming-dues.css';

type Props = { navigate: (page: string, section?: string) => void; asOf?: string };
const inputMethods = ['UPI', 'Bank', 'Cash', 'Card', 'Other'];
const receiptKey = (r: BillReceipt) => `${r.source}:${r.id}`;

export function UpcomingDues({ navigate, asOf = today() }: Props) {
  const p = usePlan();
  const { toast, confirm } = useUi();
  const [days, setDays] = useState<DueRange>(7);
  const [expanded, setExpanded] = useState(false);
  const [adding, setAdding] = useState(false);
  const [paying, setPaying] = useState<BillDue | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [reminder, setReminder] = useState({ categoryId: '', firstDueDate: asOf, everyMonths: '1', billAmount: '' });
  const [payment, setPayment] = useState({ date: asOf, amount: '', accountId: '', payment: 'UPI' });
  const [selected, setSelected] = useState('');
  const [linking, setLinking] = useState(false);
  const dues = useMemo(() => upcomingDues(p, asOf, days), [p, asOf, days]);
  const eligibleCategories = p.categories.filter((c) => c.active && c.group === 'Living' && c.role === 'regular' &&
    !p.provisions?.some((prov) => prov.categoryId === c.id && prov.enabled));
  const accounts = p.accounts?.filter((a) => a.active && liquidKinds.includes(a.kind)) ?? [];
  let candidates: BillReceipt[] = [];
  if (paying) {
    try {
      candidates = billCandidates(p, paying, asOf).filter((r) => r.amount <= paying.remaining);
    } catch { /* A synced edit removed this provision; mutation will reject the old selection. */ }
  }
  const shown = expanded ? dues : dues.slice(0, 5);
  const remaining = dues.reduce((sum, r) => sum + r.remaining, 0);
  const formatDate = (d: string) => displayDate(d, p.settings.dateFormat);
  const manage = () => navigate('balances', 'Bills and provision balances');

  function openReminder() {
    setError('');
    setReminder({ categoryId: '', firstDueDate: asOf, everyMonths: '1', billAmount: '' });
    setAdding(true);
  }
  function openPayment(bill: BillDue) {
    setError('');
    setPayment({ date: asOf, amount: String(bill.remaining), accountId: '', payment: 'UPI' });
    setSelected('');
    setLinking(false);
    setPaying(bill);
  }
  async function save(action: () => Promise<void>) {
    if (pending) return;
    setPending(true);
    setError('');
    try { await action(); } catch (e) { setError(userError(e)); } finally { setPending(false); }
  }
  function add(e: FormEvent) {
    e.preventDefault();
    void save(async () => {
      if (!await confirm('Save recurring bill?', 'This replaces the category’s default forecast from the first due month: the bill amount in due months, zero in other months. Earlier budgets and manual monthly overrides are kept. No transaction, cash reserve, or push notification is created.', false, 'Save bill reminder')) return;
      store.change('Add recurring bill reminder', (d) => addBillReminder(d, {
        ...reminder, everyMonths: Number(reminder.everyMonths), billAmount: Number(reminder.billAmount),
      }));
      setAdding(false);
      toast('Bill reminder saved. No expense was recorded.');
    });
  }
  function settle(e: FormEvent) {
    e.preventDefault();
    if (!paying) return;
    const bill = paying;
    void save(async () => {
      if (linking) {
        const receipt = candidates.find((r) => receiptKey(r) === selected);
        if (!receipt) throw Error('Select the payment already recorded for this bill.');
        if (!await confirm('Link this payment?', `${money(receipt.amount)} recorded on ${formatDate(receipt.date)} will be linked to ${bill.label}. No new expense will be added.`, false, 'Link existing payment')) return;
        store.change('Link existing bill payment', (d) => linkBillReceipt(d, bill, receipt, asOf));
        setPaying(null);
        toast('Existing payment linked. No duplicate transaction was added.');
        return;
      }
      if (!payment.accountId || !payment.date || !Number.isFinite(Number(payment.amount)) || Number(payment.amount) <= 0)
        throw Error('Enter the date and amount paid, and choose the payment account.');
      if (!await confirm('Record a new bill payment?', `Use this only if you paid ${money(Number(payment.amount))} on ${formatDate(payment.date)} and haven’t already entered it. This adds one expense and links it to ${bill.label}.`, false, 'Record new expense')) return;
      store.change('Record bill payment', (d) => recordBillPayment(d, bill, { ...payment, amount: Number(payment.amount) }, asOf));
      setPaying(null);
      toast('Payment recorded and linked to the bill.');
    });
  }

  return (
    <>
      <Section title="Upcoming dues" caption="Bills and EMI due dates. Includes the last 30 days if payment isn’t fully recorded." className="upcoming-dues"
        action={<div className="dues-range" role="group" aria-label="Upcoming due date range">
          {([7, 30] as const).map((n) => <button key={n} type="button" className={days === n ? 'button small' : 'button small secondary'}
            aria-pressed={days === n} onClick={() => { setDays(n); setExpanded(false); }}>{n} days</button>)}
        </div>}>
        {dues.length > 0 ? <>
          <p className="dues-total"><strong>{money(remaining)}</strong> <span>not yet recorded in this view</span></p>
          <ul className="dues-list">
            {shown.map((r) => <li key={r.id}>
              <CalendarDays size={19} aria-hidden="true" />
              <div className="dues-detail">
                <strong>{r.label}</strong>
                <small>{r.kind === 'emi' ? 'EMI' : 'Bill'} · Due {formatDate(r.dueDate)}</small>
                {r.paid > 0 && r.remaining > 0 && <small>{money(r.paid)} recorded of {money(r.amount)}</small>}
              </div>
              <div className="dues-amount">
                <strong>{money(r.remaining || r.amount)}</strong>
                <Badge tone={r.remaining === 0 ? 'green' : 'neutral'}>{r.status}</Badge>
              </div>
              {r.remaining > 0 && (r.kind === 'emi'
                ? <button className="button small secondary" type="button" onClick={() => navigate('loan')}>Open loans</button>
                : <button className="button small secondary" type="button" aria-label={`Review payment for ${r.label}`} onClick={() => openPayment(r)}>Review payment</button>)}
            </li>)}
          </ul>
          {dues.length > 5 && <button type="button" className="button small secondary" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? 'Show fewer' : `Show all ${dues.length} dues`}</button>}
        </> : <p className="dues-empty">No bills or EMIs due in the next {days} days. Add a recurring bill to see it here.</p>}
        <div className="dues-actions">
          <button type="button" className="button small" onClick={openReminder}><Plus size={16} aria-hidden="true" />Add recurring bill</button>
          <button type="button" className="button small secondary" onClick={manage}>Manage bills</button>
        </div>
      </Section>
      {adding && <Modal title="Add recurring bill" onClose={() => { if (!pending) setAdding(false); }}>
        <form className="dues-form" onSubmit={add}>
          <p className="muted">Adds a due-date reminder in this app and adjusts the forecast, not your recorded expenses.</p>
          {eligibleCategories.length ? <Field label="Expense category">
            <select required value={reminder.categoryId} onChange={(e) => setReminder({ ...reminder, categoryId: e.target.value })}>
              <option value="">Select a category</option>
              {eligibleCategories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field> : <p>No unused living expense categories. Add one in Budgets or edit an existing bill in Balances & provisions.</p>}
          <Field label="First due date"><input required type="date" value={reminder.firstDueDate} onChange={(e) => setReminder({ ...reminder, firstDueDate: e.target.value })} /></Field>
          <Field label="Repeat every (months)"><input required type="number" min="1" max="60" value={reminder.everyMonths} onChange={(e) => setReminder({ ...reminder, everyMonths: e.target.value })} /></Field>
          <Field label="Bill amount (₹)"><input required type="number" min="0.01" step="0.01" value={reminder.billAmount} onChange={(e) => setReminder({ ...reminder, billAmount: e.target.value })} /></Field>
          {error && <p role="alert">{error}</p>}
          <div className="modal-actions"><button type="button" className="button secondary" disabled={pending} onClick={() => setAdding(false)}>Cancel</button><button type="submit" className="button" disabled={pending || !eligibleCategories.length}>Review reminder</button></div>
        </form>
      </Modal>}
      {paying && <Modal title={`Review ${paying.label} payment`} onClose={() => { if (!pending) setPaying(null); }}>
        <form className="dues-form" onSubmit={settle}>
          <p className="muted">{money(paying.remaining)} left to verify for the bill due {formatDate(paying.dueDate)}. This does not make a payment.</p>
          <label className="dues-checkbox"><input type="checkbox" checked={linking} onChange={(e) => { setError(''); setLinking(e.target.checked); }} /> I already recorded this payment</label>
          {linking ? <Field label="Existing transaction" hint="Only payments not already linked to a bill are listed.">
            <select required value={selected} onChange={(e) => setSelected(e.target.value)}>
              <option value="">Select recorded payment</option>
              {candidates.map((r) => <option key={receiptKey(r)} value={receiptKey(r)}>{formatDate(r.date)} · {money(r.amount)} · {r.label || (r.source === 'ledger' ? 'Account activity' : 'Daily entry')}</option>)}
            </select>
            {!candidates.length && <p>No eligible payment found. Check Entries or Account Activity before adding a new expense.</p>}
          </Field> : <>
            <Field label="Date paid"><input required type="date" max={asOf} value={payment.date} onChange={(e) => setPayment({ ...payment, date: e.target.value })} /></Field>
            <Field label="Amount actually paid (₹)"><input required type="number" min="0.01" max={paying.remaining} step="0.01" value={payment.amount} onChange={(e) => setPayment({ ...payment, amount: e.target.value })} /></Field>
            <Field label="Payment account"><select required value={payment.accountId} onChange={(e) => setPayment({ ...payment, accountId: e.target.value })}>
              <option value="">Select account</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              <option value="__unallocated">Unallocated cash (no account)</option>
            </select></Field>
            <Field label="Payment method"><select value={payment.payment} onChange={(e) => setPayment({ ...payment, payment: e.target.value })}>
              {inputMethods.map((m) => <option key={m}>{m}</option>)}
            </select></Field>
          </>}
          {error && <p role="alert">{error}</p>}
          <div className="modal-actions"><button type="button" className="button secondary" disabled={pending} onClick={() => setPaying(null)}>Cancel</button><button type="submit" className="button" disabled={pending || (linking && !candidates.length)}>Review before saving</button></div>
        </form>
      </Modal>}
    </>
  );
}
