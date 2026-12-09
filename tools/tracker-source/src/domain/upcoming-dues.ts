import { isBillDueMonth } from './bill-schedule';
import { monthDay, monthsBetween, validDate, validMonth } from './dates';
import { billReceipts, ledgerPostingFlow, ledgerTransactionLocked, liquidKinds } from './ledger';
import { paymentRows } from './loan-summary';
import { isPaise } from './money-precision';
import { roundMoney as round } from './round-money';
import type { Entry, Plan, Provision } from './types';
import { validateEntry } from './validation';

export type DueRange = 7 | 30;
export type DueStatus = 'Upcoming' | 'Due today' | 'Date passed · verify' | 'Part recorded' | 'Payment recorded';
export type BillTarget = { provisionId: string; dueMonth: string };
interface DueBase {
  id: string;
  label: string;
  dueDate: string;
  amount: number;
  paid: number;
  remaining: number;
  status: DueStatus;
}
export type BillDue = DueBase & BillTarget & { kind: 'bill' };
export type EmiDue = DueBase & { kind: 'emi' };
export type UpcomingDue = BillDue | EmiDue;
export type BillReceiptRef = { source: 'entry' | 'ledger'; id: string };
export type BillReceipt = BillReceiptRef & { date: string; label: string; amount: number };

const shiftDay = (date: string, offset: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};

function status(amount: number, paid: number, date: string, asOf: string): DueStatus {
  if (paid >= amount) return 'Payment recorded';
  if (paid > 0) return 'Part recorded';
  if (date < asOf) return 'Date passed · verify';
  return date === asOf ? 'Due today' : 'Upcoming';
}

function paidByBill(plan: Plan, cutoff?: string) {
  const paid = new Map<string, number>();
  for (const tx of billReceipts(plan)) {
    if (!tx.provisionId || !tx.billDueMonth || (cutoff && tx.date > cutoff)) continue;
    const key = `${tx.provisionId}|${tx.billDueMonth}|${tx.categoryId}`;
    paid.set(key, (paid.get(key) ?? 0) + tx.amount);
  }
  return paid;
}

function paidFor(paid: Map<string, number>, provision: Provision, month: string) {
  return round(Math.max(0, paid.get(`${provision.id}|${month}|${provision.categoryId}`) ?? 0));
}

/** Read-only reminders, using contractual dates and only recorded payments as of the chosen date. */
export function upcomingDues(plan: Plan, asOf: string, days: DueRange): UpcomingDue[] {
  if (!validDate(asOf) || (days !== 7 && days !== 30)) return [];
  const start = shiftDay(asOf, -30);
  const end = shiftDay(asOf, days - 1);
  const inWindow = (date: string) => validDate(date) && date >= start && date <= end;
  const months = monthsBetween(start.slice(0, 7), end.slice(0, 7));
  const paid = paidByBill(plan, asOf);
  const dues: UpcomingDue[] = [];
  for (const provision of plan.provisions ?? []) {
    const category = plan.categories.find((c) => c.id === provision.categoryId);
    if (!provision.enabled || !category?.active || provision.billAmount <= 0) continue;
    for (const dueMonth of months) {
      if (!isBillDueMonth(provision, dueMonth)) continue;
      const dueDate = monthDay(dueMonth, provision.dueDay);
      if (!inWindow(dueDate)) continue;
      const amount = round(provision.billAmount);
      const recorded = paidFor(paid, provision, dueMonth);
      if (dueDate < asOf && recorded >= amount) continue;
      dues.push({
        id: `bill:${provision.id}:${dueMonth}`,
        label: category.name,
        kind: 'bill', provisionId: provision.id, dueMonth, dueDate,
        amount, paid: recorded, remaining: round(Math.max(0, amount - recorded)),
        status: status(amount, recorded, dueDate, asOf),
      });
    }
  }

  const originalName = plan.categories.find((c) => c.role === 'emi' && !c.loanId)?.name ?? 'Original loan';
  const seen = new Set<string>();
  const loans = [
    { id: 'original', name: originalName, rows: plan.loan.rows },
    ...(plan.additionalLoans ?? []),
  ];
  for (const loan of loans) {
    // Limit receipt work to rows we can actually display; never regenerate or invent the next EMI.
    for (const row of paymentRows(plan, loan.rows.filter((r) => inWindow(r.dueDate)), asOf)) {
      const id = `emi:${loan.id}:${row.id}`;
      if (seen.has(id) || row.emi <= 0 || (row.dueDate < asOf && row.paidAmount >= row.emi)) continue;
      seen.add(id);
      dues.push({
        id, label: loan.name, kind: 'emi', dueDate: row.dueDate, amount: row.emi,
        paid: row.paidAmount, remaining: round(Math.max(0, row.emi - row.paidAmount)),
        status: status(row.emi, row.paidAmount, row.dueDate, asOf),
      });
    }
  }
  return dues.sort((a, b) => Number(a.remaining === 0) - Number(b.remaining === 0) ||
    a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id));
}

function billProvision(plan: Plan, target: BillTarget) {
  const provision = plan.provisions?.find((p) => p.id === target.provisionId && p.enabled);
  if (!provision || !isBillDueMonth(provision, target.dueMonth) || !plan.categories.some((c) =>
    c.id === provision.categoryId && c.active && c.group === 'Living' && c.role === 'regular'
  )) throw Error('This bill is no longer on the active schedule.');
  return provision;
}

export function billCandidates(plan: Plan, target: BillTarget, asOf: string): BillReceipt[] {
  const p = billProvision(plan, target);
  const eligible = (row: { provisionId?: string; billDueMonth?: string; date: string; amount: number }) =>
    !row.provisionId && !row.billDueMonth && validDate(row.date) && row.date <= asOf && row.amount > 0;
  // Use exactly one real posting. Credits, transfers, reversed and reconciled ledger rows are not candidates.
  const entries = plan.entries.filter((r) => r.categoryId === p.categoryId && !r.loanRowId && eligible(r))
    .map((r): BillReceipt => ({ source: 'entry', id: r.id, label: r.description, amount: r.amount, date: r.date }));
  const transactions = (plan.ledgerTransactions ?? [])
    .filter((r) => ['expense', 'shopping', 'credit-card-purchase'].includes(r.kind) && eligible(r) &&
      !ledgerTransactionLocked(plan, r) && ledgerPostingFlow(plan, r).expenseCategoryId === p.categoryId)
    .map((r): BillReceipt => ({ source: 'ledger', id: r.id, label: r.description, amount: r.amount, date: r.date }));
  return [...entries, ...transactions].sort((a, b) => b.date.localeCompare(a.date));
}

function assertBillAmount(plan: Plan, p: Provision, dueMonth: string, amount: number) {
  if (!Number.isFinite(amount) || amount <= 0 || !isPaise(amount))
    throw Error('Enter a payment amount above zero, with no more than two decimal places.');
  // Also account for forward-dated records so recording a receipt never silently overbooks the bill.
  const remaining = round(p.billAmount - paidFor(paidByBill(plan), p, dueMonth));
  if (amount > remaining) throw Error('This payment exceeds what is still unrecorded for the bill.');
}

/** Tag an existing receipt, without creating a transaction or changing its cash fields. */
export function linkBillReceipt(plan: Plan, target: BillTarget, reference: BillReceiptRef, asOf: string) {
  const p = billProvision(plan, target);
  const receipt = billCandidates(plan, target, asOf).find((r) => r.source === reference.source && r.id === reference.id);
  if (!receipt) throw Error('That transaction is unavailable or already linked.');
  assertBillAmount(plan, p, target.dueMonth, receipt.amount);
  const row = reference.source === 'entry'
    ? plan.entries.find((r) => r.id === receipt.id)
    : plan.ledgerTransactions?.find((r) => r.id === receipt.id);
  if (!row) throw Error('That transaction is no longer available.');
  row.provisionId = p.id;
  row.billDueMonth = target.dueMonth;
}

export function recordBillPayment(plan: Plan, target: BillTarget, input: {
  date: string; amount: number; accountId: string; payment: string;
}, asOf: string) {
  const p = billProvision(plan, target);
  assertBillAmount(plan, p, target.dueMonth, input.amount);
  if (!validDate(input.date) || input.date > asOf) throw Error('Choose the date on which the bill was actually paid.');
  const account = plan.accounts?.find((a) => a.id === input.accountId && a.active && liquidKinds.includes(a.kind));
  if (!account && input.accountId !== '__unallocated')
    throw Error('Choose an active cash, bank or wallet account, or explicitly select Unallocated cash.');
  const matches = billReceipts(plan).some((r) => r.categoryId === p.categoryId && r.date === input.date &&
    round(r.amount) === input.amount);
  if (matches) throw Error('A matching payment is already recorded. Link that transaction or review it first.');
  const payment: Entry = {
    id: crypto.randomUUID(), date: input.date, amount: input.amount, accountId: account?.id,
    categoryId: p.categoryId, description: plan.categories.find((c) => c.id === p.categoryId)!.name,
    payment: input.payment, notes: '', provisionId: p.id, billDueMonth: target.dueMonth, edited: true,
  };
  validateEntry(payment, plan);
  plan.entries.push(payment);
}

/** Existing provision schema doubles as the recurring-bill schedule. No expense is created. */
export function addBillReminder(plan: Plan, input: {
  categoryId: string; firstDueDate: string; everyMonths: number; billAmount: number;
}) {
  if (!plan.categories.some((c) => c.id === input.categoryId && c.active && c.group === 'Living' && c.role === 'regular'))
    throw Error('Choose an active living expense category.');
  if (plan.provisions?.some((p) => p.categoryId === input.categoryId && p.enabled))
    throw Error('This category already has a bill schedule. Edit it under Balances & provisions.');
  const month = input.firstDueDate.slice(0, 7);
  if (!validDate(input.firstDueDate) || !validMonth(month)) throw Error('Choose a valid first due date.');
  if (!Number.isInteger(input.everyMonths) || input.everyMonths < 1 || input.everyMonths > 60)
    throw Error('Set an interval between 1 and 60 months.');
  if (!Number.isFinite(input.billAmount) || input.billAmount <= 0 || input.billAmount > 1e12 || !isPaise(input.billAmount))
    throw Error('Enter a positive bill amount with no more than two decimal places.');
  (plan.provisions ??= []).push({
    id: crypto.randomUUID(), categoryId: input.categoryId, startMonth: month, firstDueMonth: month,
    everyMonths: input.everyMonths, billAmount: input.billAmount, dueDay: Number(input.firstDueDate.slice(8)),
    monthlyAmount: 0, openingReserve: 0, allocationDay: plan.settings.salaryDay, enabled: true,
    preserveBudgetBeforeStart: true,
  });
}
