import { v4 as uuidv4 } from 'uuid';
import { db } from '../db/database';
import { logAudit } from '../middleware/audit';
import { notifyAdminsPush, notifyUserPush } from './push';
import { mailEnabled, sendMail, notifyHrEmail, layout, firstName, fmtDate } from './mailer';
import {
  buildDocumentItems, summarizeCompliance, reminderStageFor,
  type EmployeeDocSource, type OtherDocRow, type RenewalRow, type DocumentItem,
} from './documentCompliance';

/**
 * Automated Document Expiry Reminders:
 *  1. Weekly HR Digest (every Monday after 7:00 AM BC time, once per ISO week):
 *     Emails all HR admins + sends an HR push notification summarizing expired, critical, urgent, and missing documents.
 *  2. Daily Employee Reminders (every day after 7:00 AM BC time):
 *     Sends an in-app notice, push notification, and email to active employees when a document hits a reminder milestone
 *     (90d, 60d, 30d, 14d, or expired) and its renewal status has not been marked "In Progress" or "Submitted".
 *     Pre-expiry milestones are sent once per (employee, document, expiry date, stage).
 *     Expired documents without a renewal status repeat automatically once per ISO week until the renewal status or new expiry date is filled in.
 */

const TZ = 'America/Vancouver';
const SEND_AFTER_HOUR = 7;
const CHECK_EVERY_MS = 30 * 60 * 1000;

export const todayInBC = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });
const hourInBC = () => Number(new Date().toLocaleString('en-US', { timeZone: TZ, hour: 'numeric', hour12: false })) % 24;
const weekdayInBC = () => new Date().toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short' });

function isoWeekKey(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + 4 - (dt.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const wk = Math.ceil((((dt.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(wk).padStart(2, '0')}`;
}

export function loadAllDocumentItems(includeInactive = false, today = todayInBC()): DocumentItem[] {
  const empSql = `SELECT id, name, employee_number, email, department, immigration_status, active,
      passport_number, passport_expiry, work_permit_expiry, lmia_number, lmia_expiry,
      contract_expiry, cowan_cert_number, cowan_cert_expiry, visa_expiry
    FROM employees WHERE role != 'ADMIN' ${includeInactive ? '' : 'AND COALESCE(active, 1) = 1'}
    ORDER BY name ASC`;
  const empRows = db.prepare(empSql).all() as Record<string, unknown>[];
  const employees: EmployeeDocSource[] = empRows.map(r => ({
    id: r.id as string,
    name: r.name as string,
    employeeNumber: (r.employee_number as string) || null,
    email: (r.email as string) || null,
    department: r.department as string,
    immigrationStatus: (r.immigration_status as string) || null,
    active: r.active === null || r.active === undefined ? true : !!r.active,
    passportNumber: (r.passport_number as string) || null,
    passportExpiry: (r.passport_expiry as string) || null,
    workPermitExpiry: (r.work_permit_expiry as string) || null,
    lmiaNumber: (r.lmia_number as string) || null,
    lmiaExpiry: (r.lmia_expiry as string) || null,
    contractExpiry: (r.contract_expiry as string) || null,
    cowanCertNumber: (r.cowan_cert_number as string) || null,
    cowanCertExpiry: (r.cowan_cert_expiry as string) || null,
    visaExpiry: (r.visa_expiry as string) || null,
  }));
  const otherRows = (db.prepare(`SELECT id, employee_id, doc_type, doc_number, expiry_date, notes FROM employee_documents`).all() as Record<string, unknown>[]).map(r => ({
    id: r.id as string,
    employeeId: r.employee_id as string,
    docType: r.doc_type as string,
    docNumber: (r.doc_number as string) || null,
    expiryDate: (r.expiry_date as string) || null,
    notes: (r.notes as string) || null,
  })) as OtherDocRow[];
  const renewalRows = (db.prepare(`SELECT employee_id, doc_key, status, reference, notes, updated_at, updated_by FROM document_renewals`).all() as Record<string, unknown>[]).map(r => ({
    employeeId: r.employee_id as string,
    docKey: r.doc_key as string,
    status: (r.status as RenewalRow['status']) || 'VALID',
    reference: (r.reference as string) || null,
    notes: (r.notes as string) || null,
    updatedAt: r.updated_at as string,
    updatedBy: (r.updated_by as string) || null,
  })) as RenewalRow[];
  return buildDocumentItems(employees, otherRows, renewalRows, today);
}

/** Sends an immediate in-app + push + email reminder to one employee about a document. */
export async function sendEmployeeDocReminder(item: DocumentItem): Promise<{ emailed: boolean }> {
  const isExpired = !!item.expiryDate && item.daysLeft !== null && item.daysLeft < 0;
  const when = item.expiryDate
    ? isExpired
      ? `expired ${-item.daysLeft!} day${-item.daysLeft! === 1 ? '' : 's'} ago (${fmtDate(item.expiryDate)})`
      : item.daysLeft === 0
        ? `expires today (${fmtDate(item.expiryDate)})`
        : `expires in ${item.daysLeft} day${item.daysLeft === 1 ? '' : 's'} (${fmtDate(item.expiryDate)})`
    : 'is missing an expiry date on file';
  const title = isExpired
    ? `Action required: ${item.docLabel} expired`
    : item.expiryDate
      ? `${item.docLabel} expiry reminder`
      : `Please update your ${item.docLabel}`;
  const base = isExpired
    ? `Your ${item.docLabel} ${when} and no renewal status has been recorded yet. Please open My Profile to update your Renewal Status and Application / LMIA Reference #, or enter the new expiry date once renewed and send a copy to HR.`
    : `Your ${item.docLabel} ${when}. Please open My Profile to update your Renewal Status and Application / LMIA Reference # if you have started renewing, or bring/send the renewed copy to HR and update the date.`;
  const now = new Date().toISOString();

  db.prepare(`INSERT INTO employee_notices (id, employee_id, kind, title, message, leave_request_id, created_at) VALUES (?, ?, 'DOCUMENT_EXPIRY', ?, ?, NULL, ?)`)
    .run(uuidv4(), item.employeeId, title, base, now);
  notifyUserPush(item.employeeId, title, base);

  let emailed = false;
  if (mailEnabled() && process.env.NOTIFY_EMPLOYEE !== 'false' && item.email && /^\S+@\S+\.\S+$/.test(item.email)) {
    const link = (process.env.APP_URL || 'https://tarashub-2026.github.io/hollandia-hr/').trim();
    const rows: [string, string][] = [
      ['Document', item.docLabel],
      ...(item.docNumber ? [['Document #', item.docNumber] as [string, string]] : []),
      ['Expiry date', item.expiryDate ? fmtDate(item.expiryDate) : 'Missing'],
      ['Renewal status', item.renewalStatus === 'IN_PROGRESS' ? 'Renewal Started' : item.renewalStatus === 'SUBMITTED' ? 'Submitted / Maintained Status' : 'Not filled in'],
    ];
    const m = layout(title, rows, `Hi ${firstName(item.employeeName)}, ${base}`, 'Open My Profile', link);
    emailed = await sendMail({ to: item.email, subject: title, ...m });
  }
  return { emailed };
}

/** Builds and sends the HR Weekly Document Compliance Digest email + push. */
export function sendHrDocumentDigest(opts: { force?: boolean } = {}): { sent: boolean; reason?: string; summary: ReturnType<typeof summarizeCompliance> } {
  const today = todayInBC();
  const weekKey = isoWeekKey(today);
  const items = loadAllDocumentItems(false, today);
  const summary = summarizeCompliance(items);

  if (!opts.force) {
    const already = db.prepare(`SELECT 1 FROM document_reminders_sent WHERE kind = 'HR_DIGEST' AND stage = ?`).get(weekKey);
    if (already) return { sent: false, reason: 'already_sent', summary };
  }

  const actionable = items.filter(i => i.urgency !== 'ok' && i.renewalStatus === 'VALID');
  if (!opts.force && actionable.length === 0) {
    return { sent: false, reason: 'nothing_due', summary };
  }

  const fmtList = (list: DocumentItem[]) => list.length === 0 ? 'None' : list.slice(0, 12).map(i =>
    `${i.employeeName} — ${i.docLabel}${i.expiryDate ? ` (${fmtDate(i.expiryDate)})` : ' (missing)'}`,
  ).join('; ') + (list.length > 12 ? ` (+${list.length - 12} more)` : '');

  const expired = actionable.filter(i => i.urgency === 'expired');
  const critical = actionable.filter(i => i.urgency === 'critical');
  const urgent = actionable.filter(i => i.urgency === 'urgent');
  const warning = actionable.filter(i => i.urgency === 'warning');
  const missing = actionable.filter(i => i.urgency === 'missing');

  const rows: [string, string][] = [
    ['Expired', `${expired.length}${expired.length ? `: ${fmtList(expired)}` : ''}`],
    ['Critical (≤30d / ≤14d)', `${critical.length}${critical.length ? `: ${fmtList(critical)}` : ''}`],
    ['Urgent (≤90d / ≤60d)', `${urgent.length}${urgent.length ? `: ${fmtList(urgent)}` : ''}`],
    ['Early warning (≤180d)', `${warning.length}`],
    ['Missing dates (active TFW)', `${missing.length}`],
    ['Renewals in progress', `${summary.inRenewal}`],
  ];

  const subject = `Weekly Document Expiry Digest (${today}): ${expired.length} expired, ${critical.length} critical, ${urgent.length} urgent`;
  const intro = `Here is this week's Hollandia HR document compliance summary for active employees (excluding items already marked In Progress or Submitted).`;
  notifyHrEmail(subject, 'Weekly Document Expiry Digest', intro, rows, 'Open Document Compliance');
  notifyAdminsPush('Weekly Document Expiry Digest', `${expired.length} expired, ${critical.length} critical, ${urgent.length} urgent, ${missing.length} missing.`);

  db.prepare(`INSERT INTO document_reminders_sent (id, kind, employee_id, doc_key, expiry_date, stage, sent_at) VALUES (?, 'HR_DIGEST', NULL, NULL, NULL, ?, ?)`)
    .run(uuidv4(), opts.force ? `${weekKey}-manual-${Date.now()}` : weekKey, new Date().toISOString());
  logAudit(null, 'DOC_DIGEST_SENT', { targetType: 'document', targetName: weekKey, details: `${expired.length} expired, ${critical.length} critical, ${urgent.length} urgent, ${missing.length} missing` });

  return { sent: true, summary };
}

/** Runs daily employee reminders for documents hitting a milestone (90d/60d/30d/14d/expired), skipping documents already in renewal.
 *  Expired documents without a filled renewal status repeat weekly (EXPIRED:<ISO-week>) until updated. */
export async function runEmployeeDocumentReminders(): Promise<number> {
  const today = todayInBC();
  const weekKey = isoWeekKey(today);
  const items = loadAllDocumentItems(false, today);
  const check = db.prepare(`SELECT 1 FROM document_reminders_sent WHERE kind = 'EMPLOYEE' AND employee_id = ? AND doc_key = ? AND expiry_date = ? AND stage = ?`);
  const record = db.prepare(`INSERT INTO document_reminders_sent (id, kind, employee_id, doc_key, expiry_date, stage, sent_at) VALUES (?, 'EMPLOYEE', ?, ?, ?, ?, ?)`);

  let sent = 0;
  for (const item of items) {
    if (!item.expiryDate || item.renewalStatus !== 'VALID') continue;
    // Employee reminders fire at 90d, 60d, 30d, 14d, or EXPIRED (keep 180d/120d for HR planning so employees aren't alerted too early).
    const baseStage = reminderStageFor(item.docCategory, item.daysLeft);
    if (!baseStage || baseStage === '180d' || baseStage === '120d') continue;
    // Expired documents with no renewal status repeat once per ISO week until the employee or HR fills in the renewal status or new expiry date.
    const stage = baseStage === 'EXPIRED' ? `EXPIRED:${weekKey}` : baseStage;
    if (check.get(item.employeeId, item.docKey, item.expiryDate, stage)) continue;

    const { emailed } = await sendEmployeeDocReminder(item);
    record.run(uuidv4(), item.employeeId, item.docKey, item.expiryDate, stage, new Date().toISOString());
    sent++;
    if (emailed) await new Promise(r => setTimeout(r, 600));
  }
  return sent;
}

export function startDocumentReminders(): void {
  const tick = () => {
    try {
      if (hourInBC() < SEND_AFTER_HOUR) return;
      // Monday morning: weekly HR digest
      if (weekdayInBC() === 'Mon') {
        const res = sendHrDocumentDigest();
        if (res.sent) console.log(`[doc-reminders] Weekly HR digest sent.`);
      }
      // Every morning: employee milestone reminders
      void runEmployeeDocumentReminders().then(n => {
        if (n > 0) console.log(`[doc-reminders] Sent ${n} employee document reminder(s).`);
      }).catch(e => console.warn('[doc-reminders] employee reminders error:', e instanceof Error ? e.message : e));
    } catch (e) {
      console.warn('[doc-reminders] tick error:', e instanceof Error ? e.message : e);
    }
  };
  setTimeout(tick, 15000);
  setInterval(tick, CHECK_EVERY_MS);
}
