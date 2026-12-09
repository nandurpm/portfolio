import { describe, expect, it } from 'vitest';
import { freshPlan } from '../src/domain/defaults';
import { addBillReminder, billCandidates, linkBillReceipt, recordBillPayment, upcomingDues } from '../src/domain/upcoming-dues';
import type { LedgerTransaction, LoanRow, Plan } from '../src/domain/types';
import { validatePlan } from '../src/domain/validation';
import { actual, fullAmount, key } from '../src/domain/calculate';

const asOf = '2026-12-28';
const target = { provisionId: 'electricity', dueMonth: '2027-01' };
const emi = (id: string, dueDate: string, amount: number): LoanRow => ({
  id, dueDate, month: dueDate.slice(0, 7), emi: amount, principal: amount, interest: 0,
  balance: 0, paidBeforeOpening: false, paid: false, paidAmount: 0, paidDate: '',
});
const expense = (id: string, date: string, amount: number): LedgerTransaction => ({
  id, date, amount, kind: 'expense', expenseCategoryId: 'demo-bill', description: 'Electricity', note: '',
});
function sample(): Plan {
  const p = freshPlan();
  p.settings.planStart = '2026-11';
  p.settings.planEnd = '2027-12';
  p.entries = [];
  p.ledgerTransactions = [];
  p.reconciliations = [];
  p.loan.rows = [];
  p.accounts = [];
  p.additionalLoans = [];
  p.categories.push({ id: 'demo-bill', name: 'Demo electricity', group: 'Living', role: 'regular',
    amount: 0, timing: 'Fixed day', day: 8, months: [], active: true, note: '' });
  p.provisions = [{
    id: 'electricity', categoryId: 'demo-bill', enabled: true,
    startMonth: '2026-12', firstDueMonth: '2027-01', everyMonths: 1,
    monthlyAmount: 0, billAmount: 750, openingReserve: 0, allocationDay: 1, dueDay: 8,
  }];
  return p;
}

describe('upcoming dues', () => {
  it('uses the contractual day and a deterministic 7/30-day calendar window across year boundaries', () => {
    const p = sample();
    p.loan.rows.push(emi('before', '2026-11-10', 500), emi('overdue', '2026-12-18', 700),
      emi('today', asOf, 900), emi('seven', '2027-01-03', 1732.44), emi('eight', '2027-01-04', 42));
    const expected = ['emi:original:overdue', 'emi:original:today', 'emi:original:seven'];
    expect(upcomingDues(p, asOf, 7).map((x) => x.id)).toEqual(expected);
    expect(upcomingDues(p, asOf, 30).map((x) => x.id))
      .toEqual([...expected, 'emi:original:eight', 'bill:electricity:2027-01']);
    expect(upcomingDues(p, asOf, 7)[0].status).toBe('Date passed · verify');
    expect(upcomingDues(p, asOf, 7)[1].status).toBe('Due today');
    expect(upcomingDues(p, asOf, 7)[2].amount).toBe(1732.44);
  });

  it('uses scheduled amounts, marks only records already made and does not invent or duplicate loans', () => {
    const p = sample();
    p.loan.rows.push(emi('same', '2027-01-01', 900), emi('same', '2027-01-01', 900));
    p.additionalLoans = [{
      id: 'lender', name: 'Demo lender', principal: 90, monthlyEmi: 90, tenure: 1, firstDueDate: '2027-01-09',
      note: 'Not a receipt', rows: [emi('lender-row', '2027-01-09', 102.56)],
    }];
    const cat = p.categories.find((c) => c.role === 'emi' && !c.loanId)!;
    p.entries.push({ id: 'A', date: asOf, loanRowId: 'same', categoryId: cat.id, amount: 200,
      description: '', payment: 'Bank', notes: '' });
    p.entries.push({ ...p.entries[0], id: 'B', date: '2027-01-01', amount: 700 });
    const rows = upcomingDues(p, asOf, 30);
    expect(rows.filter((r) => r.kind === 'emi')).toHaveLength(2);
    expect(rows.find((r) => r.id === 'emi:original:same')).toMatchObject({ paid: 200, remaining: 700, status: 'Part recorded' });
    expect(rows.find((r) => r.id === 'emi:lender:lender-row')).toMatchObject({ amount: 102.56, paid: 0 });
  });

  it('clamps the bill day to February month-end and does not post an expense', () => {
    const p = sample();
    const before = structuredClone(p.entries);
    p.provisions = [];
    addBillReminder(p, { categoryId: 'demo-bill', firstDueDate: '2027-01-31', billAmount: 750, everyMonths: 1 });
    expect(p.entries).toEqual(before);
    expect(validatePlan(p).provisions).toHaveLength(1);
    expect(upcomingDues(p, '2027-02-27', 7).find((r) => r.dueDate === '2027-02-28'))
      .toMatchObject({ remaining: 750, kind: 'bill' });
    expect(() => addBillReminder(p, { categoryId: 'demo-bill', firstDueDate: '2027-01-31', billAmount: 750, everyMonths: 1 }))
      .toThrow(/already has a bill schedule/);
  });

  it('preserves pre-start category budgets and monthly overrides through validation', () => {
    const p = sample();
    const category = p.categories.find((c) => c.id === 'demo-bill')!;
    category.amount = 1200;
    expect(fullAmount(p, category, '2026-11')).toBe(0); // legacy provision behavior
    p.provisions = [];
    p.overrides[key('2027-03', category.id)] = 800;
    addBillReminder(p, { categoryId: category.id, firstDueDate: '2027-02-08', billAmount: 1100, everyMonths: 2 });
    const validated = validatePlan(JSON.parse(JSON.stringify(p)));
    const savedCategory = validated.categories.find((c) => c.id === category.id)!;
    expect(['2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05']
      .map((month) => fullAmount(validated, savedCategory, month)))
      .toEqual([1200, 1200, 1100, 800, 1100, 0]);
    expect(validated.entries).toEqual([]);
  });

  it('links an existing payment without changing its amount, date, or expense totals', () => {
    const p = sample();
    const entry = { id: 'one', categoryId: 'demo-bill', date: asOf, amount: 750, payment: 'Bank', description: 'actual receipt', notes: '' };
    p.entries.push({ ...entry });
    const before = actual(p, '2026-12-01', asOf);
    const candidate = billCandidates(p, target, asOf)[0];
    expect(candidate).toMatchObject({ source: 'entry', id: 'one' });
    linkBillReceipt(p, target, candidate, asOf);
    expect(p.entries).toEqual([{ ...entry, provisionId: 'electricity', billDueMonth: '2027-01' }]);
    expect(validatePlan(p).entries).toHaveLength(1);
    expect(actual(p, '2026-12-01', asOf)).toEqual(before);
    expect(upcomingDues(p, asOf, 30).find((r) => r.kind === 'bill'))
      .toMatchObject({ remaining: 0, status: 'Payment recorded' });
    expect(() => linkBillReceipt(p, target, candidate, asOf)).toThrow(/already linked/);
  });

  it('supports ledger links but skips reconciled, reversed and future transactions', () => {
    const p = sample();
    p.ledgerTransactions = [
      expense('eligible', '2026-12-21', 300), expense('reconciled', '2026-12-22', 200),
      expense('reversed', '2026-12-23', 200), expense('future', '2026-12-30', 200),
      { ...expense('reversal', '2026-12-25', 200), kind: 'reversal', reversalOfId: 'reversed' },
    ];
    p.reconciliations = [{
      id: 'protected', label: 'Demo comparison', fromDate: '2026-12-22', throughDate: '2026-12-22',
      openingBalance: 0, statementBalance: 0, methods: [], note: '',
    }];
    expect(billCandidates(p, target, asOf).map((r) => r.id)).toEqual(['eligible']);
    linkBillReceipt(p, target, { source: 'ledger', id: 'eligible' }, asOf);
    expect(upcomingDues(p, asOf, 30).find((r) => r.kind === 'bill'))
      .toMatchObject({ paid: 300, remaining: 450, status: 'Part recorded' });
    p.ledgerTransactions.push({ ...expense('refund', '2026-12-24', 100), kind: 'refund', originalTransactionId: 'eligible' });
    expect(upcomingDues(p, asOf, 30).find((r) => r.kind === 'bill')).toMatchObject({ paid: 200, remaining: 550 });
  });

  it('requires an actual date and account and prevents duplicate or excess new expenses', () => {
    const p = sample();
    const draft = { date: asOf, amount: 200, accountId: '__unallocated', payment: 'Bank' };
    expect(() => recordBillPayment(p, target, { ...draft, accountId: '' }, asOf)).toThrow(/account/);
    expect(() => recordBillPayment(p, target, { ...draft, date: '2026-12-29' }, asOf)).toThrow(/actually paid/);
    recordBillPayment(p, target, draft, asOf);
    expect(validatePlan(p).entries).toHaveLength(1);
    expect(() => recordBillPayment(p, target, draft, asOf)).toThrow(/already recorded/);
    expect(() => recordBillPayment(p, target, { ...draft, amount: 551 }, asOf)).toThrow(/exceeds/);
    expect(p.entries).toHaveLength(1);
  });

  it('rejects an out-of-cycle link and prevents overbooking a forward-dated existing entry', () => {
    const p = sample();
    p.provisions![0].everyMonths = 2;
    expect(() => billCandidates(p, { ...target, dueMonth: '2027-02' }, asOf)).toThrow(/active schedule/);
    const draft = { date: asOf, amount: 200, accountId: '__unallocated', payment: 'Bank' };
    recordBillPayment(p, target, { ...draft, date: '2027-01-02', amount: 600 }, '2027-01-02');
    expect(upcomingDues(p, asOf, 30).find((r) => r.kind === 'bill')).toMatchObject({ paid: 0 });
    expect(() => recordBillPayment(p, target, draft, asOf)).toThrow(/exceeds/);
  });
});
