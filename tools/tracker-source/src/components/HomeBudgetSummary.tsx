import { useId, useMemo } from 'react';
import { ChevronRight } from 'lucide-react';
import { money } from '../domain/calculate';
import { monthLabel } from '../domain/dates';
import { homeBudgetRows } from '../domain/home-budget-summary';
import type { Plan } from '../domain/types';
import './home-budget-summary.css';

export interface HomeBudgetEntryFilter {
  categoryId: string;
  month: string;
}

export function HomeBudgetSummary({
  plan,
  month,
  through,
  onOpenEntries,
  onOpenBudget,
}: {
  plan: Plan;
  month: string;
  through?: string;
  onOpenEntries: (filter: HomeBudgetEntryFilter) => void;
  onOpenBudget: () => void;
}) {
  const titleId = useId();
  const rows = useMemo(() => homeBudgetRows(plan, month, through), [plan, month, through]);
  const period = monthLabel(month, true);
  return (
    <section className="home-budget-summary" aria-labelledby={titleId}>
      <header className="home-budget-summary-header">
        <div>
          <h2 id={titleId}>Category budgets</h2>
          <p>{period} · Top spending categories</p>
        </div>
        <button type="button" className="text-button home-budget-summary-open" onClick={onOpenBudget}>
          View budget <ChevronRight size={16} aria-hidden="true" />
        </button>
      </header>
      {rows.length === 0 ? (
        <p className="home-budget-summary-empty">No spending or category budgets for this month. Open your budget to plan a category.</p>
      ) : (
        <table className="home-budget-summary-table" aria-label={`Category budgets for ${period}`}>
          <thead>
            <tr><th scope="col">Category</th><th scope="col">Spent</th><th scope="col">Budget</th><th scope="col">Left</th></tr>
          </thead>
          <tbody>
            {rows.map(({ categoryId, name, spent, budget, remaining }) => (
              <tr key={categoryId}>
                <th scope="row">
                  <button
                    type="button"
                    className="home-budget-summary-category"
                    aria-label={`View ${name} entries for ${period}`}
                    onClick={() => onOpenEntries({ categoryId, month })}
                  >{name}<ChevronRight size={13} aria-hidden="true" /></button>
                </th>
                <td>{money(spent)}</td>
                <td>{budget === null ? 'Not set' : money(budget)}</td>
                <td className={remaining !== null && remaining < 0 ? 'home-budget-summary-over' : undefined}>
                  {remaining === null ? '—' : money(remaining)}
                  {remaining !== null && remaining < 0 && <small>Over budget</small>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export default HomeBudgetSummary;
