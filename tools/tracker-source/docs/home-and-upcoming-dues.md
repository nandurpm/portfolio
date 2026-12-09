# Tracker Home: month, category budgets and upcoming dues

- Android Home has a report-month picker, recorded Income / Spent / Net saved,
  a separate calculated cash figure, and an Add expense shortcut that opens an
  unsaved form. The full dashboard and quick-action menu remain available.
- The existing Monthly PDF report uses the selected review month on both
  platform layouts. Changes to the report-month picker do not change
  transactions, the report-through date, or the Excel/CSV export range.
- Category budgets use the existing monthly calculation for spent and
  budgeted amounts. Select a category to see matching Daily Entries and
  matching account transactions through the applicable report date. The full
  Budget & Plan grid still manages adjustments and overrides.
- Upcoming dues uses the real local date, not the selected analysis month or
  a simulated report date. The 7- and 30-day windows include today and surface
  unverified recent items. The panel reuses existing provisions and contractual
  EMI dates. Past dates are flagged for review, not labeled as bank-confirmed
  missed payments. Open Loan & Closure for recording EMI payments.
- Recurring bills are in-app reminders and feed the existing forecast, not
  automatic expense postings. The schedule replaces the default from its first
  due month onward; earlier budgets and explicit monthly overrides are kept.
  A payment must be explicitly confirmed; it may
  link an eligible recorded entry or record a new expense when none exists.
  The panel does not make payments or send push notifications.

No migration or live account access is required for these changes. The
unit and browser fixtures use fictional plans. No production deploy or app
release is triggered by opening the source draft.
