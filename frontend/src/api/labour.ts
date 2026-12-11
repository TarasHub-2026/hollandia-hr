import { api } from './client';

export interface LabourLimits { otRatio: number; otAmberHours: number; workedRedHours: number }
export interface LabourWeek {
  year: number; week: number; dateRange: string | null;
  headcount: number; regular: number; overtime: number; unpaid: number; worked: number; otRatio: number;
  contractorHours: number; contractorWorkers?: number; produced: number | null; dumped: number | null;
  amber: number; red: number; deptsOverLimit: number;
  hasHours: boolean; hasContractors: boolean; hasStems: boolean; hasDumped: boolean;
}
export type RiskLevel = 'red' | 'amber' | 'ok';
export interface LabourEmployee { code: string; name: string; department: string; taName?: string; taDepartment?: string; onRoster?: boolean; regular: number; overtime: number; unpaid: number; worked: number; otRatio: number; level: RiskLevel }

export interface RosterCheck {
  rosterSize: number; codes: number; matched: number;
  unmatched: { code: string; taName: string; taDepartment: string; weeks: number; hours: number; last: { year: number; week: number } }[];
  deptConflicts: { code: string; employeeId: string; name: string; taName: string; rosterDepartment: string; taDepartment: string; taDepartments: string[]; manual: boolean; last: { year: number; week: number } }[];
  manual: { code: string; employeeId: string; name: string; taName: string }[];
  week: null | {
    year: number; week: number; dates: { start: string; end: string } | null; taEmployees: number; onRoster: number; unmatched: number;
    missing: { employeeId: string; name: string; number: string; department: string; reason: 'NO_HOURS' | 'ZERO_HOURS' | 'ON_LEAVE' | 'HIRED_LATER'; leave: { start: string; end: string; category: string | null } | null }[];
    inactivePaid: { employeeId: string; name: string; number: string; department: string; hours: number }[];
  };
  roster: { id: string; name: string; number: string; department: string; active: boolean }[];
}
export interface LabourDepartment { department: string; headcount: number; regular: number; overtime: number; worked: number; otRatio: number; overLimit: boolean }
export interface LabourContractor { agency: string; department: string; hours: number; days: number; maxWorkers: number }
export interface LabourNote { id: string; code: string; note: string; createdAt: string; createdBy: string }
export interface LabourWeekDetail {
  limits: LabourLimits; summary: LabourWeek | null; previous: LabourWeek | null; lastYear: LabourWeek | null;
  departments: LabourDepartment[]; employees: LabourEmployee[]; contractors: LabourContractor[]; notes: LabourNote[];
}

export interface HoursRow { year: number; week: number; code: string; name: string; department: string; regular: number; overtime: number; unpaid: number; dateRange: string }
export interface ContractorRow { year: number; week: number; date: string; agency: string; department: string; workers: number; totalHours: number }
/** produced = total stems, which include the dumped stems. Leave a number out to keep what was saved before. */
export interface StemsRow { year: number; week: number; produced?: number; dumped?: number }

export const labourApi = {
  weeks: () => api.get<{ limits: LabourLimits; weeks: LabourWeek[] }>('/api/labour/weeks').then(r => r.data),
  week: (year: number, week: number) => api.get<LabourWeekDetail>(`/api/labour/week/${year}/${week}`).then(r => r.data),
  uploadHours: (rows: HoursRow[]) => api.post<{ weeks: { year: number; week: number; employees: number }[]; rows: number; duplicates: number; skipped: number; replaced: number }>('/api/labour/hours', { rows }).then(r => r.data),
  uploadContractors: (rows: ContractorRow[]) => api.post<{ weeks: { year: number; week: number; hours: number }[]; skipped: number }>('/api/labour/contractors', { rows }).then(r => r.data),
  saveStems: (rows: StemsRow[]) => api.put<{ saved: number }>('/api/labour/stems', { rows }).then(r => r.data),
  deleteWeek: (year: number, week: number, part: 'hours' | 'contractors' | 'stems' | 'dumped' | 'all') => api.delete(`/api/labour/week/${year}/${week}`, { params: { part } }).then(r => r.data),
  addNote: (year: number, week: number, code: string, note: string) => api.post<LabourNote>('/api/labour/notes', { year, week, code, note }).then(r => r.data),
  deleteNote: (id: string) => api.delete(`/api/labour/notes/${id}`).then(r => r.data),
  rosterCheck: (year?: number, week?: number) => api.get<RosterCheck>('/api/labour/roster-check', { params: { year, week } }).then(r => r.data),
  matchCode: (code: string, employeeId: string) => api.post('/api/labour/code-map', { code, employeeId }).then(r => r.data),
  unmatchCode: (code: string) => api.delete(`/api/labour/code-map/${encodeURIComponent(code)}`).then(r => r.data),
  forecast: (year: number) => api.get<ForecastData>('/api/labour/forecast', { params: { year } }).then(r => r.data),
  saveForecastSettings: (year: number, settings: ForecastSettings) => api.put<{ settings: ForecastSettings }>('/api/labour/forecast/settings', { year, settings }).then(r => r.data),
  saveForecastStems: (year: number, rows: { week: number; expectedStems: number | null }[]) => api.put<{ saved: number; cleared: number }>('/api/labour/forecast', { year, rows }).then(r => r.data),
  mySwitches: () => api.get<MySwitchesResponse>('/api/labour/my-switches').then(r => r.data),
  recordSwitch: (payload: { toDepartment: string; source?: 'QR' | 'MANUAL'; note?: string }) =>
    api.post<{ ok: boolean; item: DeptSwitchItem; currentDepartment: string; currentDepartmentLabel: string; returningHome: boolean }>('/api/labour/my-switches', payload).then(r => r.data),
  endSwitch: () => api.post<{ ok: boolean; ended: boolean; durationMinutes?: number }>('/api/labour/my-switches/end').then(r => r.data),
  deptSwitches: (params?: { from?: string; to?: string; year?: number; week?: number; department?: string }) =>
    api.get<AdminDeptSwitchesResponse>('/api/labour/dept-switches', { params }).then(r => r.data),
  deleteDeptSwitch: (id: string) => api.delete<{ ok: boolean }>(`/api/labour/dept-switches/${encodeURIComponent(id)}`).then(r => r.data),
  myBadge: () => api.get<EmployeeBadgeInfo>('/api/labour/my-badge').then(r => r.data),
  createKioskToken: (department: string) =>
    api.post<{ department: string; departmentLabel: string; token: string }>('/api/labour/kiosk/token', { department }).then(r => r.data),
  kioskInfo: (kioskToken: string) =>
    api.get<KioskInfoResponse>('/api/labour/kiosk/info', { headers: { 'X-Kiosk-Token': kioskToken } }).then(r => r.data),
  kioskScan: (kioskToken: string, payload: { badgeCode?: string; identifier?: string; pin?: string; action?: 'SWITCH' | 'END_SHIFT' }) =>
    api.post<KioskScanResponse>('/api/labour/kiosk/scan', payload, { headers: { 'X-Kiosk-Token': kioskToken } }).then(r => r.data),
  allBadges: () => api.get<{ badges: EmployeeBadgeInfo[] }>('/api/labour/badges').then(r => r.data),
  regenerateBadge: (employeeId: string) =>
    api.post<{ ok: boolean; badgeToken: string; badgeCode: string }>(`/api/labour/badges/${encodeURIComponent(employeeId)}/regenerate`).then(r => r.data),
};

export interface EmployeeBadgeInfo {
  employeeId: string;
  name: string;
  employeeNumber: string;
  department: string;
  departmentLabel: string;
  photo: string | null;
  badgeToken: string;
  badgeCode: string;
}

export interface KioskInfoResponse {
  today: string;
  department: string;
  departmentLabel: string;
  activeCount: number;
  recentScans: (DeptSwitchItem & { employeeName: string; employeeNumber: string; homeDepartmentLabel: string })[];
}

export interface KioskScanResponse {
  ok: boolean;
  duplicate?: boolean;
  action?: 'SWITCH' | 'END_SHIFT';
  ended?: boolean;
  durationMinutes?: number;
  id?: string;
  employeeName: string;
  employeeNumber: string;
  photo: string | null;
  fromDepartment?: string;
  fromDepartmentLabel?: string;
  toDepartment?: string;
  toDepartmentLabel?: string;
  returningHome?: boolean;
  switchedAt?: string;
  message?: string;
}

export interface DeptSwitchItem {
  id: string;
  employeeId: string;
  fromDepartment: string;
  fromDepartmentLabel: string;
  toDepartment: string;
  toDepartmentLabel: string;
  switchedAt: string;
  endedAt: string | null;
  workDate: string;
  year: number;
  week: number;
  source: 'KIOSK' | 'QR' | 'MANUAL';
  note: string | null;
  active: boolean;
  durationMinutes: number | null;
}

export interface AdminDeptSwitchItem extends DeptSwitchItem {
  employeeName: string;
  employeeNumber: string;
  homeDepartment: string;
  homeDepartmentLabel: string;
}

export interface MySwitchesResponse {
  today: string;
  homeDepartment: string;
  homeDepartmentLabel: string;
  currentDepartment: string;
  currentDepartmentLabel: string;
  activeSwitch: DeptSwitchItem | null;
  todaySwitches: DeptSwitchItem[];
  recentSwitches: DeptSwitchItem[];
}

export interface AdminDeptSwitchesResponse {
  today: string;
  switches: AdminDeptSwitchItem[];
  activeNow: AdminDeptSwitchItem[];
  byDepartment: { department: string; label: string; switchesIn: number; switchesOut: number; hoursIn: number; uniqueEmployees: number }[];
  flows: { from: string; fromLabel: string; to: string; toLabel: string; count: number; minutes: number; hours: number }[];
}

/** Manpower forecast settings, saved per forecast year (see utils/labourForecast for how they are used). */
export interface ForecastSettings {
  baseYear: number; growth: number; model: 'efficient' | 'typical'; hoursPerWorker: number; useOvertime: boolean;
  absence: number; coreCrew: number | null; productivityGain: number;
  /** Leave recorded in the app taken off the core crew each week: approved only, approved and pending, or none. */
  leave: 'approved' | 'all' | 'none';
  /** 'sheet' = 3-year average stems ÷ baseline stems per hour (the Manpower Forecast sheet); 'model' = the model-year labour model. */
  method: 'sheet' | 'model';
  /** Stems per labour hour used by the sheet method; null = calculated from the latest year. */
  baselineRate: number | null;
}
export interface ForecastLeaveWeek {
  week: number; approved: number; pending: number;  // person-weeks away (a full week = 1)
  people: { name: string; department: string; status: 'APPROVED' | 'PENDING'; days: number; category: string | null }[];
}
export interface ForecastData {
  year: number; settings: ForecastSettings; saved: boolean; rosterActive: number; leave: ForecastLeaveWeek[];
  /** Average employees who worked each week, per department, in the latest year with hours (the department mix). */
  mix: { year: number; weeks: number; departments: { department: string; avg: number }[] } | null;
  plan: { week: number; expectedStems: number; updatedAt: string; updatedBy: string | null }[];
}

// â”€â”€ Reading the files HR already has (CSV download or cells pasted from Google Sheets) â”€â”€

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
 * Total stems (which include the dumped stems) or dumped stems, uploaded separately.
 * Accepts simple columns (Year, Week #, Total Stems or Dumped Stems) or the "Production In Stems" tab: a WEEK # column
 * followed by one column per year with the total stems, then a second WEEK # block with the dumped stems.
 * In "total" mode only the total stems are read; in "dumped" mode only the dumped stems.
 */
export function parseStems(text: string, mode: 'total' | 'dumped'): Parsed<StemsRow> {
  const t = parseTable(text);
  const h = headers(t, { year: ['year'], week: WEEK, total: ['totalstems', 'stemsproduced', 'produced', 'stems', 'sumoftotalstems', 'total'], dumped: ['dumpedstems', 'stemsdumped', 'dumped'] });
  if (!h) return { rows: [], ignored: 0, error: 'No heading row with "Week #" was found.' };
  const field = mode === 'total' ? 'produced' : 'dumped';
  const col = mode === 'total' ? h.col.total : h.col.dumped;

  // Simple columns.
  if (h.col.year >= 0) {
    if (col < 0) return { rows: [], ignored: 0, error: mode === 'total' ? 'No "Total Stems" column was found.' : 'No "Dumped Stems" column was found.' };
    const rows: StemsRow[] = []; let ignored = 0;
    for (const r of t.slice(h.start)) {
      const year = toInt(r[h.col.year]), week = toInt(r[h.col.week]), v = String(r[col] ?? '').trim();
      if (!year || !week || week > 53 || !v) { ignored++; continue; }
      rows.push({ year, week, [field]: Math.round(toNum(v)) });
    }
    return { rows, ignored };
  }

  // Production In Stems layout: block 1 = total stems, block 2 = dumped stems.
  const head = t[h.start - 1].map(norm);
  const blocks = head.map((c, i) => (WEEK.includes(c) ? i : -1)).filter(i => i >= 0);
  const yearCols = (b: number) => { const out: { col: number; year: number }[] = []; for (let c = b + 1; c < head.length && /^\d{4}$/.test(head[c]); c++) out.push({ col: c, year: +head[c] }); return out; };
  // A file with a single block holds whichever numbers this upload is for.
  const block = mode === 'total' ? blocks[0] : blocks.length > 1 ? blocks[1] : blocks[0];
  const cols = block === undefined ? [] : yearCols(block);
  if (!cols.length) return { rows: [], ignored: 0, error: 'Use columns Year, Week #, Total Stems (or Dumped Stems), or the Production In Stems tab (WEEK # then one column per year).' };
  const rows: StemsRow[] = []; let ignored = 0;
  for (const r of t.slice(h.start)) {
    const week = toInt(r[block]);
    if (!week || week > 53) { ignored++; continue; }
    for (const { col: c, year } of cols) {
      const v = String(r[c] ?? '').trim();
      if (v) rows.push({ year, week, [field]: Math.round(toNum(v)) });
    }
  }
  rows.sort((a, b) => a.year - b.year || a.week - b.week);
  return { rows, ignored };
}
