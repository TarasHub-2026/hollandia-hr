import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { db } from '../db/database';
import { requireAuth, requireAdmin, getAuth } from '../middleware/security';
import { logAudit } from '../middleware/audit';
import { LABOUR_OT_RATIO_LIMIT, LABOUR_OT_AMBER_HOURS, LABOUR_WORKED_RED_HOURS } from '../data/policy';
import { PRIMARY_ADMIN_ID } from './adminAccess';

/**
 * Labour Time Efficiency: each week HR uploads the TA 100 hours and the contractor hours and enters the stems
 * produced and dumped. The app works out stems per labour hour and the overtime and fatigue audit.
 * Uploading a week again replaces that week, so a week can never be counted twice.
 * Only the main administrator account (HR Administrator) can see or change it.
 */
const router = Router();
router.use(requireAuth, requireAdmin, (req: Request, res: Response, next) => {
  if (getAuth(req)?.id !== PRIMARY_ADMIN_ID) { res.status(403).json({ error: 'Labour Efficiency is only available to the main administrator account.' }); return; }
  next();
});

const LIMITS = { otRatio: LABOUR_OT_RATIO_LIMIT, otAmberHours: LABOUR_OT_AMBER_HOURS, workedRedHours: LABOUR_WORKED_RED_HOURS };

const num = (v: unknown, max = 100000): number => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/[,\s$]/g, ''));
  return Number.isFinite(n) && n >= 0 && n <= max ? n : 0;
};
const int = (v: unknown, min: number, max: number): number | null => {
  const n = typeof v === 'number' ? v : parseInt(String(v ?? '').trim(), 10);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};
/** Employee codes from TA 100 have leading zeros (00049); the roster uses 49. */
const normCode = (v: unknown) => String(v ?? '').trim().replace(/^0+(?=\d)/, '');
const who = (req: Request) => (db.prepare(`SELECT name FROM employees WHERE id = ?`).get(getAuth(req)!.id) as { name?: string } | undefined)?.name || 'HR';
const level = (worked: number, ot: number): 'red' | 'amber' | 'ok' =>
  worked >= LABOUR_WORKED_RED_HOURS ? 'red' : ot >= LABOUR_OT_AMBER_HOURS ? 'amber' : 'ok';
const r2 = (n: number) => Math.round(n * 100) / 100;

interface WeekKey { year: number; week: number }
const keyOf = (k: WeekKey) => `${k.year}-${k.week}`;

// ── Uploads ────────────────────────────────────────────────────────────────

// POST /api/labour/hours  { rows: [{ year, week, code, name, department, regular, overtime, unpaid, dateRange }] }
router.post('/hours', (req: Request, res: Response) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : null;
  if (!rows || rows.length === 0) { res.status(400).json({ error: 'No rows to upload.' }); return; }
  if (rows.length > 20000) { res.status(400).json({ error: 'Too many rows in one upload (20,000 at most).' }); return; }

  const clean: { year: number; week: number; code: string; name: string; department: string; regular: number; overtime: number; unpaid: number; dateRange: string }[] = [];
  let skipped = 0;
  for (const r of rows) {
    const year = int(r.year, 2000, 2100), week = int(r.week, 1, 53), code = normCode(r.code);
    if (!year || !week || !code) { skipped++; continue; }
    clean.push({ year, week, code, name: String(r.name ?? '').trim().slice(0, 120), department: String(r.department ?? '').trim().slice(0, 80),
      regular: num(r.regular, 200), overtime: num(r.overtime, 200), unpaid: num(r.unpaid, 200), dateRange: String(r.dateRange ?? '').trim().slice(0, 40) });
  }
  if (!clean.length) { res.status(400).json({ error: 'No row had a year, week number and employee code.' }); return; }

  // The same employee twice in the same week (a copy-paste repeat) is counted once.
  const unique = new Map<string, typeof clean[number]>();
  for (const r of clean) unique.set(`${r.year}-${r.week}-${r.code}`, r);
  const duplicates = clean.length - unique.size;
  const weeks = new Map<string, WeekKey & { employees: number }>();
  for (const r of unique.values()) {
    const k = keyOf(r); const w = weeks.get(k) || { year: r.year, week: r.week, employees: 0 }; w.employees++; weeks.set(k, w);
  }
  const replaced = [...weeks.values()].filter(w => (db.prepare(`SELECT 1 FROM labour_hours WHERE year = ? AND week = ? LIMIT 1`).get(w.year, w.week))).length;

  db.transaction(() => {
    for (const w of weeks.values()) db.prepare(`DELETE FROM labour_hours WHERE year = ? AND week = ?`).run(w.year, w.week);
    const ins = db.prepare(`INSERT INTO labour_hours (year, week, employee_code, employee_name, department, regular, overtime, unpaid, date_range) VALUES (?,?,?,?,?,?,?,?,?)`);
    for (const r of unique.values()) ins.run(r.year, r.week, r.code, r.name, r.department, r.regular, r.overtime, r.unpaid, r.dateRange);
  })();

  const list = [...weeks.values()].sort((a, b) => a.year - b.year || a.week - b.week);
  logAudit(req, 'LABOUR_HOURS_UPLOAD', { targetType: 'labour', targetName: 'TA 100 hours',
    details: `${unique.size} employee-week row(s) for ${list.length} week(s): ${list.map(w => `${w.year} wk ${w.week}`).join(', ')}${replaced ? ` (${replaced} replaced)` : ''}${duplicates ? `; ${duplicates} repeated row(s) counted once` : ''}` });
  res.json({ weeks: list, rows: unique.size, duplicates, skipped, replaced });
});

// POST /api/labour/contractors  { rows: [{ year, week, date, agency, department, workers, totalHours }] }
router.post('/contractors', (req: Request, res: Response) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : null;
  if (!rows || rows.length === 0) { res.status(400).json({ error: 'No rows to upload.' }); return; }
  if (rows.length > 20000) { res.status(400).json({ error: 'Too many rows in one upload (20,000 at most).' }); return; }
  const clean: { year: number; week: number; date: string; agency: string; department: string; workers: number; totalHours: number }[] = [];
  let skipped = 0;
  for (const r of rows) {
    const year = int(r.year, 2000, 2100), week = int(r.week, 1, 53), totalHours = num(r.totalHours, 5000);
    if (!year || !week) { skipped++; continue; }
    if (!totalHours) continue; // days with no contractors
    clean.push({ year, week, date: String(r.date ?? '').trim().slice(0, 20), agency: String(r.agency ?? '').trim().slice(0, 80) || 'Contractor',
      department: String(r.department ?? '').trim().slice(0, 80), workers: num(r.workers, 1000), totalHours });
  }
  const weeks = new Map<string, WeekKey & { hours: number }>();
  for (const r of rows) {
    const year = int(r.year, 2000, 2100), week = int(r.week, 1, 53);
    if (year && week && !weeks.has(`${year}-${week}`)) weeks.set(`${year}-${week}`, { year, week, hours: 0 });
  }
  for (const r of clean) weeks.get(keyOf(r))!.hours += r.totalHours;
  if (!weeks.size) { res.status(400).json({ error: 'No row had a year and week number.' }); return; }

  db.transaction(() => {
    for (const w of weeks.values()) db.prepare(`DELETE FROM labour_contractors WHERE year = ? AND week = ?`).run(w.year, w.week);
    const ins = db.prepare(`INSERT INTO labour_contractors (year, week, work_date, agency, department, workers, total_hours) VALUES (?,?,?,?,?,?,?)`);
    for (const r of clean) ins.run(r.year, r.week, r.date, r.agency, r.department, r.workers, r.totalHours);
  })();

  const list = [...weeks.values()].sort((a, b) => a.year - b.year || a.week - b.week).map(w => ({ ...w, hours: r2(w.hours) }));
  logAudit(req, 'LABOUR_CONTRACTORS_UPLOAD', { targetType: 'labour', targetName: 'Contractor hours',
    details: `${list.length} week(s): ${list.map(w => `${w.year} wk ${w.week} (${w.hours} h)`).join(', ')}` });
  res.json({ weeks: list, skipped });
});

// PUT /api/labour/stems  { rows: [{ year, week, produced?, dumped? }] }
// "produced" is the total stems, which include the dumped stems. Either number can be sent on its own:
// a number that is left out keeps what was saved before, so total stems and dumped stems can be uploaded separately.
router.put('/stems', (req: Request, res: Response) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : null;
  if (!rows || rows.length === 0) { res.status(400).json({ error: 'No stems to save.' }); return; }
  const given = (v: unknown) => v !== undefined && v !== null && String(v).trim() !== '';
  const clean: { year: number; week: number; produced: number | null; dumped: number | null }[] = [];
  for (const r of rows) {
    const year = int(r.year, 2000, 2100), week = int(r.week, 1, 53);
    if (!year || !week) continue;
    const produced = given(r.produced) ? Math.round(num(r.produced, 100000000)) : null;
    const dumped = given(r.dumped) ? Math.round(num(r.dumped, 100000000)) : null;
    if (produced === null && dumped === null) continue;
    clean.push({ year, week, produced, dumped });
  }
  if (!clean.length) { res.status(400).json({ error: 'Each row needs a year, a week number (1 to 53) and the total stems or the dumped stems.' }); return; }
  const now = new Date().toISOString();
  db.transaction(() => {
    const up = db.prepare(`INSERT INTO labour_stems (year, week, produced, dumped, produced_set, dumped_set, updated_at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(year, week) DO UPDATE SET
        produced = CASE WHEN excluded.produced_set = 1 THEN excluded.produced ELSE labour_stems.produced END,
        produced_set = MAX(labour_stems.produced_set, excluded.produced_set),
        dumped = CASE WHEN excluded.dumped_set = 1 THEN excluded.dumped ELSE labour_stems.dumped END,
        dumped_set = MAX(labour_stems.dumped_set, excluded.dumped_set),
        updated_at = excluded.updated_at`);
    for (const r of clean) up.run(r.year, r.week, r.produced ?? 0, r.dumped ?? 0, r.produced === null ? 0 : 1, r.dumped === null ? 0 : 1, now);
  })();
  const what = clean.every(r => r.produced === null) ? 'Dumped stems' : clean.every(r => r.dumped === null) ? 'Total stems' : 'Stems';
  const c0 = clean[0];
  logAudit(req, 'LABOUR_STEMS_SAVE', { targetType: 'labour', targetName: what,
    details: clean.length === 1
      ? `${c0.year} wk ${c0.week}:${c0.produced !== null ? ` ${c0.produced.toLocaleString('en-CA')} total` : ''}${c0.dumped !== null ? ` ${c0.dumped.toLocaleString('en-CA')} dumped` : ''}`
      : `${clean.length} weeks saved` });
  res.json({ saved: clean.length });
});

// ── Reports ────────────────────────────────────────────────────────────────

interface Summary {
  year: number; week: number; dateRange: string | null;
  headcount: number; regular: number; overtime: number; unpaid: number; worked: number; otRatio: number;
  contractorHours: number; contractorWorkers: number; produced: number | null; dumped: number | null;
  amber: number; red: number; deptsOverLimit: number;
  hasHours: boolean; hasContractors: boolean; hasStems: boolean; hasDumped: boolean;
}

function summaries(where = '', params: unknown[] = []): Summary[] {
  const hours = db.prepare(`SELECT year, week, MAX(date_range) AS dr,
      SUM(CASE WHEN regular + overtime > 0 THEN 1 ELSE 0 END) AS hc,
      SUM(regular) AS reg, SUM(overtime) AS ot, SUM(unpaid) AS unp,
      SUM(CASE WHEN regular + overtime >= ? THEN 1 ELSE 0 END) AS red,
      SUM(CASE WHEN regular + overtime < ? AND overtime >= ? THEN 1 ELSE 0 END) AS amber
    FROM labour_hours ${where} GROUP BY year, week`).all(LABOUR_WORKED_RED_HOURS, LABOUR_WORKED_RED_HOURS, LABOUR_OT_AMBER_HOURS, ...params) as
    { year: number; week: number; dr: string | null; hc: number; reg: number; ot: number; unp: number; red: number; amber: number }[];
  const depts = db.prepare(`SELECT year, week, department, SUM(regular) AS reg, SUM(overtime) AS ot FROM labour_hours ${where} GROUP BY year, week, department`).all(...params) as
    { year: number; week: number; department: string; reg: number; ot: number }[];
  // Contractor headcount for the week = the average number of contract workers on the days they worked (all agencies together).
  const contr = db.prepare(`SELECT year, week, SUM(h) AS h, AVG(w) AS w FROM (
      SELECT year, week, COALESCE(NULLIF(work_date, ''), CAST(id AS TEXT)) AS d, SUM(total_hours) AS h, SUM(workers) AS w
      FROM labour_contractors ${where} GROUP BY year, week, d
    ) GROUP BY year, week`).all(...params) as { year: number; week: number; h: number; w: number }[];
  const stems = db.prepare(`SELECT year, week, produced, dumped, produced_set AS ps, dumped_set AS ds FROM labour_stems ${where}`).all(...params) as { year: number; week: number; produced: number; dumped: number; ps: number; ds: number }[];

  const map = new Map<string, Summary>();
  const get = (k: WeekKey) => {
    let s = map.get(keyOf(k));
    if (!s) {
      s = { year: k.year, week: k.week, dateRange: null, headcount: 0, regular: 0, overtime: 0, unpaid: 0, worked: 0, otRatio: 0, contractorHours: 0, contractorWorkers: 0,
        produced: null, dumped: null, amber: 0, red: 0, deptsOverLimit: 0, hasHours: false, hasContractors: false, hasStems: false, hasDumped: false };
      map.set(keyOf(k), s);
    }
    return s;
  };
  for (const h of hours) {
    const s = get(h); s.hasHours = true; s.dateRange = h.dr; s.headcount = h.hc; s.regular = r2(h.reg); s.overtime = r2(h.ot); s.unpaid = r2(h.unp);
    s.worked = r2(h.reg + h.ot); s.otRatio = s.worked ? s.overtime / s.worked : 0; s.red = h.red; s.amber = h.amber;
  }
  for (const d of depts) { const w = d.reg + d.ot; if (w > 0 && d.ot / w > LABOUR_OT_RATIO_LIMIT) get(d).deptsOverLimit++; }
  for (const c of contr) { const s = get(c); s.hasContractors = true; s.contractorHours = r2(c.h); s.contractorWorkers = Math.round((c.w || 0) * 10) / 10; }
  for (const t of stems) {
    const s = get(t);
    if (t.ps) { s.hasStems = true; s.produced = t.produced; }
    if (t.ds) { s.hasDumped = true; s.dumped = t.dumped; }
  }
  return [...map.values()].sort((a, b) => b.year - a.year || b.week - a.week);
}

// GET /api/labour/weeks  (newest first)
router.get('/weeks', (_req: Request, res: Response) => {
  res.json({ limits: LIMITS, weeks: summaries() });
});

// GET /api/labour/week/:year/:week
router.get('/week/:year/:week', (req: Request, res: Response) => {
  const year = int(req.params.year, 2000, 2100), week = int(req.params.week, 1, 53);
  if (!year || !week) { res.status(400).json({ error: 'Invalid week.' }); return; }
  const summary = summaries('WHERE year = ? AND week = ?', [year, week])[0] || null;
  const prevKey = week > 1 ? [year, week - 1] : [year - 1, 52];
  const previous = summaries('WHERE year = ? AND week = ?', prevKey)[0] || null;
  const lastYear = summaries('WHERE year = ? AND week = ?', [year - 1, week])[0] || null;

  const employees = (db.prepare(`SELECT employee_code AS code, employee_name AS name, department, regular, overtime, unpaid FROM labour_hours WHERE year = ? AND week = ?`).all(year, week) as
    { code: string; name: string; department: string; regular: number; overtime: number; unpaid: number }[])
    .map(e => { const worked = r2(e.regular + e.overtime); return { ...e, worked, otRatio: worked ? e.overtime / worked : 0, level: level(worked, e.overtime) }; })
    .sort((a, b) => ({ red: 0, amber: 1, ok: 2 }[a.level] - { red: 0, amber: 1, ok: 2 }[b.level]) || b.overtime - a.overtime || b.worked - a.worked);

  const deptMap = new Map<string, { department: string; headcount: number; regular: number; overtime: number; worked: number; otRatio: number; overLimit: boolean }>();
  for (const e of employees) {
    const d = deptMap.get(e.department || 'Unassigned') || { department: e.department || 'Unassigned', headcount: 0, regular: 0, overtime: 0, worked: 0, otRatio: 0, overLimit: false };
    if (e.worked > 0) d.headcount++;
    d.regular += e.regular; d.overtime += e.overtime; d.worked += e.worked; deptMap.set(d.department, d);
  }
  const departments = [...deptMap.values()].map(d => ({ ...d, regular: r2(d.regular), overtime: r2(d.overtime), worked: r2(d.worked),
    otRatio: d.worked ? d.overtime / d.worked : 0, overLimit: d.worked > 0 && d.overtime / d.worked > LABOUR_OT_RATIO_LIMIT })).sort((a, b) => b.otRatio - a.otRatio);

  const contractors = (db.prepare(`SELECT agency, department, SUM(total_hours) AS hours, COUNT(*) AS days, MAX(workers) AS maxWorkers FROM labour_contractors WHERE year = ? AND week = ? GROUP BY agency, department ORDER BY hours DESC`).all(year, week) as
    { agency: string; department: string; hours: number; days: number; maxWorkers: number }[]).map(c => ({ ...c, hours: r2(c.hours) }));
  const notes = db.prepare(`SELECT id, employee_code AS code, note, created_at AS createdAt, created_by_name AS createdBy FROM labour_notes WHERE year = ? AND week = ? ORDER BY created_at`).all(year, week);

  res.json({ limits: LIMITS, summary, previous, lastYear, departments, employees, contractors, notes });
});

// DELETE /api/labour/week/:year/:week?part=hours|contractors|stems|all
router.delete('/week/:year/:week', (req: Request, res: Response) => {
  const year = int(req.params.year, 2000, 2100), week = int(req.params.week, 1, 53);
  const part = String(req.query.part || 'all');
  if (!year || !week || !['hours', 'contractors', 'stems', 'dumped', 'all'].includes(part)) { res.status(400).json({ error: 'Invalid request.' }); return; }
  db.transaction(() => {
    if (part === 'hours' || part === 'all') db.prepare(`DELETE FROM labour_hours WHERE year = ? AND week = ?`).run(year, week);
    if (part === 'contractors' || part === 'all') db.prepare(`DELETE FROM labour_contractors WHERE year = ? AND week = ?`).run(year, week);
    if (part === 'stems' || part === 'all') db.prepare(`DELETE FROM labour_stems WHERE year = ? AND week = ?`).run(year, week);
    if (part === 'dumped') db.prepare(`UPDATE labour_stems SET dumped = 0, dumped_set = 0 WHERE year = ? AND week = ?`).run(year, week);
    if (part === 'all') db.prepare(`DELETE FROM labour_notes WHERE year = ? AND week = ?`).run(year, week);
  })();
  logAudit(req, 'LABOUR_WEEK_DELETE', { targetType: 'labour', targetName: `${year} week ${week}`, details: part === 'all' ? 'All data for the week removed' : `${part} removed` });
  res.json({ ok: true });
});

// ── Notes on flagged employees ─────────────────────────────────────────────

router.post('/notes', (req: Request, res: Response) => {
  const year = int(req.body?.year, 2000, 2100), week = int(req.body?.week, 1, 53), code = normCode(req.body?.code);
  const note = String(req.body?.note ?? '').trim().slice(0, 500);
  if (!year || !week || !code || !note) { res.status(400).json({ error: 'A note needs the week, the employee and some text.' }); return; }
  const id = crypto.randomUUID(), name = who(req), createdAt = new Date().toISOString();
  db.prepare(`INSERT INTO labour_notes (id, year, week, employee_code, note, created_at, created_by_name) VALUES (?,?,?,?,?,?,?)`).run(id, year, week, code, note, createdAt, name);
  const emp = db.prepare(`SELECT employee_name AS n FROM labour_hours WHERE year = ? AND week = ? AND employee_code = ?`).get(year, week, code) as { n?: string } | undefined;
  logAudit(req, 'LABOUR_NOTE', { targetType: 'labour', targetName: emp?.n || `Employee ${code}`, details: `${year} wk ${week}: ${note}` });
  res.status(201).json({ id, code, note, createdAt, createdBy: name });
});

router.delete('/notes/:id', (req: Request, res: Response) => {
  const n = db.prepare(`SELECT year, week, employee_code AS code FROM labour_notes WHERE id = ?`).get(req.params.id) as { year: number; week: number; code: string } | undefined;
  if (!n) { res.status(404).json({ error: 'Note not found.' }); return; }
  db.prepare(`DELETE FROM labour_notes WHERE id = ?`).run(req.params.id);
  logAudit(req, 'LABOUR_NOTE_DELETE', { targetType: 'labour', targetName: `Employee ${n.code}`, details: `${n.year} wk ${n.week}` });
  res.json({ ok: true });
});

export default router;
