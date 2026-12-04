import { api } from './client';

export interface LabourLimits { otRatio: number; otAmberHours: number; workedRedHours: number }
export interface LabourWeek {
  year: number; week: number; dateRange: string | null;
  headcount: number; regular: number; overtime: number; unpaid: number; worked: number; otRatio: number;
  contractorHours: number; produced: number | null; dumped: number | null;
  amber: number; red: number; deptsOverLimit: number;
  hasHours: boolean; hasContractors: boolean; hasStems: boolean;
}
export type RiskLevel = 'red' | 'amber' | 'ok';
export interface LabourEmployee { code: string; name: string; department: string; regular: number; overtime: number; unpaid: number; worked: number; otRatio: number; level: RiskLevel }
export interface LabourDepartment { department: string; headcount: number; regular: number; overtime: number; worked: number; otRatio: number; overLimit: boolean }
export interface LabourContractor { agency: string; department: string; hours: number; days: number; maxWorkers: number }
export interface LabourNote { id: string; code: string; note: string; createdAt: string; createdBy: string }
export interface LabourWeekDetail {
  limits: LabourLimits; summary: LabourWeek | null; previous: LabourWeek | null; lastYear: LabourWeek | null;
  departments: LabourDepartment[]; employees: LabourEmployee[]; contractors: LabourContractor[]; notes: LabourNote[];
}

export interface HoursRow { year: number; week: number; code: string; name: string; department: string; regular: number; overtime: number; unpaid: number; dateRange: string }
export interface ContractorRow { year: number; week: number; date: string; agency: string; department: string; workers: number; totalHours: number }
export interface StemsRow { year: number; week: number; produced: number; dumped: number }

export const labourApi = {
  weeks: () => api.get<{ limits: LabourLimits; weeks: LabourWeek[] }>('/api/labour/weeks').then(r => r.data),
  week: (year: number, week: number) => api.get<LabourWeekDetail>(`/api/labour/week/${year}/${week}`).then(r => r.data),
  uploadHours: (rows: HoursRow[]) => api.post<{ weeks: { year: number; week: number; employees: number }[]; rows: number; duplicates: number; skipped: number; replaced: number }>('/api/labour/hours', { rows }).then(r => r.data),
  uploadContractors: (rows: ContractorRow[]) => api.post<{ weeks: { year: number; week: number; hours: number }[]; skipped: number }>('/api/labour/contractors', { rows }).then(r => r.data),
  saveStems: (rows: StemsRow[]) => api.put<{ saved: number }>('/api/labour/stems', { rows }).then(r => r.data),
  deleteWeek: (year: number, week: number, part: 'hours' | 'contractors' | 'stems' | 'all') => api.delete(`/api/labour/week/${year}/${week}`, { params: { part } }).then(r => r.data),
  addNote: (year: number, week: number, code: string, note: string) => api.post<LabourNote>('/api/labour/notes', { year, week, code, note }).then(r => r.data),
  deleteNote: (id: string) => api.delete(`/api/labour/notes/${id}`).then(r => r.data),
};

// ── Reading the files HR already has (CSV download or cells pasted from Google Sheets) ──

import { parseCsv } from '../components/ImportEmployeesModal';

/** Splits pasted cells (tab separated) or a CSV file into rows. */
export function parseTable(text: string): string[][] {
  const firstLines = text.split(/\r?\n/, 5).join('\n');
  if (firstLines.includes('\t')) {
    return text.replace(/^\uFEFF/, '').split(/\r?\n/).map(l => l.split('\t').map(c => c.replace(/^"(.*)"$/s, '$1').trim())).filter(r => r.some(c => c !== ''));
  }
  return parseCsv(text).map(r => r.map(c => c.trim()));
}

const norm = (s: string) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
export const toNum = (s: string | undefined) => { const n = parseFloat(String(s ?? '').replace(/[,\s$]/g, '')); return Number.isFinite(n) ? n : 0; };
const toInt = (s: string | undefined) => { const n = parseInt(String(s ?? '').replace(/[,\s]/g, ''), 10); return Number.isFinite(n) ? n : 0; };

/** Finds the header row (the first row with a "Week" column) and the column of each wanted heading. */
function headers(rows: string[][], wanted: Record<string, string[]>): { start: number; col: Record<string, number> } | null {
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const h = rows[i].map(norm);
    if (!h.some(c => c === 'week' || c === 'weekno' || c === 'weeknumber')) continue;
    const col: Record<string, number> = {};
    for (const [k, names] of Object.entries(wanted)) col[k] = h.findIndex(c => names.includes(c));
    return { start: i + 1, col };
  }
  return null;
}
const WEEK = ['week', 'weekno', 'weeknumber'];

export interface Parsed<T> { rows: T[]; error?: string; ignored: number }

/** TA 100 Time Records: Employee Code, Employee Name, Regular Hours, Overtime Hours, Unpaid Hours, Date Range, Week #, Department, Year. */
export function parseHours(text: string): Parsed<HoursRow> {
  const t = parseTable(text);
  const h = headers(t, { code: ['employeecode', 'code', 'empcode', 'employeeno', 'employeenumber'], name: ['employeename', 'name'], regular: ['regularhours', 'regular'],
    overtime: ['overtimehours', 'overtime', 'ot', 'othours'], unpaid: ['unpaidhours', 'unpaid'], dateRange: ['daterange'], week: WEEK, department: ['department', 'dept'], year: ['year'] });
  if (!h) return { rows: [], ignored: 0, error: 'No heading row with "Week #" was found. Use the TA 100 Time Records columns.' };
  const missing = ['code', 'regular', 'overtime', 'week', 'year'].filter(k => h.col[k] < 0);
  if (missing.length) return { rows: [], ignored: 0, error: `Missing column(s): ${missing.map(m => ({ code: 'Employee Code', regular: 'Regular Hours', overtime: 'Overtime Hours', week: 'Week #', year: 'Year' } as Record<string, string>)[m]).join(', ')}.` };
  const rows: HoursRow[] = []; let ignored = 0;
  for (const r of t.slice(h.start)) {
    const g = (k: string) => (h.col[k] >= 0 ? r[h.col[k]] ?? '' : '');
    const year = toInt(g('year')), week = toInt(g('week')), code = g('code');
    if (!year || !week || !code) { ignored++; continue; }
    rows.push({ year, week, code, name: g('name'), department: g('department'), regular: toNum(g('regular')), overtime: toNum(g('overtime')), unpaid: toNum(g('unpaid')), dateRange: g('dateRange') });
  }
  return { rows, ignored };
}

/** Contractors: Date, Year, Week #, Number of Hours, Number of Contract Workers, Total Hours, Contractors, Department. */
export function parseContractors(text: string): Parsed<ContractorRow> {
  const t = parseTable(text);
  const h = headers(t, { date: ['date'], year: ['year'], week: WEEK, hours: ['numberofhours', 'hours', 'hoursperworker'], workers: ['numberofcontractworkers', 'workers', 'numberofworkers', 'contractworkers'],
    total: ['totalhours', 'total'], agency: ['contractors', 'contractor', 'agency'], department: ['department', 'dept'] });
  if (!h) return { rows: [], ignored: 0, error: 'No heading row with "Week #" was found. Use the Contractors columns.' };
  const missing = ['year', 'week'].filter(k => h.col[k] < 0);
  if (missing.length || (h.col.total < 0 && (h.col.hours < 0 || h.col.workers < 0))) return { rows: [], ignored: 0, error: 'Missing column(s): Year, Week # and Total Hours (or Number of Hours and Number of Contract Workers) are needed.' };
  const rows: ContractorRow[] = []; let ignored = 0;
  for (const r of t.slice(h.start)) {
    const g = (k: string) => (h.col[k] >= 0 ? r[h.col[k]] ?? '' : '');
    const year = toInt(g('year')), week = toInt(g('week'));
    if (!year || !week) { ignored++; continue; }
    const workers = toNum(g('workers'));
    const total = h.col.total >= 0 ? toNum(g('total')) : toNum(g('hours')) * workers;
    rows.push({ year, week, date: g('date'), agency: g('agency'), department: g('department'), workers, totalHours: total });
  }
  return { rows, ignored };
}

/**
 * Stems, either as simple columns (Year, Week #, Stems Produced, Stems Dumped) or as the "Production In Stems" tab:
 * a WEEK # column followed by one column per year for stems produced, then a second WEEK # block with the dumped stems.
 */
export function parseStems(text: string): Parsed<StemsRow> {
  const t = parseTable(text);
  const h = headers(t, { year: ['year'], week: WEEK, produced: ['stemsproduced', 'produced', 'totalstems', 'stems'], dumped: ['stemsdumped', 'dumped', 'dumpedstems'] });
  if (!h) return { rows: [], ignored: 0, error: 'No heading row with "Week #" was found.' };
  if (h.col.year >= 0 && h.col.produced >= 0) {
    const rows: StemsRow[] = []; let ignored = 0;
    for (const r of t.slice(h.start)) {
      const year = toInt(r[h.col.year]), week = toInt(r[h.col.week]);
      if (!year || !week || week > 53 || !String(r[h.col.produced] ?? '').trim()) { ignored++; continue; }
      rows.push({ year, week, produced: Math.round(toNum(r[h.col.produced])), dumped: h.col.dumped >= 0 ? Math.round(toNum(r[h.col.dumped])) : 0 });
    }
    return { rows, ignored };
  }
  // Production In Stems layout.
  const head = t[h.start - 1].map(norm);
  const blocks = head.map((c, i) => (WEEK.includes(c) ? i : -1)).filter(i => i >= 0);
  const yearCols = (b: number) => { const out: { col: number; year: number }[] = []; for (let c = b + 1; c < head.length && /^\d{4}$/.test(head[c]); c++) out.push({ col: c, year: +head[c] }); return out; };
  const produced = yearCols(blocks[0]), dumped = blocks[1] !== undefined ? yearCols(blocks[1]) : [];
  if (!produced.length) return { rows: [], ignored: 0, error: 'Use columns Year, Week #, Stems Produced, Stems Dumped, or the Production In Stems tab (WEEK # then one column per year).' };
  const map = new Map<string, StemsRow & { hasProduced: boolean }>(); let ignored = 0;
  for (const r of t.slice(h.start)) {
    const read = (block: number, cols: { col: number; year: number }[], field: 'produced' | 'dumped') => {
      const week = toInt(r[block]);
      if (!week || week > 53) return false;
      for (const { col, year } of cols) {
        const v = String(r[col] ?? '').trim();
        if (!v) continue;
        const k = `${year}-${week}`;
        const row = map.get(k) || { year, week, produced: 0, dumped: 0, hasProduced: false };
        row[field] = Math.round(toNum(v)); if (field === 'produced') row.hasProduced = true; map.set(k, row);
      }
      return true;
    };
    const ok = read(blocks[0], produced, 'produced');
    if (blocks[1] !== undefined) read(blocks[1], dumped, 'dumped');
    if (!ok) ignored++;
  }
  // A week with dumped stems but no production figure is left out, so it cannot wipe out stems typed in earlier.
  const rows = [...map.values()].filter(r => r.hasProduced).map(({ hasProduced: _h, ...r }) => r).sort((a, b) => a.year - b.year || a.week - b.week);
  return { rows, ignored };
}
