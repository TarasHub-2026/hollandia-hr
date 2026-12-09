/**
 * Pure compliance rules for employee documents (kept free of Express and SQLite so it can be unit-tested).
 *
 * Tiered thresholds by document type:
 *  - Work Permit & LMIA:     warning <= 180d (6 mo), urgent <= 90d, critical <= 30d
 *  - Passport & Visa:        warning <= 180d (6 mo), urgent <= 90d, critical <= 30d
 *  - Employment Contract:    warning <=  90d,        urgent <= 60d, critical <= 30d
 *  - Cowan Insurance & Other: warning <= 60d,        urgent <= 30d, critical <= 14d
 */

export type CoreDocKey = 'work_permit' | 'lmia' | 'passport' | 'visa' | 'contract' | 'cowan';
export type RenewalStatus = 'VALID' | 'IN_PROGRESS' | 'SUBMITTED';
export type Urgency = 'expired' | 'critical' | 'urgent' | 'warning' | 'ok' | 'missing';

export interface Thresholds { warning: number; urgent: number; critical: number; reminderDays: number[] }

export const DOC_THRESHOLDS: Record<CoreDocKey | 'other', Thresholds> = {
  work_permit: { warning: 180, urgent: 90, critical: 30, reminderDays: [180, 120, 90, 60, 30, 0] },
  lmia:        { warning: 180, urgent: 90, critical: 30, reminderDays: [180, 120, 90, 60, 30, 0] },
  passport:    { warning: 180, urgent: 90, critical: 30, reminderDays: [180, 90, 60, 30, 0] },
  visa:        { warning: 180, urgent: 90, critical: 30, reminderDays: [180, 90, 60, 30, 0] },
  contract:    { warning: 90,  urgent: 60, critical: 30, reminderDays: [90, 60, 30, 0] },
  cowan:       { warning: 60,  urgent: 30, critical: 14, reminderDays: [60, 30, 14, 0] },
  other:       { warning: 60,  urgent: 30, critical: 14, reminderDays: [60, 30, 14, 0] },
};

export const CORE_DOC_META: Record<CoreDocKey, { label: string; tfwOnly: boolean; requiredForTfw: boolean }> = {
  work_permit: { label: 'Work Permit',          tfwOnly: true,  requiredForTfw: true },
  lmia:        { label: 'LMIA',                 tfwOnly: true,  requiredForTfw: true },
  passport:    { label: 'Passport',             tfwOnly: true,  requiredForTfw: true },
  visa:        { label: 'Visa',                 tfwOnly: true,  requiredForTfw: false },
  contract:    { label: 'Employment Contract',  tfwOnly: false, requiredForTfw: false },
  cowan:       { label: 'Cowan Insurance',      tfwOnly: true,  requiredForTfw: true },
};

export interface EmployeeDocSource {
  id: string;
  name: string;
  employeeNumber: string | null;
  email: string | null;
  department: string;
  immigrationStatus: string | null;
  active: boolean;
  passportNumber: string | null;
  passportExpiry: string | null;
  workPermitExpiry: string | null;
  lmiaNumber: string | null;
  lmiaExpiry: string | null;
  contractExpiry: string | null;
  cowanCertNumber: string | null;
  cowanCertExpiry: string | null;
  visaExpiry: string | null;
}

export interface OtherDocRow {
  id: string;
  employeeId: string;
  docType: string;
  docNumber: string | null;
  expiryDate: string | null;
  notes: string | null;
}

export interface RenewalRow {
  employeeId: string;
  docKey: string;
  status: RenewalStatus;
  reference: string | null;
  notes: string | null;
  updatedAt: string;
  updatedBy: string | null;
}

export interface DocumentItem {
  employeeId: string;
  employeeName: string;
  employeeNumber: string | null;
  email: string | null;
  department: string;
  immigrationStatus: string | null;
  active: boolean;
  docKey: string;         // CoreDocKey or 'other:<id>'
  docCategory: CoreDocKey | 'other';
  otherId: string | null;
  docLabel: string;
  docNumber: string | null;
  expiryDate: string | null;
  daysLeft: number | null;
  urgency: Urgency;
  renewalStatus: RenewalStatus;
  renewalReference: string | null;
  renewalNotes: string | null;
  renewalUpdatedAt: string | null;
  renewalUpdatedBy: string | null;
  docNotes: string | null;
}

export interface ComplianceSummary {
  total: number;
  expired: number;
  critical: number;
  urgent: number;
  warning: number;
  missing: number;
  inRenewal: number;
  ok: number;
  actionNeeded: number;
}

const toUtcDay = (iso: string): number => {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((toUtcDay(toIso) - toUtcDay(fromIso)) / 86400000);
}

export function classifyUrgency(category: CoreDocKey | 'other', expiryDate: string | null, todayIso: string): { urgency: Urgency; daysLeft: number | null } {
  if (!expiryDate) return { urgency: 'missing', daysLeft: null };
  const days = daysBetween(todayIso, expiryDate);
  const t = DOC_THRESHOLDS[category];
  if (days < 0) return { urgency: 'expired', daysLeft: days };
  if (days <= t.critical) return { urgency: 'critical', daysLeft: days };
  if (days <= t.urgent) return { urgency: 'urgent', daysLeft: days };
  if (days <= t.warning) return { urgency: 'warning', daysLeft: days };
  return { urgency: 'ok', daysLeft: days };
}

/**
 * Returns the reminder stage (e.g. 'EXPIRED', '30d', '60d', '90d') if this document is currently inside a reminder window.
 * Used by the automated daily employee reminder job.
 */
export function reminderStageFor(category: CoreDocKey | 'other', daysLeft: number | null): string | null {
  if (daysLeft === null) return null;
  if (daysLeft < 0) return 'EXPIRED';
  // Match the tightest milestone the document has crossed (e.g. 25 days left -> '30d', 58 days left -> '60d').
  const milestones = [...DOC_THRESHOLDS[category].reminderDays].filter(d => d > 0).sort((a, b) => a - b);
  for (const m of milestones) {
    if (daysLeft <= m) return `${m}d`;
  }
  return null;
}

const URGENCY_RANK: Record<Urgency, number> = {
  expired: 0,
  critical: 1,
  urgent: 2,
  warning: 3,
  missing: 4,
  ok: 5,
};

export function buildDocumentItems(
  employees: EmployeeDocSource[],
  otherDocs: OtherDocRow[],
  renewals: RenewalRow[],
  todayIso: string,
): DocumentItem[] {
  const renewalMap = new Map<string, RenewalRow>();
  for (const r of renewals) renewalMap.set(`${r.employeeId}|${r.docKey}`, r);

  const otherByEmp = new Map<string, OtherDocRow[]>();
  for (const o of otherDocs) {
    const list = otherByEmp.get(o.employeeId) || [];
    list.push(o);
    otherByEmp.set(o.employeeId, list);
  }

  const items: DocumentItem[] = [];
  const push = (
    emp: EmployeeDocSource,
    docKey: string,
    docCategory: CoreDocKey | 'other',
    otherId: string | null,
    docLabel: string,
    docNumber: string | null,
    expiryDate: string | null,
    docNotes: string | null,
  ) => {
    const ren = renewalMap.get(`${emp.id}|${docKey}`);
    const { urgency, daysLeft } = classifyUrgency(docCategory, expiryDate, todayIso);
    items.push({
      employeeId: emp.id,
      employeeName: emp.name,
      employeeNumber: emp.employeeNumber,
      email: emp.email,
      department: emp.department,
      immigrationStatus: emp.immigrationStatus,
      active: emp.active,
      docKey,
      docCategory,
      otherId,
      docLabel,
      docNumber,
      expiryDate,
      daysLeft,
      urgency,
      renewalStatus: ren?.status ?? 'VALID',
      renewalReference: ren?.reference ?? null,
      renewalNotes: ren?.notes ?? null,
      renewalUpdatedAt: ren?.updatedAt ?? null,
      renewalUpdatedBy: ren?.updatedBy ?? null,
      docNotes,
    });
  };

  for (const emp of employees) {
    const isTfw = emp.immigrationStatus === 'TFW';
    const coreSpecs: { key: CoreDocKey; num: string | null; exp: string | null }[] = [
      { key: 'work_permit', num: null, exp: emp.workPermitExpiry },
      { key: 'lmia',        num: emp.lmiaNumber, exp: emp.lmiaExpiry },
      { key: 'passport',    num: emp.passportNumber, exp: emp.passportExpiry },
      { key: 'visa',        num: null, exp: emp.visaExpiry },
      { key: 'contract',    num: null, exp: emp.contractExpiry },
      { key: 'cowan',       num: emp.cowanCertNumber, exp: emp.cowanCertExpiry },
    ];
    for (const spec of coreSpecs) {
      const meta = CORE_DOC_META[spec.key];
      const hasData = !!(spec.exp || spec.num);
      const hasRenewal = renewalMap.has(`${emp.id}|${spec.key}`);
      // Show if it has a date/number/renewal, OR if it's a required TFW document on an active TFW employee (so missing dates are caught).
      if (hasData || hasRenewal || (isTfw && emp.active && meta.requiredForTfw)) {
        push(emp, spec.key, spec.key, null, meta.label, spec.num, spec.exp, null);
      }
    }
    for (const o of otherByEmp.get(emp.id) || []) {
      push(emp, `other:${o.id}`, 'other', o.id, o.docType, o.docNumber, o.expiryDate, o.notes);
    }
  }

  return items.sort((a, b) =>
    URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency]
    || (a.daysLeft ?? 99999) - (b.daysLeft ?? 99999)
    || a.employeeName.localeCompare(b.employeeName)
    || a.docLabel.localeCompare(b.docLabel),
  );
}

export function summarizeCompliance(items: DocumentItem[]): ComplianceSummary {
  const s: ComplianceSummary = { total: items.length, expired: 0, critical: 0, urgent: 0, warning: 0, missing: 0, inRenewal: 0, ok: 0, actionNeeded: 0 };
  for (const it of items) {
    if (it.renewalStatus === 'IN_PROGRESS' || it.renewalStatus === 'SUBMITTED') s.inRenewal++;
    s[it.urgency]++;
    // Action needed = expired/critical/urgent/missing when NOT already in renewal
    if ((it.urgency === 'expired' || it.urgency === 'critical' || it.urgency === 'urgent') && it.renewalStatus === 'VALID') {
      s.actionNeeded++;
    }
  }
  return s;
}
