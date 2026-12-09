import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { HomeBudgetSummary } from '../src/components/HomeBudgetSummary';
import { freshPlan } from '../src/domain/defaults';
import { homeBudgetRows } from '../src/domain/home-budget-summary';
import type { Category } from '../src/domain/types';

function fixture() {
  const plan = freshPlan();
  Object.assign(plan.settings, {
    planStart: '2026-11', planEnd: '2027-02', selectedMonth: '2026-12',
    reportDate: '2026-12-15', liveDate: false, mode: 'Scheduled',
  });
  plan.loan.rows = [];
  plan.additionalLoans = [];
  plan.entries = [];
  plan.ledgerTransactions = [];
  plan.provisions = [];
  plan.overrides = {};
  plan.categories = [];
  return plan;
}
const category = (id: string, amount: number, details: Partial<Category> = {}): Category => ({
  id, name: id, group: 'Living', role: 'regular', amount, active: true,
  day: 1, timing: 'Daily', months: [], note: '', ...details,
});
const entry = (id: string, categoryId: string, date: string, amount: number) => ({
  id, categoryId, date, amount, description: '', notes: '', payment: 'Cash',
});

describe('Home budget summary', () => {
  it('uses monthly overrides, includes categorized ledger amounts and respects the report date', () => {
    const p = fixture();
    p.categories = [category('Food', 200), category('Power', 100, { timing: 'Fixed day', day: 28 })];
    p.entries = [
      entry('a', 'Food', '2026-12-03', 81.25),
      entry('b', 'Food', '2026-12-22', 55),
      entry('c', 'Food', '2026-11-03', 200),
    ];
    p.ledgerTransactions = [{
      id: 'd', date: '2026-12-12', kind: 'expense', amount: 50.25,
      expenseCategoryId: 'Food', description: '', note: '',
    }];
    p.overrides['2026-12|Food'] = 130;
    expect(homeBudgetRows(p, '2026-12')).toEqual([
      { categoryId: 'Food', name: 'Food', spent: 131.5, budget: 130, remaining: -1.5 },
      { categoryId: 'Power', name: 'Power', spent: 0, budget: 100, remaining: 100 },
    ]);
    expect(homeBudgetRows(p, '2026-12', '2026-12-31')[0]?.spent).toBe(186.5);
  });

  it('excludes transfer principal and applies linked refunds to the originating category', () => {
    const p = fixture();
    p.categories = [category('Food', 100)];
    p.ledgerTransactions = [
      { id: 'a', date: '2026-12-02', kind: 'shopping', amount: 60, expenseCategoryId: 'Food', description: '', note: '' },
      { id: 'b', date: '2026-12-03', kind: 'transfer', amount: 200, expenseCategoryId: 'Food', description: '', note: '' },
      { id: 'c', date: '2026-12-04', kind: 'refund', amount: 20, originalTransactionId: 'a', description: '', note: '' },
    ];
    expect(homeBudgetRows(p, '2026-12')[0]).toEqual({
      categoryId: 'Food', name: 'Food', spent: 40, budget: 100, remaining: 60,
    });
  });

  it('skips irrelevant categories and keeps a stable top four', () => {
    const p = fixture();
    p.categories = [
      category('A', 100),
      category('C', 100),
      category('B', 100),
      category('Debt', 100, { group: 'Debt' }),
      category('E', 100),
      category('Salary', 10000, { group: 'Income' }),
      category('Investment', 100000, { group: 'Asset' }),
      category('Inactive', 100000, { active: false }),
    ];
    p.entries.push(entry('1', 'Debt', '2026-12-01', 10));
    expect(homeBudgetRows(p, '2026-12').map((row) => row.name)).toEqual(['Debt', 'A', 'B', 'C']);
  });

  it('distinguishes an unset budget from an intentional zero monthly override', () => {
    const p = fixture();
    p.categories = [category('Unbudgeted', 0), category('Zero', 0)];
    p.entries.push(entry('a', 'Unbudgeted', '2026-12-12', 20), entry('b', 'Zero', '2026-12-12', 10));
    p.overrides['2026-12|Zero'] = 0;
    expect(homeBudgetRows(p, '2026-12')).toEqual([
      { categoryId: 'Unbudgeted', name: 'Unbudgeted', spent: 20, budget: null, remaining: null },
      { categoryId: 'Zero', name: 'Zero', spent: 10, budget: 0, remaining: -10 },
    ]);
  });

  it('renders an accessible category drill-down and a clear empty state', () => {
    const p = fixture();
    const render = () => renderToStaticMarkup(
      <HomeBudgetSummary plan={p} month="2026-12" onOpenEntries={() => {}} onOpenBudget={() => {}} />,
    );
    expect(render()).toContain('No spending or category budgets for this month');
    p.categories = [category('Food', 100), category('Other', 0)];
    p.entries = [entry('a', 'Food', '2026-12-12', 101), entry('b', 'Other', '2026-12-12', 1)];
    const html = render();
    expect(html).toContain('aria-label="View Food entries for December 2026"');
    expect(html).toContain('View budget');
    expect(html).toContain('<small>Over budget</small>');
    expect(html).toContain('Not set');
  });
});
