import { api } from './client';

export type CoreDocKey = 'work_permit' | 'lmia' | 'passport' | 'visa' | 'contract' | 'cowan';
export type RenewalStatus = 'VALID' | 'IN_PROGRESS' | 'SUBMITTED';
export type Urgency = 'expired' | 'critical' | 'urgent' | 'warning' | 'ok' | 'missing';

export interface DocumentItem {
  employeeId: string;
  employeeName: string;
  employeeNumber: string | null;
  email: string | null;
  department: string;
  immigrationStatus: string | null;
  active: boolean;
  docKey: string;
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

export interface DocEmployeeOption {
  id: string;
  name: string;
  employeeNumber: string | null;
  department: string;
  immigrationStatus: string | null;
  active: number;
}

export interface DocumentDashboardResponse {
  today: string;
  items: DocumentItem[];
  summary: ComplianceSummary;
  mailEnabled: boolean;
  lastDigestAt: string | null;
  employees: DocEmployeeOption[];
}

export const documentsApi = {
  list: (includeInactive = false) =>
    api.get<DocumentDashboardResponse>('/api/documents', { params: { includeInactive } }).then(r => r.data),
  my: () =>
    api.get<{ items: DocumentItem[]; today: string }>('/api/documents/my').then(r => r.data),
  updateMyRenewal: (
    docKey: string,
    payload: { renewalStatus: RenewalStatus; renewalReference?: string | null },
  ) => api.put<{ ok: boolean; item: DocumentItem | null }>(`/api/documents/my/${encodeURIComponent(docKey)}`, payload).then(r => r.data),
  update: (
    employeeId: string,
    docKey: string,
    payload: {
      expiryDate?: string | null;
      docNumber?: string | null;
      docType?: string;
      docNotes?: string | null;
      renewalStatus?: RenewalStatus;
      renewalReference?: string | null;
      renewalNotes?: string | null;
      markRenewed?: boolean;
    },
  ) => api.put<{ ok: boolean; item: DocumentItem | null }>(`/api/documents/${encodeURIComponent(employeeId)}/${encodeURIComponent(docKey)}`, payload).then(r => r.data),
  addOther: (employeeId: string, payload: { docType: string; docNumber?: string; expiryDate?: string; notes?: string }) =>
    api.post<{ ok: boolean; id: string; item: DocumentItem | null }>(`/api/documents/${encodeURIComponent(employeeId)}/other`, payload).then(r => r.data),
  deleteOther: (id: string) =>
    api.delete<{ ok: boolean }>(`/api/documents/other/${encodeURIComponent(id)}`).then(r => r.data),
  sendDigest: () =>
    api.post<{ sent: boolean; mailEnabled: boolean; summary: ComplianceSummary }>('/api/documents/send-digest').then(r => r.data),
  remind: (employeeId: string, docKey: string) =>
    api.post<{ ok: boolean; emailed: boolean }>(`/api/documents/${encodeURIComponent(employeeId)}/${encodeURIComponent(docKey)}/remind`).then(r => r.data),
};
