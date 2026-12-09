import { roundMoney } from './round-money';
import { billReceipts, ledgerCashEffect, ledgerPeriod, reportCategories } from './ledger';
import { isSalaryCategory, salaryForReceiptMonth, pfCashEffect } from './employment';
import type { Plan, Category, Totals, ForecastRow, ProgressRow, LoanRow } from './types';
import { formatMoney, compactMoney } from './format-money';
import { today, monthDay, monthEnd, monthsBetween, addMonths, inRange } from './dates';
export const round = roundMoney;
export const moneyCompact = compactMoney;
export const money = formatMoney;
export const key = (month: string, id: string) => `${month}|${id}`;
export const reportDate = (p: Plan) => (p.settings.liveDate ? today() : p.settings.reportDate);
export const emptyTotals = (): Totals => ({
  income: 0,
  living: 0,
  debt: 0,
  expenses: 0,
  savings: 0,
});
export function finish(t: Totals): Totals {
  // For legacy fractional-paise records, preserve the rounded aggregate
  // and assign its paise-rounding residual to one expense group. This keeps
  // Expenses = Living + Debt without altering the original stored amounts.
  const income = round(t.income);
  const expenses = round(t.living + t.debt);
  let living = round(t.living), debt = round(t.debt);
  const residualPaise = Math.round((expenses - living - debt) * 100);
  if (residualPaise !== 0) {
    const livingRemainder = t.living - living;
    const debtRemainder = t.debt - debt;
    if (residualPaise > 0 ? livingRemainder >= debtRemainder : livingRemainder <= debtRemainder)
      living = round(living + residualPaise / 100);
    else
      debt = round(debt + residualPaise / 100);
  }
  return { income, living, debt, expenses, savings: round(income - expenses) };
}
export function salary(p: Plan, m: string) {
  return salaryForReceiptMonth(p, m);
}
export function contractBalance(p: Plan, m: string) {
  const row = [...p.loan.rows]
    .filter((r) => r.month <= m)
    .sort((a, b) => a.month.localeCompare(b.month))
    .at(-1);
  return row?.balance ?? p.loan.principal;
}
/** The lender's quote and fees only apply to their quoted month. Other months
 * show indicative outstanding principal until a new settlement quote is obtained. */
export function closureAmount(p: Plan, m = p.settings.closureMonth) {
  const principal = contractBalance(p, m);
  if (m !== p.settings.closureMonth) return principal;
  return p.settings.lenderQuote > 0
    ? p.settings.lenderQuote
    : round(principal + p.settings.accruedInterest + p.settings.fees);
}
/** A hypothetical closure can cancel an unpaid installment, not its recorded cash outflow. */
function recordedInstallmentInMonth(p: Plan, c: Category, row: Pick<LoanRow, 'id' | 'paidDate' | 'paidAmount'>, m: string) {
  const receipts = p.entries.filter((e) => e.categoryId === c.id && e.loanRowId === row.id);
  return receipts.length
    ? receipts.reduce((sum, e) => sum + (e.date.slice(0, 7) === m ? e.amount : 0), 0)
    : row.paidDate.slice(0, 7) === m ? row.paidAmount : 0;
}
function recordedFuturePrimaryInstallmentsInMonth(p: Plan, c: Category, m: string) {
  return round(p.loan.rows.reduce((sum, row) =>
    row.month > m && !row.paidBeforeOpening
      ? sum + recordedInstallmentInMonth(p, c, row, m)
      : sum, 0));
}
export function defaultAmount(p: Plan, c: Category, m: string, mode = p.settings.mode) {
  if (!c.active) return 0;
  if (c.role === 'emi') {
    const rows = c.loanId
      ? (p.additionalLoans?.find((l) => l.id === c.loanId)?.rows ?? [])
      : p.loan.rows;
    return round(
      rows.reduce((total, row) => {
        if (!c.loanId && row.paidBeforeOpening) return total;
        if (!c.loanId && mode === 'Early closure' && row.month > p.settings.closureMonth)
          return m <= p.settings.closureMonth
            ? total + recordedInstallmentInMonth(p, c, row, m)
            : total;
        const paymentMonth = p.settings.emiPreviousMonth ? addMonths(row.month, -1) : row.month;
        const receipts = p.entries.filter((e) => e.categoryId === c.id && e.loanRowId === row.id);
        const early = receipts.length
          ? receipts.filter((e) => e.date.slice(0, 7) < paymentMonth)
          : row.paidDate && row.paidDate.slice(0, 7) < paymentMonth
            ? [{ date: row.paidDate, amount: row.paidAmount }]
            : [];
        const prepaid = early.reduce((sum, e) => sum + e.amount, 0);
        const paidHere = early
          .filter((e) => e.date.slice(0, 7) === m)
          .reduce((sum, e) => sum + e.amount, 0);
        // Keep actual early receipts in their cash month; budget only the unpaid remainder.
        return total + paidHere + (paymentMonth === m ? Math.max(0, row.emi - prepaid) : 0);
      }, 0),
    );
  }
  const provision = p.provisions?.find((r) => r.enabled && r.categoryId === c.id);
  // A new Home reminder replaces the category forecast only from its start month.
  // Preserve historical behavior for previously saved provisions.
  if (provision && (m >= provision.startMonth || !provision.preserveBudgetBeforeStart)) {
    if (m < provision.startMonth) return 0;
    const end = m > p.settings.planEnd ? m : p.settings.planEnd;
    const dueMonths = monthsBetween(provision.firstDueMonth, end).filter(
      (_, i) => i % provision.everyMonths === 0,
    );
    return round(
      dueMonths.reduce((sum, due) => {
        const early = billReceipts(p).filter(
          (e) =>
            e.provisionId === provision.id && e.billDueMonth === due && e.date.slice(0, 7) < due,
        );
        const prepaid = early.reduce((n, e) => n + e.amount, 0);
        const paidHere = early
          .filter((e) => e.date.slice(0, 7) === m)
          .reduce((n, e) => n + e.amount, 0);
        return sum + paidHere + (due === m ? Math.max(0, provision.billAmount - prepaid) : 0);
      }, 0),
    );
  }
  if (c.months.length && !c.months.includes(+m.slice(5, 7))) return 0;
  if (isSalaryCategory(c)) return salary(p, m);
  if (c.role === 'closure')
    return mode === 'Early closure' && m === p.settings.closureMonth ? closureAmount(p) : 0;
  return c.amount;
}
export function fullAmount(p: Plan, c: Category, m: string, mode = p.settings.mode) {
  if (c.group === 'Asset') return 0;
  if (!c.active) return 0;
  if (
    c.role === 'emi' &&
    !c.loanId &&
    mode === 'Early closure'
  ) {
    if (m > p.settings.closureMonth) return 0;
    if (p.settings.emiPreviousMonth && m === p.settings.closureMonth)
      return recordedFuturePrimaryInstallmentsInMonth(p, c, m);
  }
  if (c.role === 'closure' && (mode !== 'Early closure' || m !== p.settings.closureMonth)) return 0;
  return p.overrides[key(m, c.id)] ?? defaultAmount(p, c, m, mode);
}
export function timedAmount(full: number, c: Category, m: string, date: string) {
  if (date < `${m}-01`) return 0;
  if (date >= monthEnd(m)) return full;
  // Calendar deadlines only. Never prorate monthly budgets by elapsed days.
  return c.timing === 'Fixed day' && date >= monthDay(m, c.day) ? full : 0;
}
export function categoryPlan(
  p: Plan,
  c: Category,
  m: string,
  date?: string,
  mode = p.settings.mode,
) {
  const amount = fullAmount(p, c, m, mode);
  const provision = p.provisions?.find((r) => r.enabled && r.categoryId === c.id);
  if (
    date &&
    provision &&
    c.active &&
    m >= provision.startMonth &&
    !(key(m, c.id) in p.overrides)
  ) {
    const earlyHere = billReceipts(p).filter(
      (e) =>
        e.categoryId === c.id &&
        e.provisionId === provision.id &&
        e.billDueMonth &&
        e.billDueMonth > m &&
        e.date.slice(0, 7) === m,
    );
    const earlyTotal = earlyHere.reduce((sum, e) => sum + e.amount, 0);
    return round(
      timedAmount(
        Math.max(0, amount - earlyTotal),
        { ...c, timing: 'Fixed day', day: provision.dueDay },
        m,
        date,
      ) + earlyHere.filter((e) => e.date <= date).reduce((sum, e) => sum + e.amount, 0),
    );
  }
  return date
    ? timedAmount(
        amount,
        provision
          ? { ...c, timing: 'Fixed day', day: provision.dueDay }
          : c.role === 'emi' && p.settings.emiPreviousMonth
            ? { ...c, timing: 'Fixed day', day: (c.loanId ? p.additionalLoans?.find((l) => l.id === c.loanId)?.plannedPayDay : undefined) ?? p.settings.salaryDay }
            : c,
        m,
        date,
      )
    : amount;
}
export function planned(p: Plan, m: string, date?: string, mode = p.settings.mode): Totals {
  const t = emptyTotals();
  for (const c of p.categories) {
    if (c.group === 'Asset') continue;
    const a = categoryPlan(p, c, m, date, mode);
    t[c.group === 'Income' ? 'income' : c.group === 'Living' ? 'living' : 'debt'] += a;
  }
  return finish(t);
}
export function actual(p: Plan, start: string, end: string, catId?: string): Totals {
  const entries = p.entries.filter(e => inRange(e.date, p.settings.planStart, p.settings.planEnd));
  return actualFromEntries(p, start, end, entries, new Map(p.categories.map(c => [c.id, c])), catId);
}
/** Reuse a range-validated index inside one report invocation. Entries retain
 * source order so legacy fractional-paise aggregate rounding stays identical. */
function actualFromEntries(p: Plan, start: string, end: string, entries: Plan['entries'], cats: Map<string, Category>, catId?: string): Totals {
  const t = emptyTotals();
  for (const e of entries) {
    if (
      e.date < start ||
      e.date > end ||
      (catId && e.categoryId !== catId)
    )
      continue;
    const c = cats.get(e.categoryId);
    if (c && c.group !== 'Asset')
      t[c.group === 'Income' ? 'income' : c.group === 'Living' ? 'living' : 'debt'] += e.amount;
  }
  const ledger = ledgerPeriod(p, start > p.settings.planStart + '-01' ? start : p.settings.planStart + '-01', end < monthEnd(p.settings.planEnd) ? end : monthEnd(p.settings.planEnd), catId);
  t.income += ledger.income;
  const debtCategoryIds = reportCategories(p).filter(c=>c.group === 'Debt' && (!catId || c.id === catId)).map(c=>c.id);
  const ledgerDebt = debtCategoryIds.reduce((sum,id)=>sum+ledgerPeriod(p, start > p.settings.planStart + '-01' ? start : p.settings.planStart + '-01', end < monthEnd(p.settings.planEnd) ? end : monthEnd(p.settings.planEnd), id).expenses,0);
  t.debt += ledgerDebt;
  t.living += ledger.expenses - ledgerDebt;
  return finish(t);
}
/**
 * Recorded net savings only: income received minus expenses actually entered.
 * Annual savings use the calendar year of the report date (not the selected
 * review month); lifetime starts with the plan, excluding opening cash and
 * archived payments before the plan. No prorated budgets are involved.
 */
export function savingsOverview(p: Plan, selectedMonth: string, date = reportDate(p)) {
  const planStart = `${p.settings.planStart}-01`;
  const calendarYear = date.slice(0, 4);
  const yearStart = `${calendarYear}-01-01`;
  return {
    month: actual(p, `${selectedMonth}-01`, date < monthEnd(selectedMonth) ? date : monthEnd(selectedMonth)).savings,
    year: actual(p, yearStart > planStart ? yearStart : planStart, date).savings,
    lifetime: actual(p, planStart, date).savings,
    calendarYear,
  };
}
export function actualCategory(p: Plan, c: Category, m: string, date = reportDate(p)) {
  const t = actual(p, `${m}-01`, date < monthEnd(m) ? date : monthEnd(m), c.id);
  return c.group === 'Income' ? t.income : c.group === 'Living' ? t.living : t.debt;
}
// A same-month settlement replaces the unpaid advance installment, not cash already paid.
function releasedAdvance(p: Plan, m: string) {
  return p.settings.emiPreviousMonth
    ? round(
        p.categories
          .filter((c) => c.role === 'emi' && !c.loanId && c.active)
          .reduce((sum, c) => sum + fullAmount(p, c, m, 'Scheduled') -
            recordedFuturePrimaryInstallmentsInMonth(p, c, m), 0),
      )
    : 0;
}
export function forecast(p: Plan, mode = p.settings.mode): ForecastRow[] {
  let cash = p.settings.opening;
  return monthsBetween(p.settings.planStart, p.settings.planEnd).map((m) => {
    const t = planned(p, m, undefined, mode);
    // PF claims/cash-funded contributions are cash transfers, not income or expenses.
    // A recorded dated transfer affects both the forecast and actual cash ledger.
    cash = round(cash + t.savings + pfCashEffect(p, `${m}-01`, monthEnd(m)));
    const emi = round(
        p.categories
          .filter((c) => c.role === 'emi')
          .reduce((n, c) => n + fullAmount(p, c, m, mode), 0),
      ),
      closure = round(
        p.categories
          .filter((c) => c.role === 'closure')
          .reduce((n, c) => n + fullAmount(p, c, m, mode), 0),
      );
    const reserve = p.settings.emiPreviousMonth
      ? 0
      : round(
          p.categories
            .filter((c) => c.role === 'emi')
            .reduce((n, c) => n + fullAmount(p, c, addMonths(m, 1), mode), 0),
        );
    const balance = contractBalance(p, m);
    return {
      month: m,
      ...t,
      emi,
      closure,
      cash,
      reserve,
      spendable: round(cash - reserve),
      balance,
      headroom: round(
        cash +
          (mode === 'Early closure' && m >= p.settings.closureMonth ? 0 : releasedAdvance(p, m)) -
          (mode === 'Early closure' && m >= p.settings.closureMonth ? 0 : closureAmount(p, m)),
      ),
    };
  });
}
export function cumulative(p: Plan, date = reportDate(p)) {
  const t = emptyTotals();
  for (const m of monthsBetween(p.settings.planStart, p.settings.planEnd)) {
    if (m > date.slice(0, 7)) break;
    // Monthly reporting uses the complete budget; only actual entries are date-limited.
    const v = planned(p, m);
    t.income += v.income;
    t.living += v.living;
    t.debt += v.debt;
  }
  const plan = finish(t),
    a = actual(p, `${p.settings.planStart}-01`, date);
  return {
    plan,
    actual: a,
    expectedCash: round(p.settings.opening + plan.savings + pfCashEffect(p, `${p.settings.planStart}-01`, date)),
    actualCash: recordedCash(p, date, a),
  };
}
/** Cash does not depend on a budget forecast. Keep the same aggregate rounding
 * and posting formula used by cumulative(), including legacy fractional paise. */
function recordedCash(p: Plan, date: string, totals = actual(p, `${p.settings.planStart}-01`, date)) {
  const ledger = ledgerPeriod(p, p.settings.planStart + '-01', date);
  return round(p.settings.opening + totals.savings + pfCashEffect(p, p.settings.planStart + '-01', date) + ledgerCashEffect(p, p.settings.planStart + '-01', date) - ledger.income + ledger.expenses);
}
export function progress(p: Plan, date = reportDate(p)): ProgressRow[] {
  let pc = p.settings.opening,
    ac = p.settings.opening;
  const cats = new Map(p.categories.map((c) => [c.id, c]));
  const buckets = new Map<string, { t: Totals; count: number }>();
  const entries: Plan['entries'] = [];
  for (const e of p.entries) {
    if (e.date > date || !inRange(e.date, p.settings.planStart, p.settings.planEnd)) continue;
    entries.push(e);
    const c = cats.get(e.categoryId);
    if (!c || c.group === 'Asset') continue;
    const m = e.date.slice(0, 7),
      bucket = buckets.get(m) ?? { t: emptyTotals(), count: 0 };
    bucket.t[c.group === 'Income' ? 'income' : c.group === 'Living' ? 'living' : 'debt'] +=
      e.amount;
    bucket.count++;
    buckets.set(m, bucket);
  }
  return monthsBetween(p.settings.planStart, p.settings.planEnd).map((m) => {
    const future = m > date.slice(0, 7),
      // Keep the current month comparable with its full-month budget.
      t = planned(p, m),
      bucket = buckets.get(m),
      ledger = ledgerPeriod(p, m + '-01', date < monthEnd(m) ? date : monthEnd(m)),
      a = bucket || ledger.count ? actualFromEntries(p, m + '-01', date < monthEnd(m) ? date : monthEnd(m), entries, cats) : null;
    // Match the PF cash ledger used by recorded cash, without treating PF as savings.
    pc = round(pc + t.savings + (future ? 0 : pfCashEffect(p, m + '-01', date < monthEnd(m) ? date : monthEnd(m))));
    // Future rows expose no recorded cash; avoid repeating the same historical scan for each one.
    if (!future) {
      const cutoff = date < monthEnd(m) ? date : monthEnd(m);
      ac = recordedCash(p, cutoff, actualFromEntries(p, p.settings.planStart + '-01', cutoff, entries, cats));
    }
    return {
      month: m,
      plan: t,
      actual: a,
      expectedCash: future ? null : pc,
      // The opening balance is real even before the first transaction.
      recordedCash: future ? null : ac,
      count: (bucket?.count ?? 0) + ledger.count,
      status: future ? 'Future' : m === date.slice(0, 7) ? 'Current' : 'Past',
    };
  });
}
export function closureAnalysis(p: Plan) {
  const normal = forecast(p, 'Scheduled'),
    m = p.settings.closureMonth,
    r = normal.find((x) => x.month === m),
    quote = closureAmount(p);
  const available = r ? round(r.cash + releasedAdvance(p, m)) : null;
  const after = available === null ? null : round(available - quote);
  const earliest = normal.find(
    (x) =>
      x.balance > 0 &&
      x.month >= (p.loan.rows[0]?.month ?? '9999-12') &&
      round(x.cash + releasedAdvance(p, x.month) - closureAmount(p, x.month)) >= p.settings.cushion,
  );
  const cutoff = monthEnd(m);
  const receipts = new Map<string, number>();
  const rowsWithReceipts = new Set<string>();
  for (const entry of p.entries) {
    if (!entry.loanRowId) continue;
    rowsWithReceipts.add(entry.loanRowId);
    if (entry.date <= cutoff)
      receipts.set(entry.loanRowId, (receipts.get(entry.loanRowId) ?? 0) + entry.amount);
  }
  const remainingScheduledPayments = p.loan.rows
    .filter((row) => row.month > m)
    .reduce((total, row) => {
      const paidByClosure = rowsWithReceipts.has(row.id)
        ? round(receipts.get(row.id) ?? 0)
        : ((row.paidBeforeOpening && (!row.paidDate || row.paidDate <= cutoff)) ||
            Boolean(row.paidDate && row.paidDate <= cutoff))
          ? row.paidAmount
          : 0;
      return total + Math.max(0, round(row.emi - Math.min(row.emi, paidByClosure)));
    }, 0);
  const settlementSavings = round(remainingScheduledPayments - quote);
  return {
    principal: contractBalance(p, m),
    quote,
    available,
    after,
    assessment:
      after === null
        ? 'Outside plan range'
        : after < 0
          ? 'Insufficient cash'
          : after < p.settings.cushion
            ? 'Below cushion'
            : 'Meets cushion',
    earliest: earliest?.month ?? null,
    settlementSavings,
  };
}
export function regenerateLoan(p: Plan): LoanRow[] {
  const l = p.loan,
    rate = l.annualRate / 1200,
    rows: LoanRow[] = [];
  let balance = l.principal;
  for (let i = 0; i < l.tenure && balance > 0; i++) {
    const month = addMonths(l.firstDueDate.slice(0, 7), i),
      interest = round(i === 0 ? l.firstInterest : balance * rate);
    let emi = i === 0 ? l.firstEmi : l.regularEmi;
    const amountDue = round(balance + interest);
    if (i === l.tenure - 1 && amountDue - emi > 0.5)
      throw Error(
        `EMI is too low to repay this loan within ${l.tenure} months. ` +
        `The final installment would be ${formatMoney(amountDue)} instead of ${formatMoney(emi)}. ` +
        'Increase the EMI or extend the tenure.',
      );
    if (i === l.tenure - 1 || emi > amountDue) emi = amountDue;
    if (emi <= interest)
      throw Error('EMI must exceed interest. Increase the EMI or reduce the rate.');
    const principal = round(emi - interest);
    balance = round(Math.max(0, balance - principal));
    const old = p.loan.rows.find((r) => r.month === month);
    rows.push({
      id: old?.id ?? `loan-${month}`,
      month,
      dueDate: monthDay(month, l.dueDay),
      emi,
      principal,
      interest,
      balance,
      paidBeforeOpening: old?.paidBeforeOpening ?? false,
      paid: old?.paid ?? false,
      paidAmount: old?.paidAmount ?? 0,
      paidDate: old?.paidDate ?? '',
      edited: false,
    });
  }
  return rows;
}
