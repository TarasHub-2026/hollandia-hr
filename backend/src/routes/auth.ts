import { Router, Request, Response } from 'express';
import { db } from '../db/database';
import type { AuthUser, LoginPayload } from '../types';
import { normalizeDate } from './employees';
import { signToken, hashPin, verifyPin, isHashed, requireAuth, requireAdmin, getAuth, loginThrottled, loginFailed, loginSucceeded } from '../middleware/security';
import { logAudit } from '../middleware/audit';
import { forgotPin, resetPinWithToken, setNewPin } from './pinReset';
import { registerAdmin, listAdminAccess, decideAdminRequest, removeAdmin, setAdminPermissions, adminRequestStatusFor, PRIMARY_ADMIN_ID } from './adminAccess';
import { hasLabourAccess } from './labour';
import { resolvePermissions } from '../services/adminPermissions';
import { cleanPhoto } from '../services/photo';

const router = Router();

function mapAuthUser(row: Record<string, unknown>): AuthUser {
  return {
    id:            row.id as string,
    name:          row.name as string,
    firstName:     (row.first_name as string) || (row.name as string).split(' ')[0] || '',
    lastName:      (row.last_name as string) || (row.name as string).split(' ').slice(1).join(' '),
    department:    row.department as any,
    hireDate:      row.hire_date as string,
    role:          (row.role as any) || 'EMPLOYEE',
    email:         (row.email as string) || undefined,
    employeeNumber:    (row.employee_number as string) || undefined,
    username:          (row.username as string) || undefined,
    immigrationStatus: (row.immigration_status as any) || undefined,
    passportExpiry:    (row.passport_expiry as string) || undefined,
    workPermitExpiry:  (row.work_permit_expiry as string) || undefined,
    lmiaExpiry:        (row.lmia_expiry as string) || undefined,
    contractExpiry:    (row.contract_expiry as string) || undefined,
    cowanCertExpiry:   (row.cowan_cert_expiry as string) || undefined,
    cowanCertNumber:   (row.cowan_cert_number as string) || undefined,
    visaExpiry:        (row.visa_expiry as string) || undefined,
    loanOriginal:  (row.loan_original as number) || 0,
    loanRemaining: (row.loan_remaining as number) || 0,
    mustChangePin: !!row.must_change_pin,
    photo:         (row.photo as string) || undefined,
    // The built-in main administrator account (it approves vacation pay requests).
    primary:       row.role === 'ADMIN' && row.id === PRIMARY_ADMIN_ID ? true : undefined,
    labourAccess:  hasLabourAccess({ id: row.id as string, role: row.role as string, email: row.email as string | null }) ? true : undefined,
    // Administrators carry their access levels so the app can hide what they cannot use (the server enforces them too).
    permissions:   row.role === 'ADMIN' ? resolvePermissions(row.admin_permissions as string | null) : undefined,
  };
}


interface RegisterInput {
  employeeNumber?: string;
  email?: string;
  hireDate?: string;
  username?: string;
  pin?: string;
  immigrationStatus?: string;
  passportExpiry?: string;
  workPermitExpiry?: string;
  visaExpiry?: string;
  cowanCertNumber?: string;
  cowanCertExpiry?: string;
  photo?: string;
}

const NO_MATCH = 'We could not match those details to an employee record. Check your employee number, email and hire date, or contact HR.';

// Validates the immigration section shared by sign-up and profile edits.
function validateImmigration(status?: string, passport?: string | null, permit?: string | null): string | null {
  if (status !== 'TFW' && status !== 'NON_TFW') return 'Please choose your immigration status (TFW or Non-TFW).';
  if (status === 'TFW') {
    if (!permit || isNaN(new Date(permit).getTime())) return 'TFW employees must enter their work permit expiry date.';
    if (!passport || isNaN(new Date(passport).getTime())) return 'TFW employees must enter their passport expiry date.';
  }
  return null;
}

// POST /api/auth/register - only employees already on the HR roster can create a profile.
// Employee number + email + hire date must all match the roster record.
router.post('/register', (req: Request, res: Response) => {
  const p = req.body as RegisterInput;
  const empNo = (p.employeeNumber || '').trim();
  const email = (p.email || '').trim().toLowerCase();
  const hire = normalizeDate(p.hireDate);
  const uname = (p.username || '').trim();

  if (!empNo || !email || !hire) return res.status(400).json({ error: 'Employee number, email and hire date are required.' });
  if (!p.pin || p.pin.trim().length < 4) return res.status(400).json({ error: 'Choose a PIN of at least 4 digits.' });
  if (!/^[A-Za-z0-9._-]{3,30}$/.test(uname)) return res.status(400).json({ error: 'Choose a username of 3-30 letters, numbers, dots, dashes or underscores.' });
  // Every employee profile needs a picture, taken with the camera or uploaded.
  const photo = cleanPhoto(p.photo);
  if (!photo) return res.status(400).json({ error: 'Please add your profile picture: take a photo with your camera or upload one.' });

  const throttleKey = `register|${req.ip}`;
  if (loginThrottled(throttleKey)) {
    return res.status(429).json({ error: 'Too many failed attempts. Please wait 15 minutes and try again.' });
  }

  const row = db.prepare(`
    SELECT * FROM employees WHERE LOWER(employee_number) = LOWER(?) AND LOWER(email) = ? AND role != 'ADMIN'
  `).get(empNo, email) as Record<string, unknown> | undefined;

  if (!row || String(row.hire_date).slice(0, 10) !== hire) {
    loginFailed(throttleKey);
    logAudit(req, 'REGISTER_FAILED', { details: `No roster match for employee number: ${empNo.slice(0, 40)}` });
    return res.status(400).json({ error: NO_MATCH });
  }
  if (row.active === 0) return res.status(403).json({ error: 'This employee record is inactive. Please contact HR.' });
  if (row.registered) return res.status(409).json({ error: 'A profile already exists for this employee. Please sign in instead.' });

  if (db.prepare(`SELECT id FROM employees WHERE id != ? AND (LOWER(username) = LOWER(?) OR LOWER(name) = LOWER(?))`).get(row.id, uname, uname)) {
    return res.status(409).json({ error: 'That username is already taken. Please choose another.' });
  }

  // HR-provided immigration status wins; otherwise use what the employee entered.
  const status = (row.immigration_status as string) || p.immigrationStatus;
  const passport = status === 'TFW' ? (p.passportExpiry || (row.passport_expiry as string) || null) : null;
  const permit = status === 'TFW' ? (p.workPermitExpiry || (row.work_permit_expiry as string) || null) : null;
  const immErr = validateImmigration(status, passport, permit);
  if (immErr) return res.status(400).json({ error: immErr });

  const id = row.id as string;
  // Optional at sign-up: a TFW employee may add the visa and Cowan card dates now or later from My Profile.
  const optReg = (v: unknown, keep: unknown) => status !== 'TFW' ? null : (normalizeDate(v) || (keep as string) || null);
  db.prepare(`
    UPDATE employees SET username = ?, pin = ?, registered = 1, immigration_status = ?, passport_expiry = ?,
      work_permit_expiry = ?, visa_expiry = ?, cowan_cert_expiry = ?, photo = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(uname, hashPin(p.pin.trim()), status, passport, permit, optReg(p.visaExpiry, row.visa_expiry), optReg(p.cowanCertExpiry, row.cowan_cert_expiry), photo, id);

  if (row.role !== 'ADMIN' && row.active === 0) {
    logAudit(req, 'LOGIN_FAILED', { targetName: row.name as string, details: 'Inactive account' });
    return res.status(403).json({ error: 'Your account is inactive. Please contact HR.' });
  }
  loginSucceeded(throttleKey);
  logAudit(req, 'REGISTER', { actor: { id, name: row.name as string, role: 'EMPLOYEE' }, targetType: 'employee', targetId: id, targetName: row.name as string, details: 'Profile created from roster record' });
  const user = mapAuthUser(db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id) as Record<string, unknown>);
  res.status(201).json({ user, token: signToken(user) });
});

// Forgotten PIN: emailed reset link (public), a temporary PIN issued by HR, and choosing a new PIN after one.
router.post('/forgot-pin', forgotPin);
router.post('/reset-pin', resetPinWithToken);
router.put('/set-new-pin', requireAuth, setNewPin);

// Administrator access: anyone may request it; an existing administrator must approve.
router.post('/register-admin', registerAdmin);
router.get('/admin-access', requireAdmin, listAdminAccess);
router.put('/admin-access/:id', requireAdmin, decideAdminRequest);
router.delete('/admin-access/admins/:id', requireAdmin, removeAdmin);
router.put('/admin-access/admins/:id/permissions', requireAdmin, setAdminPermissions);

// PUT /api/auth/profile - employees may update only their immigration status and document dates.
// Name, employee number, email, hire date and department are controlled by HR.
router.put('/profile', requireAuth, (req: Request, res: Response) => {
  const id = getAuth(req)!.id;
  const p = req.body as RegisterInput;
  const err = validateImmigration(p.immigrationStatus, p.passportExpiry, p.workPermitExpiry);
  if (err) return res.status(400).json({ error: err });

  const isTfw = p.immigrationStatus === 'TFW';
  // Visa and Cowan card details are optional. A blank clears them; leaving them out of the request keeps what is stored.
  const cur = db.prepare(`SELECT visa_expiry, cowan_cert_expiry, cowan_cert_number FROM employees WHERE id = ?`).get(id) as Record<string, string | null> | undefined;
  if (!cur) return res.status(404).json({ error: 'User not found' });
  const optDate = (v: unknown, keep: string | null, label: string): { value: string | null } | { error: string } => {
    if (!isTfw) return { value: null };
    if (v === undefined) return { value: keep };
    if (v === null || String(v).trim() === '') return { value: null };
    const d = normalizeDate(v);
    return d ? { value: d } : { error: `The ${label} is not a valid date.` };
  };
  const visa = optDate(p.visaExpiry, cur.visa_expiry, 'visa expiry date');
  if ('error' in visa) return res.status(400).json({ error: visa.error });
  const cowan = optDate(p.cowanCertExpiry, cur.cowan_cert_expiry, 'Cowan card expiry date');
  if ('error' in cowan) return res.status(400).json({ error: cowan.error });
  const cowanNo = !isTfw ? null : p.cowanCertNumber === undefined ? cur.cowan_cert_number : (String(p.cowanCertNumber).trim().slice(0, 100) || null);

  db.prepare(`
    UPDATE employees SET immigration_status = ?, passport_expiry = ?, work_permit_expiry = ?,
      visa_expiry = ?, cowan_cert_expiry = ?, cowan_cert_number = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(p.immigrationStatus, isTfw ? p.passportExpiry : null, isTfw ? p.workPermitExpiry : null, visa.value, cowan.value, cowanNo, id);

  const row = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
  if (!row) return res.status(404).json({ error: 'User not found' });
  logAudit(req, 'PROFILE_UPDATE', { targetType: 'employee', targetId: id, targetName: row.name as string });
  res.json({ user: mapAuthUser(row) });
});

// PUT /api/auth/photo - the signed-in user sets or replaces their own profile picture (camera or upload).
router.put('/photo', requireAuth, (req: Request, res: Response) => {
  const id = getAuth(req)!.id;
  const photo = cleanPhoto((req.body as { photo?: unknown })?.photo);
  if (!photo) return res.status(400).json({ error: 'That picture could not be used. Take a new photo or upload a JPEG, PNG or WebP image.' });
  db.prepare(`UPDATE employees SET photo = ?, updated_at = datetime('now') WHERE id = ?`).run(photo, id);
  const row = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
  if (!row) return res.status(404).json({ error: 'User not found' });
  logAudit(req, 'PHOTO_UPDATE', { targetType: 'employee', targetId: id, targetName: row.name as string, details: 'Profile picture updated' });
  res.json({ user: mapAuthUser(row) });
});

// GET /api/auth/lookup?employeeNumber=1001
// Employees can only look up their own number; admins can look up any active roster employee.
router.get('/lookup', requireAuth, (req: Request, res: Response) => {
  const num = String(req.query.employeeNumber || '').trim();
  if (!num) return res.status(400).json({ error: 'Enter an employee number' });
  const a = getAuth(req)!;
  const row = db.prepare(`SELECT * FROM employees WHERE LOWER(employee_number) = LOWER(?) AND role != 'ADMIN'`).get(num) as Record<string, unknown> | undefined;
  if (!row || (a.role !== 'ADMIN' && row.id !== a.id)) {
    return res.status(404).json({ error: a.role === 'ADMIN' ? 'No employee found with that number.' : 'That employee number does not match your account.' });
  }
  if (row.active === 0) return res.status(403).json({ error: 'This employee record is inactive.' });
  if (a.role === 'ADMIN') logAudit(req, 'VIEW_EMPLOYEE', { targetType: 'employee', targetId: row.id as string, targetName: row.name as string, details: 'Employee lookup (leave form)', dedupeMinutes: 10 });
  res.json({
    id: row.id, name: row.name, firstName: row.first_name, lastName: row.last_name, employeeNumber: row.employee_number,
    department: row.department, hireDate: row.hire_date, email: row.email ?? '',
    immigrationStatus: row.immigration_status ?? '', passportExpiry: row.passport_expiry ?? '', workPermitExpiry: row.work_permit_expiry ?? '',
  });
});

// POST /api/auth/login
router.post('/login', (req: Request, res: Response) => {
  const { identifier, pin } = req.body as LoginPayload;
  if (!identifier || !pin) return res.status(400).json({ error: 'Please enter your username and PIN' });

  const cleanIdent = String(identifier).trim();
  const cleanPin = String(pin).trim();
  const throttleKey = `${req.ip}|${cleanIdent.toLowerCase()}`;
  if (loginThrottled(throttleKey)) {
    logAudit(req, 'LOGIN_LOCKED', { details: `Too many attempts for: ${cleanIdent.slice(0, 60)}` });
    return res.status(429).json({ error: 'Too many failed attempts. Please wait 15 minutes and try again.' });
  }

  let row = db.prepare(`
    SELECT * FROM employees
    WHERE id = ? OR LOWER(name) = LOWER(?) OR LOWER(email) = LOWER(?) OR employee_number = ? OR LOWER(username) = LOWER(?)
  `).get(cleanIdent, cleanIdent, cleanIdent, cleanIdent, cleanIdent) as Record<string, unknown> | undefined;

  if (!row && cleanIdent.toLowerCase() === 'admin') {
    row = db.prepare(`SELECT * FROM employees WHERE role = 'ADMIN' ORDER BY (id = '${PRIMARY_ADMIN_ID}') DESC LIMIT 1`).get() as Record<string, unknown> | undefined;
  }

  // Roster employees who have not created a profile yet cannot sign in (only the admin account is exempt).
  if (!row) {
    // Someone who asked for administrator access and is still waiting (or was turned down) gets a clear message.
    const pend = adminRequestStatusFor(cleanIdent, cleanPin);
    if (pend) {
      return res.status(403).json({ error: pend.status === 'PENDING'
        ? 'Your administrator access request is still waiting for approval.'
        : `Your administrator access request was denied.${pend.note ? ` Note: ${pend.note}` : ''}` });
    }
  }
  const notRegistered = !!row && row.role !== 'ADMIN' && !row.registered;
  if (!row || notRegistered || !verifyPin(row.pin as string, cleanPin)) {
    loginFailed(throttleKey);
    logAudit(req, 'LOGIN_FAILED', { targetName: row ? (row.name as string) : undefined, details: `Tried: ${cleanIdent.slice(0, 60)}` });
    return res.status(401).json({ error: 'Invalid username or PIN.' });
  }
  if (row.role !== 'ADMIN' && row.active === 0) {
    logAudit(req, 'LOGIN_FAILED', { targetName: row.name as string, details: 'Inactive account' });
    return res.status(403).json({ error: 'Your account is inactive. Please contact HR.' });
  }
  if (row.must_change_pin && row.temp_pin_expires && String(row.temp_pin_expires) < new Date().toISOString()) {
    return res.status(401).json({ error: 'Your temporary PIN has expired. Please ask HR for a new one, or use Forgot PIN.' });
  }
  loginSucceeded(throttleKey);
  logAudit(req, 'LOGIN_SUCCESS', { actor: { id: row.id as string, name: row.name as string, role: (row.role as string) || 'EMPLOYEE' } });

  if (!isHashed(row.pin as string)) {
    db.prepare(`UPDATE employees SET pin = ? WHERE id = ?`).run(hashPin(cleanPin), row.id);
  }

  const user = mapAuthUser(row);
  res.json({ user, token: signToken(user) });
});

// GET /api/auth/me
router.get('/me', requireAuth, (req: Request, res: Response) => {
  const row = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(getAuth(req)!.id) as Record<string, unknown> | undefined;
  if (!row) return res.status(404).json({ error: 'User no longer exists' });
  res.json({ user: mapAuthUser(row) });
});

// PUT /api/auth/change-pin  (always changes the signed-in user's own PIN)
router.put('/change-pin', requireAuth, (req: Request, res: Response) => {
  const { oldPin, newPin } = req.body as { oldPin?: string; newPin?: string };
  if (!oldPin || !newPin) return res.status(400).json({ error: 'oldPin and newPin are required' });
  if (newPin.trim().length < 4) return res.status(400).json({ error: 'New PIN must be at least 4 digits' });

  const id = getAuth(req)!.id;
  const row = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
  if (!row) return res.status(404).json({ error: 'Employee not found' });
  if (!verifyPin(row.pin as string, oldPin.trim())) return res.status(401).json({ error: 'Current PIN is incorrect' });

  db.prepare(`UPDATE employees SET pin = ?, updated_at = datetime('now') WHERE id = ?`).run(hashPin(newPin.trim()), id);
  logAudit(req, 'PIN_CHANGE', { targetType: 'employee', targetId: id, targetName: row.name as string });
  res.json({ message: 'PIN updated successfully' });
});

export default router;