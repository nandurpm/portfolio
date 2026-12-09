import { actualCategory, fullAmount, key, reportDate, round } from './calculate';
import type { Plan } from './types';

export interface HomeBudgetRow {
  categoryId: string;
  name: string;
  spent: number;
  budget: number | null;
  remaining: number | null;
}

/** Present current expense buckets using the same full-month budgets and dated
 * actuals as the Budget snapshot. Preserve revenue, transfers and assets for
 * their own screens; this summary is neither balance nor forecast. */
export function homeBudgetRows(
  plan: Plan,
  month: string,
  through = reportDate(plan),
): HomeBudgetRow[] {
  return plan.categories
    .filter((category) => category.active && (category.group === 'Living' || category.group === 'Debt'))
    .map((category) => {
      const spent = actualCategory(plan, category, month, through);
      const amount = fullAmount(plan, category, month);
      // A deliberately set zero is a budget. A zero default with no monthly
      // override has nothing to compare against.
      const budget = amount !== 0 ||
        Object.prototype.hasOwnProperty.call(plan.overrides, key(month, category.id))
        ? amount : null;
      return {
        categoryId: category.id,
        name: category.name,
        spent,
        budget,
        remaining: budget === null ? null : round(budget - spent),
      };
    })
    .filter((row) => row.spent !== 0 || row.budget !== null)
    .sort((a, b) => b.spent - a.spent || (b.budget ?? 0) - (a.budget ?? 0) ||
      a.name.localeCompare(b.name) || a.categoryId.localeCompare(b.categoryId))
    .slice(0, 4);
}
