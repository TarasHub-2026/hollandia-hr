import { Router, Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { db } from '../db/database';
import { requireAuth, requireAdmin, getAuth } from '../middleware/security';
import { logAudit } from '../middleware/audit';
import { normalizeDate } from './employees';
import { mailEnabled } from '../services/mailer';
import {
  CORE_DOC_META, DOC_THRESHOLDS, summarizeCompliance,
  type CoreDocKey, type RenewalStatus,
} from '../services/documentCompliance';
import {
  loadAllDocumentItems, sendEmployeeDocReminder, sendHrDocumentDigest, todayInBC,
} from '../services/documentReminders';

const router = Router();
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());
const clip = (v: unknown, n = 200) => { const s = str(v).slice(0, n); return s || null; };
const actorName = (req: Request) => (db.prepare(`SELECT name FROM employees WHERE id = ?`).get(getAuth(req)?.id ?? '') as { name?: string } | undefined)?.name || 'HR';

const CORE_KEYS = Object.keys(CORE_DOC_META) as CoreDocKey[];
const isCoreKey = (k: string): k is CoreDocKey => (CORE_KEYS as string[]).includes(k);
const RENEWAL_STATUSES: RenewalStatus[] = ['VALID', 'IN_PROGRESS', 'SUBMITTED'];

const CORE_COLUMNS: Record<CoreDocKey, { expCol: string; numCol?: string }> = {
  work_permit: { expCol: 'work_permit_expiry' },
  lmia:        { expCol: 'lmia_expiry', numCol: 'lmia_number' },
  passport:    { expCol: 'passport_expiry', numCol: 'passport_number' },
  visa:        { expCol: 'visa_expiry' },
  contract:    { expCol: 'contract_expiry' },
  cowan:       { expCol: 'cowan_cert_expiry', numCol: 'cowan_cert_number' },
};

// ── Employee self-service: GET /api/documents/my ─────────────────────────────
router.get('/my', requireAuth, (req: Request, res: Response) => {
  const auth = getAuth(req);
  if (!auth) return res.status(401).json({ error: 'Not signed in' });
  const items = loadAllDocumentItems(true, todayInBC()).filter(i => i.employeeId === auth.id);
  res.json({ items, today: todayInBC(), thresholds: DOC_THRESHOLDS });
});

// ── Employee self-service: PUT /api/documents/my/:docKey ─────────────────────
// Allows an employee to update the Renewal Status and Application / LMIA Reference # on their own document.
router.put('/my/:docKey', requireAuth, (req: Request, res: Response) => {
  const auth = getAuth(req);
  if (!auth) return res.status(401).json({ error: 'Not signed in' });
  if (auth.role === 'ADMIN') return res.status(403).json({ error: 'Use the HR Document Compliance endpoint for admin updates' });

  const docKey = String(req.params.docKey);
  const emp = db.prepare(`SELECT id, name FROM employees WHERE id = ?`).get(auth.id) as { id: string; name: string } | undefined;
  if (!emp) return res.status(404).json({ error: 'Employee not found' });

  let docLabel = docKey;
  if (isCoreKey(docKey)) {
    docLabel = CORE_DOC_META[docKey].label;
  } else if (docKey.startsWith('other:')) {
    const otherId = docKey.slice(6);
    const existing = db.prepare(`SELECT id, doc_type FROM employee_documents WHERE id = ? AND employee_id = ?`).get(otherId, auth.id) as { id: string; doc_type: string } | undefined;
    if (!existing) return res.status(404).json({ error: 'Document not found' });
    docLabel = existing.doc_type;
  } else {
    return res.status(400).json({ error: 'Unknown document key' });
  }

  const body = req.body as {
    renewalStatus?: RenewalStatus;
    renewalReference?: string | null;
  };

  const cur = db.prepare(`SELECT status, reference, notes FROM document_renewals WHERE employee_id = ? AND doc_key = ?`).get(auth.id, docKey) as { status: RenewalStatus; reference: string | null; notes: string | null } | undefined;
  const status = body.renewalStatus ?? cur?.status ?? 'VALID';
  if (!RENEWAL_STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid renewal status' });

  const ref = body.renewalReference !== undefined ? clip(body.renewalReference, 120) : (cur?.reference ?? null);
  const notes = cur?.notes ?? null;
  const now = new Date().toISOString();

  db.prepare(`INSERT OR REPLACE INTO document_renewals (employee_id, doc_key, status, reference, notes, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(auth.id, docKey, status, ref, notes, now, emp.name);

  const detailParts = [
    docLabel,
    `status ${status}`,
    ref ? `ref ${ref}` : null,
    '(updated by employee)',
  ].filter(Boolean);
  logAudit(req, 'DOC_UPDATE', { targetType: 'employee', targetId: auth.id, targetName: emp.name, details: detailParts.join(' · ') });

  const updated = loadAllDocumentItems(true, todayInBC()).find(i => i.employeeId === auth.id && i.docKey === docKey) || null;
  res.json({ ok: true, item: updated });
});

// ── Admin-only routes below ──────────────────────────────────────────────────
router.use(requireAuth, requireAdmin);

// GET /api/documents?includeInactive=true
router.get('/', (req: Request, res: Response) => {
  const includeInactive = req.query.includeInactive === 'true';
  const today = todayInBC();
  const items = loadAllDocumentItems(includeInactive, today);
  const summary = summarizeCompliance(items);
  const lastDigest = db.prepare(`SELECT sent_at, stage FROM document_reminders_sent WHERE kind = 'HR_DIGEST' ORDER BY sent_at DESC LIMIT 1`).get() as { sent_at: string; stage: string } | undefined;
  const employees = db.prepare(`SELECT id, name, employee_number AS employeeNumber, department, immigration_status AS immigrationStatus, COALESCE(active, 1) AS active FROM employees WHERE role != 'ADMIN' ORDER BY name ASC`).all();
  res.json({
    today,
    items,
    summary,
    thresholds: DOC_THRESHOLDS,
    mailEnabled: mailEnabled(),
    lastDigestAt: lastDigest?.sent_at ?? null,
    employees,
  });
});

// PUT /api/documents/:employeeId/:docKey
// Updates a core or custom document's expiry date, number, and/or renewal status (VALID | IN_PROGRESS | SUBMITTED).
router.put('/:employeeId/:docKey', (req: Request, res: Response) => {
  const employeeId = String(req.params.employeeId);
  const docKey = String(req.params.docKey);
  const emp = db.prepare(`SELECT id, name, role FROM employees WHERE id = ?`).get(employeeId) as { id: string; name: string; role: string } | undefined;
  if (!emp || emp.role === 'ADMIN') return res.status(404).json({ error: 'Employee not found' });

  const body = req.body as {
    expiryDate?: string | null;
    docNumber?: string | null;
    docType?: string;
    docNotes?: string | null;
    renewalStatus?: RenewalStatus;
    renewalReference?: string | null;
    renewalNotes?: string | null;
    markRenewed?: boolean;
  };

  let expDate: string | null | undefined;
  if (body.expiryDate !== undefined) {
    if (!str(body.expiryDate)) expDate = null;
    else {
      expDate = normalizeDate(body.expiryDate);
      if (!expDate) return res.status(400).json({ error: 'Invalid expiry date (use YYYY-MM-DD)' });
    }
  }

  const now = new Date().toISOString();
  const by = actorName(req);
  let docLabel = docKey;

  if (isCoreKey(docKey)) {
    docLabel = CORE_DOC_META[docKey].label;
    const cols = CORE_COLUMNS[docKey];
    const updates: string[] = [];
    const params: unknown[] = [];
    if (expDate !== undefined) { updates.push(`${cols.expCol} = ?`); params.push(expDate); }
    if (cols.numCol && body.docNumber !== undefined) { updates.push(`${cols.numCol} = ?`); params.push(clip(body.docNumber, 100)); }
    if (updates.length) {
      updates.push(`updated_at = ?`);
      params.push(now, employeeId);
      db.prepare(`UPDATE employees SET ${updates.join(', ')} WHERE id = ?`).run(...params);
    }
  } else if (docKey.startsWith('other:')) {
    const otherId = docKey.slice(6);
    const existing = db.prepare(`SELECT id, doc_type FROM employee_documents WHERE id = ? AND employee_id = ?`).get(otherId, employeeId) as { id: string; doc_type: string } | undefined;
    if (!existing) return res.status(404).json({ error: 'Document not found' });
    docLabel = str(body.docType) || existing.doc_type;
    const updates: string[] = [];
    const params: unknown[] = [];
    if (body.docType !== undefined && str(body.docType)) { updates.push(`doc_type = ?`); params.push(str(body.docType).slice(0, 100)); }
    if (body.docNumber !== undefined) { updates.push(`doc_number = ?`); params.push(clip(body.docNumber, 100)); }
    if (expDate !== undefined) { updates.push(`expiry_date = ?`); params.push(expDate); }
    if (body.docNotes !== undefined) { updates.push(`notes = ?`); params.push(clip(body.docNotes, 500)); }
    if (updates.length) {
      updates.push(`updated_at = ?`);
      params.push(now, otherId);
      db.prepare(`UPDATE employee_documents SET ${updates.join(', ')} WHERE id = ?`).run(...params);
    }
  } else {
    return res.status(400).json({ error: 'Unknown document key' });
  }

  // Renewal status update
  if (body.markRenewed) {
    db.prepare(`INSERT OR REPLACE INTO document_renewals (employee_id, doc_key, status, reference, notes, updated_at, updated_by) VALUES (?, ?, 'VALID', NULL, ?, ?, ?)`)
      .run(employeeId, docKey, clip(body.renewalNotes, 400), now, by);
  } else if (body.renewalStatus !== undefined || body.renewalReference !== undefined || body.renewalNotes !== undefined) {
    const cur = db.prepare(`SELECT status, reference, notes FROM document_renewals WHERE employee_id = ? AND doc_key = ?`).get(employeeId, docKey) as { status: RenewalStatus; reference: string | null; notes: string | null } | undefined;
    const status = body.renewalStatus ?? cur?.status ?? 'VALID';
    if (!RENEWAL_STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid renewal status' });
    const ref = body.renewalReference !== undefined ? clip(body.renewalReference, 120) : (cur?.reference ?? null);
    const notes = body.renewalNotes !== undefined ? clip(body.renewalNotes, 400) : (cur?.notes ?? null);
    db.prepare(`INSERT OR REPLACE INTO document_renewals (employee_id, doc_key, status, reference, notes, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(employeeId, docKey, status, ref, notes, now, by);
  }

  const action = body.markRenewed ? 'DOC_RENEWED' : 'DOC_UPDATE';
  const detailParts = [
    docLabel,
    expDate !== undefined ? `expiry ${expDate ?? 'cleared'}` : null,
    body.markRenewed ? 'marked renewed' : body.renewalStatus ? `status ${body.renewalStatus}` : null,
    body.renewalReference ? `ref ${str(body.renewalReference)}` : null,
  ].filter(Boolean);
  logAudit(req, action, { targetType: 'employee', targetId: employeeId, targetName: emp.name, details: detailParts.join(' · ') });

  const updated = loadAllDocumentItems(true, todayInBC()).find(i => i.employeeId === employeeId && i.docKey === docKey) || null;
  res.json({ ok: true, item: updated });
});

// POST /api/documents/:employeeId/other  (add a custom document for an employee)
router.post('/:employeeId/other', (req: Request, res: Response) => {
  const employeeId = String(req.params.employeeId);
  const emp = db.prepare(`SELECT id, name, role FROM employees WHERE id = ?`).get(employeeId) as { id: string; name: string; role: string } | undefined;
  if (!emp || emp.role === 'ADMIN') return res.status(404).json({ error: 'Employee not found' });

  const body = req.body as { docType?: string; docNumber?: string; expiryDate?: string; notes?: string };
  const docType = str(body.docType).slice(0, 100);
  if (!docType) return res.status(400).json({ error: 'Document name is required (e.g., SIN Expiry, Driver\'s Licence, Forklift Cert)' });
  let expiryDate: string | null = null;
  if (str(body.expiryDate)) {
    expiryDate = normalizeDate(body.expiryDate);
    if (!expiryDate) return res.status(400).json({ error: 'Invalid expiry date (use YYYY-MM-DD)' });
  }

  const id = uuidv4();
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO employee_documents (id, employee_id, doc_type, doc_number, expiry_date, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, employeeId, docType, clip(body.docNumber, 100), expiryDate, clip(body.notes, 500), now, now);

  logAudit(req, 'DOC_ADD', { targetType: 'employee', targetId: employeeId, targetName: emp.name, details: `${docType}${expiryDate ? ` (expires ${expiryDate})` : ''}` });
  const item = loadAllDocumentItems(true, todayInBC()).find(i => i.employeeId === employeeId && i.docKey === `other:${id}`) || null;
  res.status(201).json({ ok: true, id, item });
});

// DELETE /api/documents/other/:id
router.delete('/other/:id', (req: Request, res: Response) => {
  const existing = db.prepare(`SELECT d.id, d.employee_id, d.doc_type, e.name FROM employee_documents d JOIN employees e ON e.id = d.employee_id WHERE d.id = ?`).get(req.params.id) as { id: string; employee_id: string; doc_type: string; name: string } | undefined;
  if (!existing) return res.status(404).json({ error: 'Document not found' });
  db.prepare(`DELETE FROM employee_documents WHERE id = ?`).run(existing.id);
  db.prepare(`DELETE FROM document_renewals WHERE employee_id = ? AND doc_key = ?`).run(existing.employee_id, `other:${existing.id}`);
  logAudit(req, 'DOC_DELETE', { targetType: 'employee', targetId: existing.employee_id, targetName: existing.name, details: existing.doc_type });
  res.json({ ok: true });
});

// POST /api/documents/send-digest  (manually send HR digest right now)
router.post('/send-digest', (req: Request, res: Response) => {
  const result = sendHrDocumentDigest({ force: true });
  res.json({ ...result, mailEnabled: mailEnabled() });
});

// POST /api/documents/:employeeId/:docKey/remind  (send an immediate reminder to one employee)
router.post('/:employeeId/:docKey/remind', async (req: Request, res: Response) => {
  const employeeId = String(req.params.employeeId);
  const docKey = String(req.params.docKey);
  const item = loadAllDocumentItems(true, todayInBC()).find(i => i.employeeId === employeeId && i.docKey === docKey);
  if (!item) return res.status(404).json({ error: 'Document record not found' });
  const { emailed } = await sendEmployeeDocReminder(item);
  logAudit(req, 'DOC_REMIND', { targetType: 'employee', targetId: employeeId, targetName: item.employeeName, details: `Reminder sent for ${item.docLabel}${emailed ? ' (app + push + email)' : ' (app + push)'}` });
  res.json({ ok: true, emailed });
});

export default router;
