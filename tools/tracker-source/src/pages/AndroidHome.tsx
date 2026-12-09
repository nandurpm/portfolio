import { UpcomingDues } from "../components/UpcomingDues";
import { HomeBudgetSummary } from "../components/HomeBudgetSummary";
import { lazy, Suspense, useState } from "react";
import { Plus, ArrowDownLeft, ArrowUpRight, Wallet, CalendarDays } from "lucide-react";
import { store, usePlan } from "../store";
import {
  actual,
  cumulative,
  money,
  reportDate,
} from "../domain/calculate";
import { monthEnd, monthLabel, monthsBetween, displayDate, today } from "../domain/dates";
import { MobileRecentActivity } from "../components/MobileRecentActivity";
import { Stat } from "../components/UI";
import { ledgerPostingFlow } from "../domain/ledger";
const Analysis = lazy(() => import("./AndroidDashboard222"));

export default function AndroidHome({
  navigate,
  addEntry,
  openAdd,
  openBudgetEntries,
}: {
  navigate: (page: string, section?: string) => void;
  addEntry: (kind: "Income" | "Expense") => void;
  openAdd: () => void;
  openBudgetEntries: (filter: { categoryId: string; month: string }) => void;
}) {
  const p = usePlan(),
    date = reportDate(p),
    month = p.settings.selectedMonth;
  const from = month + "-01";
  const through = date < monthEnd(month) ? date : monthEnd(month);
  const totals = actual(p, from, through);
  const cash = cumulative(p, date).actualCash;
  const recordedCategories = new Set(p.categories.filter(c => c.group !== "Asset").map(c => c.id));
  const hasRecords = p.entries.some(entry => entry.date >= from && entry.date <= through && recordedCategories.has(entry.categoryId)) ||
    (p.ledgerTransactions ?? []).some(entry => {
      if (entry.date < from || entry.date > through) return false;
      const flow = ledgerPostingFlow(p, entry);
      return flow.income !== 0 || flow.expenses !== 0;
    });
  const [analysis, setAnalysis] = useState(false);
  return (
    <div className="android-home">
      <h1 className="sr-only">Home</h1>
      <div className="mobile-home-intro">
        <label className="tracker-home-month">
          <span className="mobile-eyebrow">REVIEW MONTH</span>
          <select aria-label="Review month" value={month} onChange={({ currentTarget }) => {
            const selected = currentTarget.value;
            store.change("Review month", draft => { draft.settings.selectedMonth = selected; });
          }}>
            {monthsBetween(p.settings.planStart, p.settings.planEnd).map(value =>
              <option key={value} value={value}>{monthLabel(value, true)}</option>
            )}
          </select>
        </label>
        <button type="button" className="button secondary tracker-home-report" onClick={() => navigate("reports", "Monthly PDF")}>View report</button>
      </div>
      <section
        className="mobile-balance dashboard-balance"
        aria-labelledby="mobile-balance-title"
      >
        <div className="mobile-balance-heading"><span id="mobile-balance-title">Total cash balance</span><span className="mobile-balance-symbol" aria-hidden="true"><Wallet size={20} /></span></div>
        <strong>{money(cash)}</strong>
        <p>Opening savings + recorded movements</p>
        <small className="mobile-balance-date">
          <CalendarDays size={15} aria-hidden="true" /><span>{date > today() ? "Forecast through" : "Through"} {displayDate(date, p.settings.dateFormat)} · Includes
          unallocated cash</span>
        </small>
        <button type="button" className="mobile-balance-link" onClick={() => navigate("accounts")}>View accounts <ArrowUpRight size={16} aria-hidden="true" /></button>
      </section>
      <div className="mobile-section-title"><h2>Monthly snapshot</h2><span>{monthLabel(month)}</span></div>
      <div
        className="mobile-summary"
        aria-label={`${monthLabel(month)} summary`}
      >
        <Stat
          label="Income"
          value={totals.income}
          caption="Recorded"
          tone="green"
          icon={<ArrowDownLeft />}
        />
        <Stat
          label="Spent"
          value={totals.expenses}
          caption="Recorded"
          tone="orange"
          icon={<ArrowUpRight />}
        />
        <Stat
          label="Net saved"
          value={totals.savings}
          caption="Income less expenses"
          tone={totals.savings < 0 ? "orange" : "violet"}
          icon={<Wallet />}
        />
      </div>
      {!hasRecords && <p className="tracker-home-empty muted">No income or expenses recorded for {monthLabel(month)} through the report date.</p>}
      <div className="tracker-home-quick" aria-label="Quick actions">
        <button type="button" className="button expense-action tracker-home-add-expense" onClick={() => addEntry("Expense")}>
          <Plus aria-hidden="true" />
          Add expense
        </button>
        <button type="button" className="button secondary android-add" onClick={openAdd}>More actions</button>
      </div>
      <HomeBudgetSummary plan={p} month={month} through={date} onOpenEntries={openBudgetEntries} onOpenBudget={() => navigate("budget")} />
      <UpcomingDues navigate={navigate} />
      <MobileRecentActivity
        native
        through={date}
        navigate={navigate}
        allActivity
      />
      <details
        className="mobile-analysis"
        onToggle={(event) => setAnalysis(event.currentTarget.open)}
      >
        <summary>Full dashboard analysis</summary>
        <p className="muted">
          Reporting dates, budgets, alerts, charts, progress and financial
          position.
        </p>
        {analysis && (
          <Suspense fallback={<p role="status">Loading analysis…</p>}>
            <Analysis embedded navigate={navigate} addEntry={addEntry} />
          </Suspense>
        )}
      </details>
    </div>
  );
}
