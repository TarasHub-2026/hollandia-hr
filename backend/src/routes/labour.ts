import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { db } from '../db/database';
import { requireAuth, requireAdmin, getAuth, signKioskToken, verifyKioskToken, verifyPin } from '../middleware/security';
import { logAudit } from '../middleware/audit';
import { LABOUR_OT_RATIO_LIMIT, LABOUR_OT_AMBER_HOURS, LABOUR_WORKED_RED_HOURS } from '../data/policy';
import { PRIMARY_ADMIN_ID } from './adminAccess';
import { resolvePermissions } from '../services/adminPermissions';
import { isoYear, leaveWeeks } from '../services/labourLeave';
import type { LeaveRow } from '../services/labourLeave';
import { DEPARTMENTS, DEPARTMENT_LABELS } from '../types/index';
import type { Department } from '../types/index';

const TZ = 'America/Vancouver';
const todayInBC = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });
function isoWeekParts(isoDate: string): { year: number; week: number } {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + 4 - (dt.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((dt.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return { year: dt.getUTCFullYear(), week };
}
const VALID_SWITCH_DEPTS = new Set<string>([...DEPARTMENTS, 'LOGISTICS']);
const isValidDept = (v: unknown): v is Department => typeof v === 'string' && VALID_SWITCH_DEPTS.has(v);
const deptName = (d: string) => DEPARTMENT_LABELS[d as Department] || d;
const minutesBetween = (a: string, b: string) => Math.max(0, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60000));

interface SwitchDbRow {
  id: string; employee_id: string; from_department: string; to_department: string;
  switched_at: string; ended_at: string | null; work_date: string; year: number; week: number;
  source: string; note: string | null;
}
function formatSwitch(r: SwitchDbRow, today: string, nowIso: string) {
  const isOpen = !r.ended_at && r.work_date === today;
  const durationMinutes = r.ended_at ? minutesBetween(r.switched_at, r.ended_at) : isOpen ? minutesBetween(r.switched_at, nowIso) : null;
  return {
    id: r.id,
    employeeId: r.employee_id,
    fromDepartment: r.from_department,
    fromDepartmentLabel: deptName(r.from_department),
    toDepartment: r.to_department,
    toDepartmentLabel: deptName(r.to_department),
    switchedAt: r.switched_at,
    endedAt: r.ended_at,
    workDate: r.work_date,
    year: r.year,
    week: r.week,
    source: r.source === 'KIOSK' ? 'KIOSK' : r.source === 'QR' ? 'QR' : 'MANUAL',
    note: r.note,
    active: isOpen,
    durationMinutes,
  };
}

/**
 * Labour Time Efficiency: each week HR uploads the TA 100 hours and the contractor hours and enters the stems
 * produced and dumped. The app works out stems per labour hour and the overtime and fatigue audit.
 * Uploading a week again replaces that week, so a week can never be counted twice.
 * Access is controlled per administrator via Admin Access (the 'labour' permission area: none / view / edit).
 */
const router = Router();

// ── Employee self-service: Department Switches (QR code or manual) ─────────

// GET /api/labour/my-switches
router.get('/my-switches', requireAuth, (req: Request, res: Response) => {
  const auth = getAuth(req);
  if (!auth) { res.status(401).json({ error: 'Not signed in' }); return; }
  const emp = db.prepare(`SELECT id, name, department, role FROM employees WHERE id = ?`).get(auth.id) as { id: string; name: string; department: string; role: string } | undefined;
  if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }

  const today = todayInBC();
  const nowIso = new Date().toISOString();
  const rows = db.prepare(`SELECT * FROM labour_dept_switches WHERE employee_id = ? ORDER BY switched_at DESC LIMIT 40`).all(auth.id) as SwitchDbRow[];
  const formatted = rows.map(r => formatSwitch(r, today, nowIso));
  const todaySwitches = formatted.filter(r => r.workDate === today);
  const activeSwitch = todaySwitches.find(r => r.active) || null;
  const currentDepartment = activeSwitch ? activeSwitch.toDepartment : emp.department;

  res.json({
    today,
    homeDepartment: emp.department,
    homeDepartmentLabel: deptName(emp.department),
    currentDepartment,
    currentDepartmentLabel: deptName(currentDepartment),
    activeSwitch,
    todaySwitches,
    recentSwitches: formatted,
  });
});

// POST /api/labour/my-switches  { toDepartment, source?: 'QR' | 'MANUAL', note?: string }
router.post('/my-switches', requireAuth, (req: Request, res: Response) => {
  const auth = getAuth(req);
  if (!auth) { res.status(401).json({ error: 'Not signed in' }); return; }
  if (auth.role === 'ADMIN') { res.status(403).json({ error: 'Department switch check-in is for employee accounts.' }); return; }
  const emp = db.prepare(`SELECT id, name, department FROM employees WHERE id = ?`).get(auth.id) as { id: string; name: string; department: string } | undefined;
  if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }

  const toDepartment = req.body?.toDepartment;
  if (!isValidDept(toDepartment)) { res.status(400).json({ error: 'Choose a valid department.' }); return; }
  const source = req.body?.source === 'QR' ? 'QR' : 'MANUAL';
  const note = String(req.body?.note ?? '').trim().slice(0, 200) || null;

  const today = todayInBC();
  const nowIso = new Date().toISOString();
  const { year, week } = isoWeekParts(today);

  const open = db.prepare(`SELECT * FROM labour_dept_switches WHERE employee_id = ? AND work_date = ? AND ended_at IS NULL ORDER BY switched_at DESC LIMIT 1`).get(auth.id, today) as SwitchDbRow | undefined;
  const fromDepartment = open ? open.to_department : emp.department;

  if (fromDepartment === toDepartment) {
    res.status(400).json({ error: `You are already working in ${deptName(toDepartment)}.` });
    return;
  }

  // Returning to home department closes the away stint and records the return timestamp (ended_at = now so no open away stint remains).
  const returningHome = toDepartment === emp.department;
  const id = crypto.randomUUID();
  db.transaction(() => {
    if (open) {
      db.prepare(`UPDATE labour_dept_switches SET ended_at = ? WHERE id = ?`).run(nowIso, open.id);
    }
    db.prepare(`INSERT INTO labour_dept_switches (id, employee_id, from_department, to_department, switched_at, ended_at, work_date, year, week, source, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, auth.id, fromDepartment, toDepartment, nowIso, returningHome ? nowIso : null, today, year, week, source, note);
  })();

  logAudit(req, 'LABOUR_DEPT_SWITCH', {
    targetType: 'labour',
    targetId: id,
    targetName: emp.name,
    details: `${deptName(fromDepartment)} → ${deptName(toDepartment)} (${source})${note ? ` · ${note}` : ''}`,
  });

  const saved = db.prepare(`SELECT * FROM labour_dept_switches WHERE id = ?`).get(id) as SwitchDbRow;
  res.status(201).json({
    ok: true,
    item: formatSwitch(saved, today, nowIso),
    currentDepartment: toDepartment,
    currentDepartmentLabel: deptName(toDepartment),
    returningHome,
  });
});

// POST /api/labour/my-switches/end  (closes any open department switch when ending shift)
router.post('/my-switches/end', requireAuth, (req: Request, res: Response) => {
  const auth = getAuth(req);
  if (!auth) { res.status(401).json({ error: 'Not signed in' }); return; }
  const today = todayInBC();
  const nowIso = new Date().toISOString();
  const open = db.prepare(`SELECT * FROM labour_dept_switches WHERE employee_id = ? AND work_date = ? AND ended_at IS NULL ORDER BY switched_at DESC LIMIT 1`).get(auth.id, today) as SwitchDbRow | undefined;
  if (!open) { res.json({ ok: true, ended: false }); return; }
  db.prepare(`UPDATE labour_dept_switches SET ended_at = ? WHERE id = ?`).run(nowIso, open.id);
  const emp = db.prepare(`SELECT name FROM employees WHERE id = ?`).get(auth.id) as { name?: string } | undefined;
  logAudit(req, 'LABOUR_DEPT_SWITCH_END', {
    targetType: 'labour',
    targetId: open.id,
    targetName: emp?.name || auth.id,
    details: `Ended stint in ${deptName(open.to_department)} (${minutesBetween(open.switched_at, nowIso)} min)`,
  });
  res.json({ ok: true, ended: true, durationMinutes: minutesBetween(open.switched_at, nowIso) });
});

// ── Employee self-service: Personal Badge QR ───────────────────────────────

function ensureBadgeToken(employeeId: string): string {
  const row = db.prepare(`SELECT badge_token FROM employees WHERE id = ?`).get(employeeId) as { badge_token: string | null } | undefined;
  if (row?.badge_token) return row.badge_token;
  const tok = crypto.randomBytes(12).toString('base64url');
  db.prepare(`UPDATE employees SET badge_token = ? WHERE id = ?`).run(tok, employeeId);
  return tok;
}

// GET /api/labour/my-badge
router.get('/my-badge', requireAuth, (req: Request, res: Response) => {
  const auth = getAuth(req);
  if (!auth) { res.status(401).json({ error: 'Not signed in' }); return; }
  const emp = db.prepare(`SELECT id, name, employee_number, department, photo, role FROM employees WHERE id = ?`).get(auth.id) as
    { id: string; name: string; employee_number: string | null; department: string; photo: string | null; role: string } | undefined;
  if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }
  const badgeToken = ensureBadgeToken(emp.id);
  res.json({
    employeeId: emp.id,
    name: emp.name,
    employeeNumber: emp.employee_number || '',
    department: emp.department,
    departmentLabel: deptName(emp.department),
    photo: emp.photo || null,
    badgeToken,
    badgeCode: `HHR:BADGE:${badgeToken}`,
  });
});

// ── Department Kiosk endpoints (scoped X-Kiosk-Token only, no HR access) ───

function readKioskAuth(req: Request): { department: Department } | null {
  const raw = String(req.headers['x-kiosk-token'] || req.query.kioskToken || '').trim();
  if (!raw) return null;
  const v = verifyKioskToken(raw);
  if (!v || !isValidDept(v.department)) return null;
  return { department: v.department };
}

// GET /api/labour/kiosk/info
router.get('/kiosk/info', (req: Request, res: Response) => {
  const kiosk = readKioskAuth(req);
  if (!kiosk) { res.status(401).json({ error: 'Kiosk token is missing or expired. Ask HR to launch this kiosk again.' }); return; }
  const today = todayInBC();
  const nowIso = new Date().toISOString();
  const recentRows = db.prepare(`
    SELECT s.*, e.name AS employee_name, e.employee_number, e.department AS home_department
    FROM labour_dept_switches s
    JOIN employees e ON e.id = s.employee_id
    WHERE s.work_date = ? AND (s.to_department = ? OR s.from_department = ?)
    ORDER BY s.switched_at DESC
    LIMIT 12
  `).all(today, kiosk.department, kiosk.department) as (SwitchDbRow & { employee_name: string; employee_number: string | null; home_department: string })[];
  const activeCount = (db.prepare(`SELECT COUNT(*) AS c FROM labour_dept_switches WHERE work_date = ? AND to_department = ? AND ended_at IS NULL`).get(today, kiosk.department) as { c: number }).c;

  res.json({
    today,
    department: kiosk.department,
    departmentLabel: deptName(kiosk.department),
    activeCount,
    recentScans: recentRows.map(r => ({
      ...formatSwitch(r, today, nowIso),
      employeeName: r.employee_name,
      employeeNumber: r.employee_number || '',
      homeDepartmentLabel: deptName(r.home_department),
    })),
  });
});

// POST /api/labour/kiosk/scan  { badgeCode?, identifier?, pin?, action?: 'SWITCH' | 'END_SHIFT' }
router.post('/kiosk/scan', (req: Request, res: Response) => {
  const kiosk = readKioskAuth(req);
  if (!kiosk) { res.status(401).json({ error: 'Kiosk token is missing or expired. Ask HR to launch this kiosk again.' }); return; }

  const badgeRaw = String(req.body?.badgeCode ?? '').trim();
  const identifier = String(req.body?.identifier ?? '').trim();
  const pin = String(req.body?.pin ?? '').trim();
  const action = req.body?.action === 'END_SHIFT' ? 'END_SHIFT' : 'SWITCH';

  type EmpRow = { id: string; name: string; employee_number: string | null; department: string; photo: string | null; pin: string | null; active: number | null };
  let emp: EmpRow | undefined;

  if (badgeRaw) {
    const token = badgeRaw.startsWith('HHR:BADGE:') ? badgeRaw.slice('HHR:BADGE:'.length).trim() : badgeRaw;
    if (!token) { res.status(400).json({ error: 'Invalid badge QR code.' }); return; }
    emp = db.prepare(`SELECT id, name, employee_number, department, photo, pin, active FROM employees WHERE badge_token = ? AND role != 'ADMIN'`).get(token) as EmpRow | undefined;
    if (!emp) { res.status(404).json({ error: 'Badge QR not recognized. Ask HR to check your badge.' }); return; }
  } else if (identifier && pin) {
    const normId = normCode(identifier);
    emp = db.prepare(`SELECT id, name, employee_number, department, photo, pin, active FROM employees
      WHERE role != 'ADMIN' AND (LOWER(TRIM(employee_number)) = LOWER(?) OR LTRIM(TRIM(employee_number), '0') = ? OR LOWER(TRIM(name)) = LOWER(?))
      LIMIT 1`).get(identifier, normId, identifier) as EmpRow | undefined;
    if (!emp || !verifyPin(emp.pin, pin)) {
      res.status(401).json({ error: 'Employee number or PIN did not match.' });
      return;
    }
  } else {
    res.status(400).json({ error: 'Scan your badge QR code or enter your Employee # and PIN.' });
    return;
  }

  if (emp.active === 0) {
    res.status(403).json({ error: 'This employee account is inactive.' });
    return;
  }

  const today = todayInBC();
  const nowIso = new Date().toISOString();
  const { year, week } = isoWeekParts(today);
  const open = db.prepare(`SELECT * FROM labour_dept_switches WHERE employee_id = ? AND work_date = ? AND ended_at IS NULL ORDER BY switched_at DESC LIMIT 1`).get(emp.id, today) as SwitchDbRow | undefined;

  if (action === 'END_SHIFT') {
    if (!open) {
      res.json({
        ok: true, action: 'END_SHIFT', ended: false,
        employeeName: emp.name, employeeNumber: emp.employee_number || '', photo: emp.photo || null,
        message: `${emp.name} has no active department switch to end.`,
      });
      return;
    }
    db.prepare(`UPDATE labour_dept_switches SET ended_at = ? WHERE id = ?`).run(nowIso, open.id);
    const dur = minutesBetween(open.switched_at, nowIso);
    logAudit(null, 'LABOUR_DEPT_SWITCH_END', {
      targetType: 'labour', targetId: open.id, targetName: emp.name,
      details: `Kiosk (${deptName(kiosk.department)}): ended stint in ${deptName(open.to_department)} (${dur} min)`,
    });
    res.json({
      ok: true, action: 'END_SHIFT', ended: true, durationMinutes: dur,
      employeeName: emp.name, employeeNumber: emp.employee_number || '', photo: emp.photo || null,
      fromDepartmentLabel: deptName(open.to_department), toDepartmentLabel: deptName(emp.department),
      message: `Ended shift in ${deptName(open.to_department)} (${dur} min recorded).`,
    });
    return;
  }

  // 10-second duplicate-scan cooldown so holding the badge up doesn't trigger an error
  const lastScan = db.prepare(`SELECT * FROM labour_dept_switches WHERE employee_id = ? AND work_date = ? ORDER BY switched_at DESC LIMIT 1`).get(emp.id, today) as SwitchDbRow | undefined;
  if (lastScan && lastScan.to_department === kiosk.department && (Date.now() - new Date(lastScan.switched_at).getTime()) < 10000) {
    res.json({
      ok: true, duplicate: true,
      employeeName: emp.name, employeeNumber: emp.employee_number || '', photo: emp.photo || null,
      fromDepartmentLabel: deptName(lastScan.from_department),
      toDepartmentLabel: deptName(lastScan.to_department),
      returningHome: lastScan.to_department === emp.department,
      switchedAt: lastScan.switched_at,
    });
    return;
  }

  const fromDepartment = open ? open.to_department : emp.department;
  if (fromDepartment === kiosk.department) {
    res.status(409).json({
      error: `${emp.name} is already working in ${deptName(kiosk.department)}.`,
      employeeName: emp.name,
      photo: emp.photo || null,
    });
    return;
  }

  const returningHome = kiosk.department === emp.department;
  const id = crypto.randomUUID();
  db.transaction(() => {
    if (open) db.prepare(`UPDATE labour_dept_switches SET ended_at = ? WHERE id = ?`).run(nowIso, open.id);
    db.prepare(`INSERT INTO labour_dept_switches (id, employee_id, from_department, to_department, switched_at, ended_at, work_date, year, week, source, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'KIOSK', NULL)`)
      .run(id, emp!.id, fromDepartment, kiosk.department, nowIso, returningHome ? nowIso : null, today, year, week);
  })();

  logAudit(null, 'LABOUR_DEPT_SWITCH', {
    targetType: 'labour',
    targetId: id,
    targetName: emp.name,
    details: `${deptName(fromDepartment)} → ${deptName(kiosk.department)} (KIOSK)`,
  });

  res.status(201).json({
    ok: true,
    duplicate: false,
    id,
    employeeName: emp.name,
    employeeNumber: emp.employee_number || '',
    photo: emp.photo || null,
    fromDepartment,
    fromDepartmentLabel: deptName(fromDepartment),
    toDepartment: kiosk.department,
    toDepartmentLabel: deptName(kiosk.department),
    returningHome,
    switchedAt: nowIso,
  });
});

router.use(requireAuth, requireAdmin, (req: Request, res: Response, next) => {
  const id = getAuth(req)?.id;
  const row = id ? (db.prepare(`SELECT id, role, email, admin_permissions FROM employees WHERE id = ?`).get(id) as { id: string; role: string; email: string | null; admin_permissions: string | null } | undefined) : undefined;
  if (!row || row.role !== 'ADMIN') { res.status(403).json({ error: 'Labour Efficiency is only available to authorized administrators.' }); return; }
  const perms = resolvePermissions(row.admin_permissions, { primary: row.id === PRIMARY_ADMIN_ID, email: row.email });
  const isRead = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS';
  const ok = isRead ? perms.labour !== 'none' : perms.labour === 'edit';
  if (!ok) { res.status(403).json({ error: isRead ? 'You do not have access to Labour Efficiency.' : 'Your access to Labour Efficiency is view-only.' }); return; }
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

/**
 * The Employee Roster is the valid source of who an employee is and which department they belong to.
 * TA 100 codes are matched to the roster by employee number (leading zeros ignored), or by a match HR made by hand.
 */
interface RosterEntry { id: string; name: string; number: string; department: string; active: boolean; hireDate: string | null }
function rosterIndex(): { byCode: Map<string, RosterEntry>; all: RosterEntry[]; manual: Map<string, string> } {
  const rows = db.prepare(`SELECT id, name, employee_number AS num, department, active, hire_date AS hire FROM employees WHERE role != 'ADMIN'`).all() as
    { id: string; name: string; num: string | null; department: string; active: number | null; hire: string | null }[];
  const all: RosterEntry[] = rows.map(r => ({ id: r.id, name: r.name, number: r.num ? String(r.num) : '', department: DEPARTMENT_LABELS[r.department as Department] || r.department || 'Unassigned', active: r.active !== 0, hireDate: r.hire }));
  const byId = new Map(all.map(e => [e.id, e]));
  const byCode = new Map<string, RosterEntry>();
  for (const e of all) if (e.number) byCode.set(normCode(e.number), e);
  const manual = new Map<string, string>();
  for (const m of db.prepare(`SELECT code, employee_id AS id FROM labour_code_map`).all() as { code: string; id: string }[]) {
    const e = byId.get(m.id); if (e) { byCode.set(m.code, e); manual.set(m.code, m.id); }
  }
  return { byCode, all, manual };
}
const sameDept = (a: string, b: string) => a.toLowerCase().replace(/[^a-z]/g, '') === b.toLowerCase().replace(/[^a-z]/g, '');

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
  // Departments come from the roster; codes not on the roster keep the TA 100 department.
  const roster = rosterIndex().byCode;
  const deptAgg = new Map<string, { year: number; week: number; reg: number; ot: number }>();
  for (const r of db.prepare(`SELECT year, week, employee_code AS code, department, regular AS reg, overtime AS ot FROM labour_hours ${where}`).all(...params) as
    { year: number; week: number; code: string; department: string; reg: number; ot: number }[]) {
    const dept = roster.get(r.code)?.department || r.department || 'Unassigned';
    const k = `${r.year}-${r.week}-${dept}`;
    const a = deptAgg.get(k) || { year: r.year, week: r.week, reg: 0, ot: 0 }; a.reg += r.reg; a.ot += r.ot; deptAgg.set(k, a);
  }
  const depts = [...deptAgg.values()];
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

  const roster = rosterIndex().byCode;
  const employees = (db.prepare(`SELECT employee_code AS code, employee_name AS name, department, regular, overtime, unpaid FROM labour_hours WHERE year = ? AND week = ?`).all(year, week) as
    { code: string; name: string; department: string; regular: number; overtime: number; unpaid: number }[])
    .map(e => {
      const worked = r2(e.regular + e.overtime), m = roster.get(e.code);
      // Name and department from the roster; the TA 100 values are kept for the roster check.
      return { ...e, name: m?.name || e.name, department: m?.department || e.department, taName: e.name, taDepartment: e.department, onRoster: !!m,
        worked, otRatio: worked ? e.overtime / worked : 0, level: level(worked, e.overtime) };
    })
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

// ── Roster check: TA 100 employees cross-checked with the Employee Roster ──

/** "11/23/2026 - 11/29/2026" → ISO start and end dates. */
function weekDates(dr: string | null): { start: string; end: string } | null {
  const m = (dr || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{4})\s*-\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!m) return null;
  const iso = (mo: string, d: string, y: string) => `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
  return { start: iso(m[1], m[2], m[3]), end: iso(m[4], m[5], m[6]) };
}

// GET /api/labour/roster-check?year=2026&week=48   (week defaults to the latest week with TA 100 hours)
router.get('/roster-check', (req: Request, res: Response) => {
  const { byCode, all, manual } = rosterIndex();
  let year = int(req.query.year, 2000, 2100), week = int(req.query.week, 1, 53);
  if (!year || !week) {
    const last = db.prepare(`SELECT year, week FROM labour_hours ORDER BY year DESC, week DESC LIMIT 1`).get() as { year: number; week: number } | undefined;
    year = last?.year ?? null; week = last?.week ?? null;
  }

  // Every TA 100 code across all uploaded weeks, with its most recent name and department.
  const rows = db.prepare(`SELECT year, week, employee_code AS code, employee_name AS name, department, regular + overtime AS worked FROM labour_hours ORDER BY year, week`).all() as
    { year: number; week: number; code: string; name: string; department: string; worked: number }[];
  const codes = new Map<string, { code: string; name: string; department: string; departments: Set<string>; weeks: number; hours: number; lastYear: number; lastWeek: number }>();
  for (const r of rows) {
    const c = codes.get(r.code) || { code: r.code, name: r.name, department: r.department, departments: new Set<string>(), weeks: 0, hours: 0, lastYear: r.year, lastWeek: r.week };
    c.name = r.name || c.name; c.department = r.department || c.department; if (r.department) c.departments.add(r.department);
    c.weeks++; c.hours += r.worked; c.lastYear = r.year; c.lastWeek = r.week; codes.set(r.code, c);
  }
  const unmatched: unknown[] = [], deptConflicts: unknown[] = [], matched: { code: string; employeeId: string }[] = [];
  for (const c of codes.values()) {
    const e = byCode.get(c.code);
    if (!e) { unmatched.push({ code: c.code, taName: c.name, taDepartment: c.department, weeks: c.weeks, hours: r2(c.hours), last: { year: c.lastYear, week: c.lastWeek } }); continue; }
    matched.push({ code: c.code, employeeId: e.id });
    if (c.department && !sameDept(c.department, e.department)) {
      deptConflicts.push({ code: c.code, employeeId: e.id, name: e.name, taName: c.name, rosterDepartment: e.department, taDepartment: c.department,
        taDepartments: [...c.departments], manual: manual.has(c.code), last: { year: c.lastYear, week: c.lastWeek } });
    }
  }

  // The chosen week: roster employees with no TA 100 hours, and inactive roster employees who were paid.
  let weekInfo: unknown = null;
  if (year && week) {
    const wk = rows.filter(r => r.year === year && r.week === week);
    const dates = weekDates((db.prepare(`SELECT MAX(date_range) AS dr FROM labour_hours WHERE year = ? AND week = ?`).get(year, week) as { dr: string | null }).dr);
    const workedBy = new Map<string, number>();
    for (const r of wk) { const e = byCode.get(r.code); if (e) workedBy.set(e.id, (workedBy.get(e.id) || 0) + r.worked); }
    const onLeave = new Map<string, { start: string; end: string; category: string | null }>();
    if (dates) {
      for (const l of db.prepare(`SELECT employee_id AS id, substr(start_date, 1, 10) AS s, substr(COALESCE(adjusted_end_date, end_date), 1, 10) AS e, purpose FROM leave_requests
          WHERE status = 'APPROVED' AND substr(start_date, 1, 10) <= ? AND substr(COALESCE(adjusted_end_date, end_date), 1, 10) >= ?`).all(dates.end, dates.start) as { id: string; s: string; e: string; purpose: string | null }[]) {
        onLeave.set(l.id, { start: l.s, end: l.e, category: (l.purpose || '').match(/^\[([^\]]+)\]/)?.[1] || null });
      }
    }
    const missing = all.filter(e => e.active && !(workedBy.get(e.id)! > 0)).map(e => {
      const leave = onLeave.get(e.id);
      const hiredLater = !!(dates && e.hireDate && e.hireDate.slice(0, 10) > dates.end);
      const reason = leave ? 'ON_LEAVE' : hiredLater ? 'HIRED_LATER' : workedBy.has(e.id) ? 'ZERO_HOURS' : 'NO_HOURS';
      return { employeeId: e.id, name: e.name, number: e.number, department: e.department, reason, leave: leave || null };
    }).sort((a, b) => (a.reason === 'NO_HOURS' ? 0 : a.reason === 'ZERO_HOURS' ? 1 : 2) - (b.reason === 'NO_HOURS' ? 0 : b.reason === 'ZERO_HOURS' ? 1 : 2) || a.department.localeCompare(b.department) || a.name.localeCompare(b.name));
    const inactivePaid = all.filter(e => !e.active && (workedBy.get(e.id) || 0) > 0).map(e => ({ employeeId: e.id, name: e.name, number: e.number, department: e.department, hours: r2(workedBy.get(e.id) || 0) }));
    const unmatchedThisWeek = wk.filter(r => !byCode.has(r.code)).length;
    weekInfo = { year, week, dates, taEmployees: wk.length, onRoster: wk.length - unmatchedThisWeek, unmatched: unmatchedThisWeek, missing, inactivePaid };
  }

  res.json({
    rosterSize: all.filter(e => e.active).length,
    codes: codes.size, matched: matched.length,
    unmatched, deptConflicts,
    manual: [...manual.entries()].map(([code, id]) => ({ code, employeeId: id, name: all.find(e => e.id === id)?.name || '', taName: codes.get(code)?.name || '' })),
    week: weekInfo,
    roster: all.map(e => ({ id: e.id, name: e.name, number: e.number, department: e.department, active: e.active })).sort((a, b) => a.name.localeCompare(b.name)),
  });
});

// POST /api/labour/code-map  { code, employeeId }  — match a TA 100 code to a roster employee
router.post('/code-map', (req: Request, res: Response) => {
  const code = normCode(req.body?.code), employeeId = String(req.body?.employeeId || '');
  const emp = db.prepare(`SELECT id, name, employee_number AS num FROM employees WHERE id = ? AND role != 'ADMIN'`).get(employeeId) as { id: string; name: string; num: string | null } | undefined;
  if (!code || !emp) { res.status(400).json({ error: 'Choose a TA 100 code and an employee on the roster.' }); return; }
  db.prepare(`INSERT INTO labour_code_map (code, employee_id, created_at, created_by_name) VALUES (?,?,?,?)
    ON CONFLICT(code) DO UPDATE SET employee_id = excluded.employee_id, created_at = excluded.created_at, created_by_name = excluded.created_by_name`)
    .run(code, emp.id, new Date().toISOString(), who(req));
  logAudit(req, 'LABOUR_CODE_MATCH', { targetType: 'employee', targetId: emp.id, targetName: emp.name, details: `TA 100 code ${code} matched to ${emp.name}${emp.num ? ` (#${emp.num})` : ''}` });
  res.json({ ok: true });
});

router.delete('/code-map/:code', (req: Request, res: Response) => {
  const code = normCode(req.params.code);
  const m = db.prepare(`SELECT employee_id AS id FROM labour_code_map WHERE code = ?`).get(code) as { id: string } | undefined;
  if (!m) { res.status(404).json({ error: 'Match not found.' }); return; }
  db.prepare(`DELETE FROM labour_code_map WHERE code = ?`).run(code);
  logAudit(req, 'LABOUR_CODE_UNMATCH', { targetType: 'employee', targetId: m.id, details: `TA 100 code ${code} no longer matched` });
  res.json({ ok: true });
});

// ── Manpower forecast ──────────────────────────────────────────────────────
// The forecast itself is worked out in the browser from the uploaded weeks; the server keeps the stems HR expects
// to harvest each week and the forecast settings, so everyone opening the forecast sees the same plan.

const FORECAST_KEY = (year: number) => `labour_forecast_settings_${year}`;
// Defaults are the Manpower Forecast sheet's: 5% growth, 50 hours per worker a week (overtime already included in them).
const FORECAST_DEFAULTS = { baseYear: 2025, growth: 0.05, model: 'efficient', hoursPerWorker: 50, useOvertime: false, absence: 0, coreCrew: null as number | null, productivityGain: 0, leave: 'approved',
  method: 'sheet', baselineRate: null as number | null };
type ForecastSettings = typeof FORECAST_DEFAULTS;
const cleanSettings = (v: Record<string, unknown> | null | undefined): ForecastSettings => {
  const s = v || {};
  const D = FORECAST_DEFAULTS;
  const n = (x: unknown, min: number, max: number, d: number) => { const k = Number(x); return Number.isFinite(k) && k >= min && k <= max ? k : d; };
  return {
    baseYear: Math.round(n(s.baseYear, 2000, 2100, D.baseYear)),
    growth: n(s.growth, -0.9, 5, D.growth),
    model: s.model === 'typical' ? 'typical' : 'efficient',
    hoursPerWorker: n(s.hoursPerWorker, 10, 80, D.hoursPerWorker),
    useOvertime: s.useOvertime === undefined ? D.useOvertime : s.useOvertime !== false,
    absence: n(s.absence, 0, 0.5, 0),
    coreCrew: s.coreCrew == null || s.coreCrew === '' ? null : Math.round(n(s.coreCrew, 0, 5000, 0)),
    productivityGain: n(s.productivityGain, -0.5, 0.5, 0),
    // Leave recorded in the app taken off the core crew: approved only, approved and pending, or not at all.
    leave: s.leave === 'all' || s.leave === 'none' ? s.leave : 'approved',
    method: s.method === 'model' ? 'model' : 'sheet',
    baselineRate: s.baselineRate == null || s.baselineRate === '' ? null : (n(s.baselineRate, 1, 5000, 0) || null),
  };
};

// GET /api/labour/forecast?year=2027
router.get('/forecast', (req: Request, res: Response) => {
  const year = int(req.query.year, 2000, 2100);
  if (!year) { res.status(400).json({ error: 'Choose the forecast year.' }); return; }
  const row = db.prepare(`SELECT value FROM app_settings WHERE key = ?`).get(FORECAST_KEY(year)) as { value: string } | undefined;
  let saved: Record<string, unknown> | null = null;
  try { saved = row ? JSON.parse(row.value) : null; } catch { saved = null; }
  // Parameters saved before the sheet method existed keep working the way they were saved.
  if (saved && saved.method === undefined) saved.method = 'model';
  const plan = db.prepare(`SELECT week, expected_stems AS expectedStems, updated_at AS updatedAt, updated_by_name AS updatedBy FROM labour_forecast WHERE year = ? ORDER BY week`).all(year);
  const roster = rosterIndex().all.filter(e => e.active);
  res.json({ year, settings: cleanSettings(saved), saved: !!row, plan, rosterActive: roster.length, leave: leaveByWeek(year, roster), mix: departmentMix() });
});

/**
 * Department mix: the average number of employees who worked each week, per department (roster departments), in the
 * latest year with at least 4 weeks of TA 100 hours. The forecast splits each week's headcount in these proportions.
 */
function departmentMix() {
  const last = db.prepare(`SELECT year FROM labour_hours GROUP BY year HAVING COUNT(DISTINCT week) >= 4 ORDER BY year DESC LIMIT 1`).get() as { year: number } | undefined;
  if (!last) return null;
  const roster = rosterIndex().byCode;
  const rows = db.prepare(`SELECT week, employee_code AS code, department FROM labour_hours WHERE year = ? AND regular + overtime > 0`).all(last.year) as { week: number; code: string; department: string }[];
  const weeks = (db.prepare(`SELECT COUNT(DISTINCT week) AS n FROM labour_hours WHERE year = ?`).get(last.year) as { n: number }).n;
  const count = new Map<string, number>();
  for (const r of rows) { const d = roster.get(r.code)?.department || r.department || 'Unassigned'; count.set(d, (count.get(d) || 0) + 1); }
  const departments = [...count].map(([department, c]) => ({ department, avg: r2(c / Math.max(1, weeks)) })).sort((a, b) => b.avg - a.avg || a.department.localeCompare(b.department));
  return { year: last.year, weeks, departments };
}

/** Leave recorded in the app (approved and pending requests of active roster employees) for each ISO week of a year. */
function leaveByWeek(year: number, roster: RosterEntry[]) {
  const { first, last } = isoYear(year);
  const leaves = db.prepare(`SELECT employee_id AS id, status, substr(start_date, 1, 10) AS s, substr(COALESCE(adjusted_end_date, end_date), 1, 10) AS e, purpose
      FROM leave_requests WHERE status IN ('APPROVED', 'PENDING') AND substr(start_date, 1, 10) <= ? AND substr(COALESCE(adjusted_end_date, end_date), 1, 10) >= ?`)
    .all(last, first) as LeaveRow[];
  return leaveWeeks(year, new Map(roster.map(e => [e.id, { name: e.name, department: e.department }])), leaves);
}

// PUT /api/labour/forecast/settings  { year, settings }
router.put('/forecast/settings', (req: Request, res: Response) => {
  const year = int(req.body?.year, 2000, 2100);
  if (!year) { res.status(400).json({ error: 'Choose the forecast year.' }); return; }
  const s = cleanSettings(req.body?.settings);
  db.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)`).run(FORECAST_KEY(year), JSON.stringify(s));
  logAudit(req, 'LABOUR_FORECAST_SAVE', { targetType: 'labour', targetName: `${year} manpower forecast`,
    details: `Settings: ${s.method === 'sheet' ? '3-year sheet method' : `model year ${s.baseYear}, ${s.model}`}, stems ${s.growth >= 0 ? '+' : ''}${Math.round(s.growth * 1000) / 10}%, ${s.hoursPerWorker} h/worker${s.baselineRate ? `, baseline ${s.baselineRate} stems/h` : ''}${s.coreCrew != null ? `, core crew ${s.coreCrew}` : ''}, leave: ${s.leave}` });
  res.json({ settings: s });
});

// PUT /api/labour/forecast  { year, rows: [{ week, expectedStems }] }  — expectedStems null (or blank) goes back to the model year
router.put('/forecast', (req: Request, res: Response) => {
  const year = int(req.body?.year, 2000, 2100);
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : null;
  if (!year || !rows || !rows.length) { res.status(400).json({ error: 'Nothing to save.' }); return; }
  const set: { week: number; stems: number }[] = [], clear: number[] = [];
  for (const r of rows) {
    const week = int(r?.week, 1, 53); if (!week) continue;
    const blank = r.expectedStems === null || r.expectedStems === undefined || String(r.expectedStems).trim() === '';
    if (blank) clear.push(week); else set.push({ week, stems: Math.round(num(r.expectedStems, 100000000)) });
  }
  if (!set.length && !clear.length) { res.status(400).json({ error: 'Each row needs a week number (1 to 53).' }); return; }
  const now = new Date().toISOString(), name = who(req);
  db.transaction(() => {
    const up = db.prepare(`INSERT OR REPLACE INTO labour_forecast (year, week, expected_stems, updated_at, updated_by_name) VALUES (?,?,?,?,?)`);
    for (const r of set) up.run(year, r.week, r.stems, now, name);
    const del = db.prepare(`DELETE FROM labour_forecast WHERE year = ? AND week = ?`);
    for (const w of clear) del.run(year, w);
  })();
  logAudit(req, 'LABOUR_FORECAST_SAVE', { targetType: 'labour', targetName: `${year} manpower forecast`,
    details: set.length === 1 && !clear.length ? `Week ${set[0].week}: ${set[0].stems.toLocaleString('en-CA')} expected stems`
      : `${set.length} week(s) of expected stems saved${clear.length ? `, ${clear.length} back to the model year` : ''}` });
  res.json({ saved: set.length, cleared: clear.length });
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

// ── Department switches (HR view for Labour Efficiency) ────────────────────

// GET /api/labour/dept-switches?from=YYYY-MM-DD&to=YYYY-MM-DD&department=WAREHOUSE
router.get('/dept-switches', (req: Request, res: Response) => {
  const today = todayInBC();
  const nowIso = new Date().toISOString();
  const from = typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : null;
  const to = typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to) ? req.query.to : null;
  const year = int(req.query.year, 2000, 2100);
  const week = int(req.query.week, 1, 53);
  const dept = isValidDept(req.query.department) ? req.query.department : null;

  const where: string[] = [];
  const params: unknown[] = [];
  if (from) { where.push(`s.work_date >= ?`); params.push(from); }
  if (to) { where.push(`s.work_date <= ?`); params.push(to); }
  if (year && week) { where.push(`s.year = ? AND s.week = ?`); params.push(year, week); }
  if (dept) { where.push(`(s.from_department = ? OR s.to_department = ?)`); params.push(dept, dept); }

  const sql = `
    SELECT s.*, e.name AS employee_name, e.employee_number, e.department AS home_department
    FROM labour_dept_switches s
    JOIN employees e ON e.id = s.employee_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY s.switched_at DESC
    LIMIT 500
  `;
  const rows = db.prepare(sql).all(...params) as (SwitchDbRow & { employee_name: string; employee_number: string | null; home_department: string })[];
  const switches = rows.map(r => ({
    ...formatSwitch(r, today, nowIso),
    employeeName: r.employee_name,
    employeeNumber: r.employee_number || '',
    homeDepartment: r.home_department,
    homeDepartmentLabel: deptName(r.home_department),
  }));

  // Active switches right now (today, open stint)
  const activeRows = db.prepare(`
    SELECT s.*, e.name AS employee_name, e.employee_number, e.department AS home_department
    FROM labour_dept_switches s
    JOIN employees e ON e.id = s.employee_id
    WHERE s.work_date = ? AND s.ended_at IS NULL
    ORDER BY s.switched_at DESC
  `).all(today) as (SwitchDbRow & { employee_name: string; employee_number: string | null; home_department: string })[];
  const activeNow = activeRows.map(r => ({
    ...formatSwitch(r, today, nowIso),
    employeeName: r.employee_name,
    employeeNumber: r.employee_number || '',
    homeDepartment: r.home_department,
    homeDepartmentLabel: deptName(r.home_department),
  }));

  // Aggregate hours/switches per target department & per (from -> to) flow
  const byDeptMap = new Map<string, { department: string; label: string; switchesIn: number; switchesOut: number; minutesIn: number; uniqueEmployees: Set<string> }>();
  const ensureDept = (code: string) => {
    let d = byDeptMap.get(code);
    if (!d) { d = { department: code, label: deptName(code), switchesIn: 0, switchesOut: 0, minutesIn: 0, uniqueEmployees: new Set() }; byDeptMap.set(code, d); }
    return d;
  };
  const flowMap = new Map<string, { from: string; fromLabel: string; to: string; toLabel: string; count: number; minutes: number }>();

  for (const s of switches) {
    const toD = ensureDept(s.toDepartment);
    toD.switchesIn++;
    toD.uniqueEmployees.add(s.employeeId);
    if (s.durationMinutes != null) toD.minutesIn += s.durationMinutes;
    const fromD = ensureDept(s.fromDepartment);
    fromD.switchesOut++;

    const fk = `${s.fromDepartment}->${s.toDepartment}`;
    const fl = flowMap.get(fk) || { from: s.fromDepartment, fromLabel: s.fromDepartmentLabel, to: s.toDepartment, toLabel: s.toDepartmentLabel, count: 0, minutes: 0 };
    fl.count++;
    if (s.durationMinutes != null) fl.minutes += s.durationMinutes;
    flowMap.set(fk, fl);
  }

  const byDepartment = [...byDeptMap.values()]
    .map(d => ({ department: d.department, label: d.label, switchesIn: d.switchesIn, switchesOut: d.switchesOut, hoursIn: r2(d.minutesIn / 60), uniqueEmployees: d.uniqueEmployees.size }))
    .sort((a, b) => b.switchesIn - a.switchesIn || a.label.localeCompare(b.label));

  const flows = [...flowMap.values()]
    .map(f => ({ ...f, hours: r2(f.minutes / 60) }))
    .sort((a, b) => b.count - a.count);

  res.json({ today, switches, activeNow, byDepartment, flows });
});

// DELETE /api/labour/dept-switches/:id
router.delete('/dept-switches/:id', (req: Request, res: Response) => {
  const row = db.prepare(`SELECT s.id, s.from_department, s.to_department, s.work_date, e.name FROM labour_dept_switches s JOIN employees e ON e.id = s.employee_id WHERE s.id = ?`).get(req.params.id) as { id: string; from_department: string; to_department: string; work_date: string; name: string } | undefined;
  if (!row) { res.status(404).json({ error: 'Department switch record not found.' }); return; }
  db.prepare(`DELETE FROM labour_dept_switches WHERE id = ?`).run(row.id);
  logAudit(req, 'LABOUR_DEPT_SWITCH_DELETE', { targetType: 'labour', targetId: row.id, targetName: row.name, details: `${row.work_date}: ${deptName(row.from_department)} → ${deptName(row.to_department)}` });
  res.json({ ok: true });
});

// POST /api/labour/kiosk/token  { department }  — generates a 90-day scoped token for a department tablet kiosk
router.post('/kiosk/token', (req: Request, res: Response) => {
  const dept = req.body?.department;
  if (!isValidDept(dept)) { res.status(400).json({ error: 'Choose a valid department.' }); return; }
  const token = signKioskToken(dept);
  logAudit(req, 'LABOUR_KIOSK_LAUNCH', { targetType: 'labour', targetName: deptName(dept), details: `Launched ${deptName(dept)} department switch kiosk` });
  res.json({ department: dept, departmentLabel: deptName(dept), token });
});

// GET /api/labour/badges  — active employee badge QR codes for printing physical lanyard badges
router.get('/badges', (_req: Request, res: Response) => {
  const rows = db.prepare(`SELECT id, name, employee_number, department, photo, badge_token FROM employees WHERE role != 'ADMIN' AND (active IS NULL OR active = 1) ORDER BY department, name COLLATE NOCASE`).all() as
    { id: string; name: string; employee_number: string | null; department: string; photo: string | null; badge_token: string | null }[];
  const badges = rows.map(r => {
    const tok = r.badge_token || ensureBadgeToken(r.id);
    return {
      employeeId: r.id,
      name: r.name,
      employeeNumber: r.employee_number || '',
      department: r.department,
      departmentLabel: deptName(r.department),
      photo: r.photo || null,
      badgeToken: tok,
      badgeCode: `HHR:BADGE:${tok}`,
    };
  });
  res.json({ badges });
});

// POST /api/labour/badges/:employeeId/regenerate  — invalidates a lost badge and issues a new QR token
router.post('/badges/:employeeId/regenerate', (req: Request, res: Response) => {
  const emp = db.prepare(`SELECT id, name FROM employees WHERE id = ? AND role != 'ADMIN'`).get(req.params.employeeId) as { id: string; name: string } | undefined;
  if (!emp) { res.status(404).json({ error: 'Employee not found.' }); return; }
  const tok = crypto.randomBytes(12).toString('base64url');
  db.prepare(`UPDATE employees SET badge_token = ? WHERE id = ?`).run(tok, emp.id);
  logAudit(req, 'EMPLOYEE_BADGE_REGEN', { targetType: 'employee', targetId: emp.id, targetName: emp.name, details: 'Regenerated employee badge QR token' });
  res.json({ ok: true, badgeToken: tok, badgeCode: `HHR:BADGE:${tok}` });
});

export default router;
