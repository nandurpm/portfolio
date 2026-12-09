import { ledgerPostingFlow } from '../domain/ledger';
import { userError } from '../domain/user-error';
import { isSalaryCategory } from '../domain/employment';
import type ExcelJS from 'exceljs';
import { excelCompatible } from './normalize';
import { workbookDimensionsError } from './archive-limits';
import { checkImportSize, IMPORT_CELLS, IMPORT_COLUMNS, IMPORT_ROWS, TABLE_IMPORT_BYTES } from './import-limits';
import { freshPlan } from '../domain/defaults';
import type { Plan, Entry, ImportPreview, Category, LoanRow } from '../domain/types';
import { validatePlan, validateEntry } from '../domain/validation';
import { clampMonth, monthEnd, validDate, validMonth } from '../domain/dates';
import { fullAmount, key, forecast } from '../domain/calculate';
export type ColumnMapping = {
  date: string;
  category: string;
  description: string;
  amount: string;
  payment: string;
  notes: string;
};
export const defaultMapping: ColumnMapping = {
  date: 'Date',
  category: 'Category',
  description: 'Description',
  amount: 'Amount (₹)',
  payment: 'Payment method',
  notes: 'Notes',
};
export function value(cell: ExcelJS.Cell): any {
  const v = cell.value;
  if (v && typeof v === 'object') {
    if ('result' in v) return v.result;
    if ('richText' in v) return v.richText.map((r) => r.text).join('');
    if ('text' in v) return v.text;
  }
  return v;
}
export function iso(v: any): string {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'number')
    return new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000).toISOString().slice(0, 10); // The fractional part is a time of day; it must never move the date.
  if (typeof v === 'string') {
    if (validDate(v.slice(0, 10))) return v.slice(0, 10);
    const m = /^(\d{1,2})[-/]([A-Za-z]{3}|\d{1,2})[-/](\d{4})$/.exec(v);
    if (m && m[1] && m[2] && m[3]) {
      const month = isNaN(+m[2])
        ? [
            'jan',
            'feb',
            'mar',
            'apr',
            'may',
            'jun',
            'jul',
            'aug',
            'sep',
            'oct',
            'nov',
            'dec',
          ].indexOf(m[2].toLowerCase()) + 1
        : +m[2];
      const d = `${m[3]}-${String(month).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
      if (validDate(d)) return d;
    }
  }
  return '';
}
const str = (v: any) => (v == null ? '' : String(v));
// Decode only explicitly marked tracker CSV rows. XLSX and generic CSV text is literal.
const unguard = (v: string) => v.replace(/^'(?=['=+@\-\t\r])/, '');
// Recognize INR grouping and decimal commas without deleting arbitrary punctuation.
const num = (v: unknown, fallback = 0) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : fallback;
  if (typeof v !== 'string') return fallback;
  const amount = v.trim().replace(/^₹\s*/, '');
  const normalized = /^[+-]?\d+,\d{1,2}$/.test(amount)
    ? amount.replace(',', '.')
    : /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3})(?:\.\d+)?$/.test(amount)
      ? amount.replaceAll(',', '')
      : amount;
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(normalized)) return fallback;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : fallback;
};
function headers(ws: ExcelJS.Worksheet) {
  for (let r = 1; r <= Math.min(ws.rowCount, 100); r++) {
    const h = Array.from({ length: ws.columnCount }, (_, i) => str(value(ws.getCell(r, i + 1))));
    if (h.some((x) => /^date$/i.test(x)) && h.some((x) => /amount/i.test(x)))
      return { row: r, headers: h };
  }
  return {
    row: 1,
    headers: Array.from({ length: ws.columnCount }, (_, i) => str(value(ws.getCell(1, i + 1)))),
  };
}
function importRows(
  rows: any[][],
  head: string[],
  p: Plan,
  map: ColumnMapping,
  firstRow: number,
  encodedCSV = false,
  entryIdColumn = -1,
) {
  const warnings: string[] = [],
    unknownCategories: string[] = [],
    entries: Entry[] = [];
  const sourceIds = entryIdColumn >= 0 ? new Set(p.entries.map((entry) => entry.id)) : new Set<string>();
  const index = (name: string, fallback: string[]) => {
    let i = head.findIndex((h) => h.toLowerCase() === name.toLowerCase());
    if (i < 0) i = head.findIndex((h) => fallback.some((f) => h.toLowerCase() === f.toLowerCase()));
    return i;
  };
  const cols = {
    date: index(map.date, ['Date']),
    category: index(map.category, ['Category']),
    description: index(map.description, ['Description']),
    amount: index(map.amount, ['Amount', 'Amount (₹)', 'Amount (INR)']),
    payment: index(map.payment, ['Payment method', 'Payment']),
    notes: index(map.notes, ['Notes']),
  };
  if (cols.date < 0 || cols.category < 0 || cols.amount < 0)
    throw Error('Map Date, Category and Amount columns before importing.');
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row) continue;
    if (!row.some((v) => v !== null && v !== undefined && v !== '')) continue;
    if (encodedCSV && row.slice(head.length).some((v) => str(v).trim())) {
      warnings.push(`Row ${firstRow + i}: Extra CSV columns. Quote amounts containing commas. Skipped.`);
      continue;
    }
    const decode = (v: unknown) =>
      encodedCSV && row[head.indexOf('Tracker CSV encoding')] === 'apostrophe-v2'
        ? unguard(str(v))
        : str(v);
    const rawDate = row[cols.date],
      name = decode(row[cols.category]).trim(),
      amount = row[cols.amount];
    if ((rawDate == null || rawDate === '') && !name && (amount == null || amount === '')) continue;
    const parsedAmount = num(amount, NaN);
    if (!Number.isFinite(parsedAmount)) {
      warnings.push(`Row ${firstRow + i}: Invalid amount. Check the decimal and thousands separators. Skipped.`);
      continue;
    }
    let c = p.categories.find((c) => c.name.toLowerCase() === name.toLowerCase());
    if (!c && name) {
      c = {
        id: crypto.randomUUID(),
        name,
        group: 'Living',
        amount: 0,
        timing: 'Daily',
        day: 1,
        months: [],
        active: true,
        role: 'regular',
        note: 'Imported category; review its group',
        edited: true,
      };
      p.categories.push(c);
      unknownCategories.push(name);
    }
    const sourceId = str(row[entryIdColumn]).trim();
    const e: Entry = {
      id: sourceIds.has(sourceId) ? sourceId : crypto.randomUUID(),
      date: iso(rawDate),
      categoryId: c?.id ?? '',
      description: decode(row[cols.description]),
      amount: parsedAmount,
      payment: decode(row[cols.payment]) || 'Other',
      notes: decode(row[cols.notes]),
      edited: false,
    };
    try {
      validateEntry(e, p, true);
      entries.push(e);
    } catch (error) {
      warnings.push(
        `Row ${firstRow + i}: ${userError(error)} Skipped.`,
      );
    }
  }
  return { entries, warnings, unknownCategories };
}
async function loadedWorkbook(bytes: Uint8Array) {
  checkImportSize(bytes.byteLength, TABLE_IMPORT_BYTES);
  const compatible = await excelCompatible(bytes);
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(compatible as any);
  for (const sheet of workbook.worksheets) {
    if (sheet.rowCount > IMPORT_ROWS || sheet.columnCount > IMPORT_COLUMNS ||
        sheet.rowCount * sheet.columnCount > IMPORT_CELLS)
      throw workbookDimensionsError();
  }
  return workbook;
}
export async function readWorkbook(
  bytes: Uint8Array,
  base: Plan = freshPlan(),
  map: ColumnMapping = defaultMapping,
): Promise<ImportPreview & { headers: string[] }> {
  const wb = await loadedWorkbook(bytes);
  const budget = wb.getWorksheet('Budget'),
    daily = wb.getWorksheet('Daily entries');
  if (!budget || !daily) throw Error('Workbook must contain Budget and Daily entries sheets.');
  let p = structuredClone(base);
  const warnings: string[] = [];
  let hasMetadata = false;
  if (
    ['Savings and Expense Tracker metadata v1', 'Savings and Expence Tracker metadata v1'].includes(
      str(value(budget.getCell('M1'))),
    )
  ) {
    try {
      const count = num(value(budget.getCell('N1')));
      if (count < 1 || count > 10000) throw Error('Metadata size invalid');
      const json = Array.from({ length: count }, (_, i) =>
        str(value(budget.getCell(i + 2, 13))),
      ).join('');
      p = validatePlan(JSON.parse(json));
      hasMetadata = true;
    } catch {
      throw Error(
        'Tracker metadata is invalid. Import stopped to protect archived records and receipt links; restore a verified JSON backup instead.',
      );
    }
  }
  const s = p.settings;
  const controls: {
    cell: string;
    field: keyof typeof s;
    type: 'number' | 'month' | 'mode';
  }[] = [
    { cell: 'D6', field: 'opening', type: 'number' },
    { cell: 'D7', field: 'salary31', type: 'number' },
    { cell: 'D9', field: 'raisedSalary', type: 'number' },
    { cell: 'D10', field: 'raiseStart', type: 'month' },
    { cell: 'D11', field: 'salaryDay', type: 'number' },
    { cell: 'D12', field: 'mode', type: 'mode' },
    { cell: 'D13', field: 'closureMonth', type: 'month' },
    { cell: 'D14', field: 'lenderQuote', type: 'number' },
    { cell: 'D15', field: 'accruedInterest', type: 'number' },
    { cell: 'D16', field: 'fees', type: 'number' },
    { cell: 'D17', field: 'cushion', type: 'number' },
  ];
  for (const c of controls) {
    const v = value(budget.getCell(c.cell));
    if (v !== null && v !== undefined)
      (s as any)[c.field] =
        c.type === 'month' ? iso(v).slice(0, 7) : c.type === 'number' ? num(v) : str(v);
  }
  s.salaryShort = s.salary31; // Retained only for old backup compatibility.
  const start = iso(value(budget.getCell('I6'))).slice(0, 7),
    end = iso(value(budget.getCell('I7'))).slice(0, 7);
  if (validMonth(start)) s.planStart = start;
  if (validMonth(end)) s.planEnd = end;
  s.viewStart = s.planStart;
  s.viewEnd = s.planEnd;
  s.selectedMonth = clampMonth(s.selectedMonth, s.planStart, s.planEnd);
  const originalCats = structuredClone(p.categories),
    cats: Category[] = [];
  for (let r = 26; r < 500; r++) {
    const name = str(value(budget.getCell(r, 1))).trim(),
      group = str(value(budget.getCell(r, 2)));
    if (!name || !['Income', 'Living', 'Debt', 'Asset'].includes(group)) break;
    const original =
      originalCats.find((c) => c.name.toLowerCase() === name.toLowerCase()) ?? originalCats[r - 26];
    const note = str(value(budget.getCell(r, 7))),
      explicitMonths = value(budget.getCell(r, 12));
    let months = original?.months ?? [];
    if (explicitMonths !== null && explicitMonths !== undefined)
      months = str(explicitMonths).split(',').filter(Boolean).map(Number);
    else if (/only/i.test(note)) {
      const names = [
        'January',
        'February',
        'March',
        'April',
        'May',
        'June',
        'July',
        'August',
        'September',
        'October',
        'November',
        'December',
      ];
      months = names.map((n, i) => (new RegExp(n, 'i').test(note) ? i + 1 : 0)).filter(Boolean);
    }
    cats.push({
      loanId: original?.loanId,
      id: str(value(budget.getCell(r, 11))) || original?.id || crypto.randomUUID(),
      name,
      group: group as Category['group'],
      amount: num(value(budget.getCell(r, 4))),
      timing: str(value(budget.getCell(r, 5))) === 'Fixed day' ? 'Fixed day' : 'Daily',
      day: num(value(budget.getCell(r, 6)), 1),
      months,
      active: value(budget.getCell(r, 9)) === false ? false : true,
      role: (str(value(budget.getCell(r, 10))) || original?.role || 'regular') as Category['role'],
      note,
      edited: false,
    });
  }
  if (cats.length) p.categories = cats;
  const loanSheet = wb.getWorksheet('Loan schedule');
  const loanRows: LoanRow[] = [];
  const loanStart = loanSheet ? 5 : 720,
    loanEnd = loanSheet ? loanSheet.rowCount : 755,
    ls = loanSheet ?? budget;
  for (let r = loanStart; r <= loanEnd; r++) {
    const month = iso(value(ls.getCell(r, 1))).slice(0, 7);
    if (!validMonth(month)) continue;
    const old = p.loan.rows.find((x) => x.month === month);
    loanRows.push({
      id: str(value(ls.getCell(r, 12))) || old?.id || `loan-${month}`,
      month,
      dueDate: iso(value(ls.getCell(r, 2))) || month + '-05',
      emi: num(value(ls.getCell(r, 3))),
      principal: num(value(ls.getCell(r, 4))),
      interest: num(value(ls.getCell(r, 5))),
      balance: num(value(ls.getCell(r, 6))),
      paidBeforeOpening: loanSheet ? !!value(ls.getCell(r, 7)) : (old?.paidBeforeOpening ?? false),
      paid: loanSheet ? !!value(ls.getCell(r, 8)) : (old?.paid ?? false),
      paidAmount: loanSheet ? num(value(ls.getCell(r, 9))) : (old?.paidAmount ?? 0),
      paidDate: loanSheet ? iso(value(ls.getCell(r, 10))) : (old?.paidDate ?? ''),
      edited: false,
    });
  }
  if (loanRows.length) p.loan.rows = loanRows;
  const visibleStart =
    hasMetadata && str(value(budget.getCell('O1'))) === 'Tracker visible entry range v1'
      ? str(value(budget.getCell('O2')))
      : s.planStart;
  const visibleEnd =
    hasMetadata && str(value(budget.getCell('O1'))) === 'Tracker visible entry range v1'
      ? str(value(budget.getCell('O3')))
      : s.planEnd;
  if (!validMonth(visibleStart) || !validMonth(visibleEnd) || visibleEnd < visibleStart)
    throw Error('Invalid workbook visible range');
  const categoriesById = new Map(p.categories.map((category) => [category.id, category]));
  p.overrides = Object.fromEntries(
    Object.entries(p.overrides).filter(([k, amount]) => {
      const [month, id] = k.split('|');
      if (!month || month < visibleStart || month > visibleEnd) return true;
      const category = id ? categoriesById.get(id) : undefined;
      // An effective-budget formula may mask a saved override in the visible grid.
      return hasMetadata && category !== undefined && amount !== fullAmount(p, category, month);
    }),
  );
  for (let r = 45; r <= budget.rowCount; r++) {
    const month = iso(value(budget.getCell(r, 1))).slice(0, 7),
      name = str(value(budget.getCell(r, 2))),
      c = p.categories.find((c) => c.name === name);
    if (!validMonth(month) || !c) continue;
    const raw = budget.getCell(r, 4).value;
    if (raw !== null && !(typeof raw === 'object' && ('formula' in raw || 'sharedFormula' in raw)))
      p.overrides[key(month, c.id)] = num(value(budget.getCell(r, 4)));
  }
  const h = headers(daily);
  const data = Array.from({ length: daily.rowCount - h.row }, (_, i) =>
    Array.from({ length: Math.max(daily.columnCount, 8) }, (_, j) =>
      value(daily.getCell(h.row + 1 + i, j + 1)),
    ),
  );
  const rowIdColumn = hasMetadata ? h.headers.indexOf('Tracker entry ID') : -1;
  const parsed = importRows(data, h.headers, p, map, h.row + 1, false, rowIdColumn);
  const linked = p.entries;
  const linkedById = new Map(linked.map((entry) => [entry.id, entry]));
  const used = new Set<string>();
  for (const entry of parsed.entries) {
    const original = rowIdColumn >= 0 ? linkedById.get(entry.id) : undefined;
    if (original && used.has(original.id))
      throw Error('Workbook contains duplicate Tracker entry IDs. Keep the original row ID only once.');
    let saved = original;
    if (rowIdColumn < 0) {
      const candidates = linked.filter((e) =>
        !used.has(e.id) && e.date === entry.date && e.categoryId === entry.categoryId &&
        Math.abs(e.amount - entry.amount) < 0.01,
      );
      saved = candidates.length === 1 ? candidates[0] : candidates.find((e) =>
        e.description === entry.description && e.payment === entry.payment && e.notes === entry.notes,
      );
    }
    if (saved) {
      entry.id = saved.id;
      entry.accountId = saved.accountId;
      entry.loanRowId = saved.loanRowId;
      entry.provisionId = saved.provisionId;
      entry.billDueMonth = saved.billDueMonth;
      used.add(saved.id);
    }
  }
  const archived = linked.filter(
    (e) => !used.has(e.id) && (e.date < visibleStart + '-01' || e.date > monthEnd(visibleEnd)),
  );
  p.entries = [...parsed.entries, ...archived];
  for (const l of p.additionalLoans ?? [])
    for (const r of l.rows) {
      const cat = p.categories.find((c) => c.loanId === l.id);
      const match = p.entries.find(
        (e) =>
          e.categoryId === cat?.id &&
          e.date === r.paidDate &&
          Math.abs(e.amount - r.paidAmount) < 0.01 &&
          (!e.loanRowId || e.loanRowId === r.id),
      );
      if (match) match.loanRowId = r.id;
    }
  // Re-link marked payments only where a matching entry actually exists; never create duplicate actuals.
  for (const r of p.loan.rows) {
    if (r.paidBeforeOpening || p.entries.some((e) => e.loanRowId === r.id)) continue;
    const match = p.entries.find(
      (e) =>
        !e.loanRowId &&
        e.date === r.paidDate &&
        Math.abs(e.amount - r.paidAmount) < 0.01 &&
        p.categories.find((c) => c.id === e.categoryId)?.role === 'emi',
    );
    if (match) match.loanRowId = r.id;
    else if (r.paid) {
      warnings.push(
        `${r.month}: marked paid in the schedule but no matching transaction was found. Review this payment.`,
      );
    }
  }
  if (!hasMetadata) p.source = {
    filename: 'Imported workbook',
    importedAt: new Date().toISOString(),
    originalStart: s.planStart,
    originalEnd: s.planEnd,
  };
  validatePlan(p);
  const final = forecast(p).at(-1)?.cash ?? s.opening;
  return {
    plan: p,
    headers: h.headers,
    warnings: [...warnings, ...parsed.warnings],
    unknownCategories: parsed.unknownCategories,
    sourceRows: data.length,
    summary: [
      `${p.categories.length} categories`,
      `${p.entries.length} valid transactions`,
      `${p.loan.rows.length} loan schedule rows`,
      `${Object.keys(p.overrides).length} monthly overrides`,
      `Closing cash: ₹${final.toFixed(2)}`,
    ],
  };
}
export function parseCSV(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [],
    field = '',
    quoted = false,
    cells = 0;
  const addField = () => {
    if (row.length >= IMPORT_COLUMNS || ++cells > IMPORT_CELLS)
      throw Error('Choose a smaller CSV. It has too many columns or cells.');
    row.push(field);
    field = '';
  };
  const addRow = () => {
    if (rows.length >= IMPORT_ROWS) throw Error('Choose a smaller CSV. It has too many rows.');
    addField();
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = !quoted;
    } else if (c === ',' && !quoted) {
      addField();
    } else if ((c === '\n' || c === '\r') && !quoted) {
      if (c === '\r' && text[i + 1] === '\n') i++;
      addRow();
    } else field += c;
  }
  if (field || row.length) addRow();
  if (quoted) throw Error('CSV has an unclosed quote.');
  if (rows[0]?.[0]) rows[0][0] = rows[0][0].replace(/^\uFEFF/, '');
  return rows;
}
export async function inspectColumns(bytes: Uint8Array, name: string) {
  checkImportSize(bytes.byteLength, TABLE_IMPORT_BYTES);
  if (name.toLowerCase().endsWith('.csv'))
    return parseCSV(new TextDecoder().decode(bytes))[0] ?? [];
  const wb = await loadedWorkbook(bytes);
  const ws = wb.getWorksheet('Daily entries');
  if (!ws) throw Error('No Daily entries sheet found.');
  return headers(ws).headers.filter(Boolean);
}
export function readCSV(
  text: string,
  base: Plan,
  map = defaultMapping,
): ImportPreview & { headers: string[] } {
  // Reject long JS strings before encoding, then enforce their actual UTF-8 size.
  checkImportSize(text.length, TABLE_IMPORT_BYTES);
  checkImportSize(new TextEncoder().encode(text).byteLength, TABLE_IMPORT_BYTES);
  const p = structuredClone(base),
    rows = parseCSV(text),
    head = rows.shift() ?? [];
  if(head.includes('Record type') && head.includes('Movement type')) throw Error('Accounts activity CSV is an audit export, not a Daily Entries import. Restore the JSON or Excel backup to preserve account movements.');
  const parsed = importRows(rows, head, p, map, 2, true);
  p.entries = parsed.entries;
  return {
    plan: p,
    headers: head,
    warnings: parsed.warnings,
    unknownCategories: parsed.unknownCategories,
    sourceRows: rows.length,
    summary: [
      `${p.entries.length} valid transactions`,
      `${parsed.unknownCategories.length} new categories`,
      `Date coverage retained; out-of-range entries go to the archive`,
    ],
  };
}
export function csvExport(p: Plan, start = p.settings.planStart, end = p.settings.planEnd) {
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const safe = (v: string) => (/^['=+@\-\t\r]/.test(v) ? "'" + v : v);
  const rows = [
    [
      'Date',
      'Category',
      'Description',
      'Amount (₹)',
      'Payment method',
      'Notes',
      'Tracker CSV encoding',
    ],
    ...p.entries
      .filter((e) => e.date >= start + '-01' && e.date <= monthEnd(end))
      .map((e) => [
        e.date,
        safe(p.categories.find((c) => c.id === e.categoryId)?.name ?? ''),
        safe(e.description),
        e.amount,
        safe(e.payment),
        safe(e.notes),
        'apostrophe-v2',
      ]),
  ];
  return '\uFEFF' + rows.map((r) => r.map(esc).join(',')).join('\r\n');
}
export function compareImported(p: Plan) {
  return {
    november: fullAmount(
      p,
      p.categories.find((c) => isSalaryCategory(c))!,
      p.settings.planStart,
    ),
    closing: forecast(p).at(-1)?.cash,
  };
}

/** Companion audit export. Deliberately not a Daily Entries import format. */
export function ledgerCsvExport(p: Plan, start=p.settings.planStart,end=p.settings.planEnd) {
 const quote=(v:unknown)=>'"'+String(v ?? '').replace(/"/g,'""')+'"';
 const safe=(v:unknown)=>typeof v === 'string' && /^['=+@\-\t\r]/.test(v) ? "'"+v : v;
 const name=(id?:string)=>p.accounts?.find(a=>a.id === id)?.name ?? '';
 const category=(id?:string)=>p.categories.find(c=>c.id === id)?.name ?? 'Uncategorized';
 const rows:unknown[][]=[['Record type','ID','Date','Movement type','Description','Principal / amount','Interest','Fees','Source account','Destination account','Income effect','Expense effect','Income category','Expense category','Provision ID','Bill due month','Reversal of ID','Note']];
 for(const row of p.ledgerTransactions ?? []) {
  if(row.date < start+'-01' || row.date > monthEnd(end))continue;
  const flow=ledgerPostingFlow(p,row);
  rows.push(['Account ledger',row.id,row.date,row.kind,row.description,row.amount,row.interestAmount ?? 0,row.feeAmount ?? 0,name(row.sourceAccountId),name(row.destinationAccountId),flow.income,flow.expenses,flow.income ? category(flow.incomeCategoryId) : '',flow.expenses ? category(flow.expenseCategoryId) : '',row.provisionId,row.billDueMonth,row.reversalOfId,row.note]);
 }
 return '\uFEFF'+rows.map(r=>r.map(v=>quote(safe(v))).join(',')).join('\r\n');
}
