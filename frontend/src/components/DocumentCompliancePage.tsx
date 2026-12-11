import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ShieldAlert, ShieldCheck, AlertTriangle, Clock, FileWarning, RefreshCw, Plus, Search,
  Download, Printer, Mail, Bell, CheckCircle2, Edit3, Trash2, X, FileCheck2,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { DEPARTMENT_LABELS } from '../types';
import type { Department } from '../types';
import { documentsApi } from '../api/documents';
import type {
  DocumentItem, DocumentDashboardResponse, CoreDocKey, RenewalStatus, Urgency,
} from '../api/documents';

const errMsg = (e: unknown, d: string) =>
  (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e instanceof Error ? e.message : d);

const fmtDate = (iso: string | null) => {
  if (!iso) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-CA', { year: 'numeric', month: 'short', day: 'numeric' });
};

const daysText = (item: DocumentItem) => {
  if (!item.expiryDate || item.daysLeft === null) return 'Missing date';
  if (item.daysLeft < 0) return `Expired ${-item.daysLeft}d ago`;
  if (item.daysLeft === 0) return 'Expires today';
  return `${item.daysLeft}d left`;
};

const URGENCY_BADGE: Record<Urgency, { label: string; cls: string }> = {
  expired:  { label: 'Expired',       cls: 'bg-red-600 text-white border-red-700' },
  critical: { label: 'Critical',      cls: 'bg-red-100 text-red-800 border-red-300' },
  urgent:   { label: 'Urgent',        cls: 'bg-orange-100 text-orange-800 border-orange-300' },
  warning:  { label: 'Expiring Soon', cls: 'bg-amber-100 text-amber-800 border-amber-300' },
  missing:  { label: 'Missing Date',  cls: 'bg-gray-200 text-gray-800 border-gray-300' },
  ok:       { label: 'Valid',         cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
};

const RENEWAL_BADGE: Record<RenewalStatus, { label: string; cls: string }> = {
  VALID:       { label: 'Not in renewal', cls: 'text-gray-400' },
  IN_PROGRESS: { label: 'Renewal Started', cls: 'bg-blue-50 text-blue-700 border border-blue-200 px-2 py-0.5 rounded-full font-semibold' },
  SUBMITTED:   { label: 'Submitted / Pending', cls: 'bg-indigo-50 text-indigo-700 border border-indigo-200 px-2 py-0.5 rounded-full font-semibold' },
};

const OTHER_PRESETS = [
  'SIN Expiry (9-series)',
  "Driver's Licence",
  'Pesticide Applicator Certificate',
  'Forklift Certificate',
  'First Aid Certificate',
  'MSP / BC Health Card',
  'Housing Agreement',
  'WHMIS Certificate',
];

const CORE_ADD_OPTIONS: { key: CoreDocKey; label: string }[] = [
  { key: 'contract',    label: 'Employment Contract' },
  { key: 'lmia',        label: 'LMIA' },
  { key: 'work_permit', label: 'Work Permit' },
  { key: 'passport',    label: 'Passport' },
  { key: 'visa',        label: 'Visa' },
  { key: 'cowan',       label: 'Cowan Insurance' },
];

type BucketFilter = 'all' | 'action' | 'expired' | 'critical' | 'urgent' | 'warning' | 'missing' | 'inRenewal' | 'ok';

export default function DocumentCompliancePage() {
  const { can } = useAuth();
  const canEdit = can('employees', 'edit');

  const [data, setData] = useState<DocumentDashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [includeInactive, setIncludeInactive] = useState(false);
  const [bucket, setBucket] = useState<BucketFilter>('action');
  const [docType, setDocType] = useState<string>('all');
  const [dept, setDept] = useState<string>('all');
  const [imm, setImm] = useState<string>('all');
  const [q, setQ] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [editing, setEditing] = useState<DocumentItem | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await documentsApi.list(includeInactive));
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e, 'Could not load document compliance data.') });
    } finally {
      setLoading(false);
    }
  }, [includeInactive]);

  useEffect(() => { load(); }, [load]);

  const departments = useMemo(() => {
    if (!data) return [];
    return [...new Set(data.items.map(i => i.department))].sort();
  }, [data]);

  const filtered = useMemo(() => {
    if (!data) return [];
    const term = q.trim().toLowerCase();
    return data.items.filter(it => {
      if (bucket === 'action' && !(it.urgency !== 'ok' && it.renewalStatus === 'VALID')) return false;
      if (bucket === 'expired' && it.urgency !== 'expired') return false;
      if (bucket === 'critical' && it.urgency !== 'critical') return false;
      if (bucket === 'urgent' && it.urgency !== 'urgent') return false;
      if (bucket === 'warning' && it.urgency !== 'warning') return false;
      if (bucket === 'missing' && it.urgency !== 'missing') return false;
      if (bucket === 'inRenewal' && it.renewalStatus === 'VALID') return false;
      if (bucket === 'ok' && it.urgency !== 'ok') return false;

      if (docType !== 'all' && it.docCategory !== docType) return false;
      if (dept !== 'all' && it.department !== dept) return false;
      if (imm === 'TFW' && it.immigrationStatus !== 'TFW') return false;
      if (imm === 'NON_TFW' && it.immigrationStatus === 'TFW') return false;

      if (term) {
        const hay = `${it.employeeName} ${it.employeeNumber || ''} ${it.docLabel} ${it.docNumber || ''} ${it.renewalReference || ''} ${it.renewalNotes || ''}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      return true;
    });
  }, [data, bucket, docType, dept, imm, q]);

  const sendDigestNow = async () => {
    setBusyKey('digest'); setMsg(null);
    try {
      const r = await documentsApi.sendDigest();
      setMsg({
        ok: true,
        text: r.mailEnabled
          ? `HR Document Digest sent (${r.summary.expired} expired, ${r.summary.critical} critical, ${r.summary.urgent} urgent, ${r.summary.missing} missing).`
          : 'HR Document Digest pushed to subscribed admin devices (email is not configured on the server yet).',
      });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e, 'Could not send HR digest.') });
    } finally {
      setBusyKey(null);
    }
  };

  const remindOne = async (it: DocumentItem) => {
    const key = `${it.employeeId}|${it.docKey}`;
    setBusyKey(key); setMsg(null);
    try {
      const r = await documentsApi.remind(it.employeeId, it.docKey);
      setMsg({
        ok: true,
        text: `Reminder sent to ${it.employeeName} for ${it.docLabel} (${r.emailed ? 'in-app notice, push & email' : 'in-app notice & push'}).`,
      });
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e, 'Could not send reminder.') });
    } finally {
      setBusyKey(null);
    }
  };

  const deleteOther = async (it: DocumentItem) => {
    if (!it.otherId || !confirm(`Delete "${it.docLabel}" for ${it.employeeName}?`)) return;
    setBusyKey(`${it.employeeId}|${it.docKey}`); setMsg(null);
    try {
      await documentsApi.deleteOther(it.otherId);
      setMsg({ ok: true, text: `Removed "${it.docLabel}" for ${it.employeeName}.` });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e, 'Could not delete document.') });
    } finally {
      setBusyKey(null);
    }
  };

  const exportCsv = () => {
    if (!filtered.length) return;
    const head = ['Employee', 'Employee #', 'Department', 'Status', 'Document', 'Document #', 'Expiry Date', 'Days Left', 'Urgency', 'Renewal Status', 'Renewal Ref', 'Notes'];
    const lines = filtered.map(it => [
      it.employeeName, it.employeeNumber || '', DEPARTMENT_LABELS[it.department as Department] || it.department,
      it.immigrationStatus || '', it.docLabel, it.docNumber || '', it.expiryDate || '',
      it.daysLeft ?? '', URGENCY_BADGE[it.urgency].label, RENEWAL_BADGE[it.renewalStatus].label,
      it.renewalReference || '', it.renewalNotes || it.docNotes || '',
    ]);
    const csv = [head, ...lines].map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `document-compliance-${data?.today || 'report'}.csv`;
    a.click(); URL.revokeObjectURL(a.href);
  };

  const s = data?.summary;

  return (
    <div className="p-4 md:p-8 max-w-7xl mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl md:text-4xl font-bold text-gray-900 flex items-center gap-2">
            <FileCheck2 size={28} className="text-brand-600" /> Document Expiry Monitor
          </h1>
          <p className="text-gray-500 text-sm mt-1">
            Track Work Permits, LMIAs, Passports, Visas, Employment Contracts, Cowan Insurance, and all other employee documents.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 print:hidden">
          {canEdit && (
            <button className="btn-primary" onClick={() => setAdding(true)}>
              <Plus size={15} /> Add Document
            </button>
          )}
          {canEdit && (
            <button className="btn-secondary" disabled={busyKey === 'digest'} onClick={sendDigestNow} title="Email & push the HR compliance summary now">
              <Mail size={14} /> {busyKey === 'digest' ? 'Sending…' : 'Send HR Digest'}
            </button>
          )}
          <button className="btn-secondary" onClick={exportCsv} disabled={!filtered.length}><Download size={14} /> CSV</button>
          <button className="btn-secondary" onClick={() => window.print()}><Printer size={14} /> Print</button>
          <button className="btn-secondary" onClick={load}><RefreshCw size={14} className={loading ? 'animate-spin' : ''} /></button>
        </div>
      </div>

      {/* Automation info bar */}
      <div className="rounded-lg bg-brand-50 border border-brand-200 px-4 py-2.5 text-xs text-brand-900 flex flex-wrap items-center gap-x-4 gap-y-1 print:hidden">
        <span><strong>Automated alerts active:</strong> Weekly HR digest every Monday morning + employee reminders at 90d, 60d, 30d &amp; expiry, repeating weekly while expired if Renewal Status is not filled in (paused automatically once marked <em>Renewal Started</em> or <em>Submitted</em>).</span>
        {data?.lastDigestAt && <span className="ml-auto text-brand-700">Last HR digest: {new Date(data.lastDigestAt).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' })}</span>}
      </div>

      {msg && (
        <div className={`p-3 rounded-lg text-sm border flex items-center justify-between gap-2 print:hidden ${msg.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-700'}`}>
          <span>{msg.text}</span>
          <button onClick={() => setMsg(null)} className="opacity-60 hover:opacity-100"><X size={14} /></button>
        </div>
      )}

      {/* Summary KPI cards (click any to filter) */}
      {s && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <KpiCard active={bucket === 'expired'} onClick={() => setBucket(bucket === 'expired' ? 'all' : 'expired')}
            icon={<ShieldAlert size={18} />} tone="bg-red-100 text-red-700" border="border-l-red-600"
            label="Expired" value={s.expired} />
          <KpiCard active={bucket === 'critical'} onClick={() => setBucket(bucket === 'critical' ? 'all' : 'critical')}
            icon={<AlertTriangle size={18} />} tone="bg-red-50 text-red-600" border="border-l-red-400"
            label="Critical (≤30d)" value={s.critical} />
          <KpiCard active={bucket === 'urgent'} onClick={() => setBucket(bucket === 'urgent' ? 'all' : 'urgent')}
            icon={<Clock size={18} />} tone="bg-orange-100 text-orange-700" border="border-l-orange-500"
            label="Urgent (≤90d)" value={s.urgent} />
          <KpiCard active={bucket === 'warning'} onClick={() => setBucket(bucket === 'warning' ? 'all' : 'warning')}
            icon={<FileWarning size={18} />} tone="bg-amber-100 text-amber-700" border="border-l-amber-400"
            label="Early Warning" value={s.warning} />
          <KpiCard active={bucket === 'missing'} onClick={() => setBucket(bucket === 'missing' ? 'all' : 'missing')}
            icon={<FileWarning size={18} />} tone="bg-gray-200 text-gray-700" border="border-l-gray-500"
            label="Missing Date" value={s.missing} />
          <KpiCard active={bucket === 'inRenewal'} onClick={() => setBucket(bucket === 'inRenewal' ? 'all' : 'inRenewal')}
            icon={<ShieldCheck size={18} />} tone="bg-blue-100 text-blue-700" border="border-l-blue-500"
            label="In Renewal" value={s.inRenewal} />
        </div>
      )}

      {/* Filters */}
      <div className="card p-3 md:p-4 space-y-3 print:hidden">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap rounded-lg overflow-hidden border border-gray-200 text-xs font-semibold">
            {([
              ['action', `Needs Attention (${s ? s.expired + s.critical + s.urgent + s.warning + s.missing - (data?.items.filter(i => i.urgency !== 'ok' && i.renewalStatus !== 'VALID').length || 0) : 0})`],
              ['all', `All (${s?.total ?? 0})`],
              ['inRenewal', `In Renewal (${s?.inRenewal ?? 0})`],
              ['ok', `Valid (${s?.ok ?? 0})`],
            ] as [BucketFilter, string][]).map(([id, label]) => (
              <button key={id} onClick={() => setBucket(id)}
                className={`px-3 py-1.5 border-r last:border-r-0 border-gray-200 ${bucket === id ? 'bg-brand-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}>
                {label}
              </button>
            ))}
          </div>
          <label className="ml-auto text-xs text-gray-600 flex items-center gap-1.5">
            <input type="checkbox" checked={includeInactive} onChange={e => setIncludeInactive(e.target.checked)} />
            Include inactive employees
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
          <div className="relative">
            <Search size={14} className="absolute left-3 top-2.5 text-gray-400" />
            <input className="form-input pl-8 text-xs" placeholder="Search employee, #, doc, reference…" value={q} onChange={e => setQ(e.target.value)} />
          </div>
          <select className="form-select text-xs" value={docType} onChange={e => setDocType(e.target.value)}>
            <option value="all">All document types</option>
            <option value="work_permit">Work Permit</option>
            <option value="lmia">LMIA</option>
            <option value="passport">Passport</option>
            <option value="visa">Visa</option>
            <option value="contract">Employment Contract</option>
            <option value="cowan">Cowan Insurance</option>
            <option value="other">Other Documents</option>
          </select>
          <select className="form-select text-xs" value={dept} onChange={e => setDept(e.target.value)}>
            <option value="all">All departments</option>
            {departments.map(d => <option key={d} value={d}>{DEPARTMENT_LABELS[d as Department] || d}</option>)}
          </select>
          <select className="form-select text-xs" value={imm} onChange={e => setImm(e.target.value)}>
            <option value="all">All employees (TFW &amp; Non-TFW)</option>
            <option value="TFW">TFW only</option>
            <option value="NON_TFW">Non-TFW only</option>
          </select>
        </div>
      </div>

      {/* Table */}
      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b border-gray-200 text-left text-xs text-gray-500 uppercase">
              <tr>
                <th className="px-4 py-2.5">Employee</th>
                <th className="px-3 py-2.5">Document</th>
                <th className="px-3 py-2.5">Expiry Date</th>
                <th className="px-3 py-2.5">Urgency</th>
                <th className="px-3 py-2.5">Renewal Status</th>
                {canEdit && <th className="px-4 py-2.5 text-right print:hidden">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading && !data ? (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-gray-400">Loading documents…</td></tr>
              ) : filtered.length === 0 ? (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-gray-500">
                  <CheckCircle2 size={20} className="mx-auto mb-1 text-emerald-500" />
                  No documents match this filter.
                </td></tr>
              ) : filtered.map(it => {
                const ub = URGENCY_BADGE[it.urgency];
                const rb = RENEWAL_BADGE[it.renewalStatus];
                const k = `${it.employeeId}|${it.docKey}`;
                return (
                  <tr key={k} className={!it.active ? 'bg-gray-50/70 opacity-70' : it.urgency === 'expired' && it.renewalStatus === 'VALID' ? 'bg-red-50/40' : ''}>
                    <td className="px-4 py-2.5">
                      <p className="font-semibold text-gray-900">{it.employeeName}{!it.active && <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-gray-200 text-gray-600">Inactive</span>}</p>
                      <p className="text-[11px] text-gray-500">
                        {it.employeeNumber ? `#${it.employeeNumber} · ` : ''}{DEPARTMENT_LABELS[it.department as Department] || it.department}
                        {it.immigrationStatus === 'TFW' && <span className="ml-1.5 px-1.5 py-0.2 rounded bg-sky-50 text-sky-700 border border-sky-200 font-semibold">TFW</span>}
                      </p>
                    </td>
                    <td className="px-3 py-2.5">
                      <p className="font-medium text-gray-900">{it.docLabel}</p>
                      {it.docNumber && <p className="text-[11px] text-gray-500">#{it.docNumber}</p>}
                      {it.docNotes && <p className="text-[11px] text-gray-400 truncate max-w-[200px]" title={it.docNotes}>{it.docNotes}</p>}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <p className="font-medium text-gray-900">{fmtDate(it.expiryDate)}</p>
                      <p className={`text-[11px] font-semibold ${it.urgency === 'expired' || it.urgency === 'critical' ? 'text-red-600' : it.urgency === 'urgent' ? 'text-orange-600' : it.urgency === 'warning' ? 'text-amber-700' : 'text-gray-400'}`}>
                        {daysText(it)}
                      </p>
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${ub.cls}`}>{ub.label}</span>
                    </td>
                    <td className="px-3 py-2.5">
                      <span className={`text-xs ${rb.cls}`}>{rb.label}</span>
                      {it.renewalReference && <p className="text-[11px] text-gray-600 mt-0.5">Ref: {it.renewalReference}</p>}
                      {it.renewalNotes && <p className="text-[11px] text-gray-500 truncate max-w-[220px]" title={it.renewalNotes}>{it.renewalNotes}</p>}
                    </td>
                    {canEdit && (
                      <td className="px-4 py-2.5 text-right whitespace-nowrap print:hidden">
                        <div className="inline-flex items-center gap-1">
                          <button className="btn-secondary !py-1 !px-2 text-xs" onClick={() => setEditing(it)} title="Update expiry or renewal status">
                            <Edit3 size={12} /> Update
                          </button>
                          {it.active && it.urgency !== 'ok' && (
                            <button className="btn-secondary !py-1 !px-2 text-xs" disabled={busyKey === k} onClick={() => remindOne(it)} title="Send in-app, push & email reminder to employee">
                              <Bell size={12} /> {busyKey === k ? '…' : 'Remind'}
                            </button>
                          )}
                          {it.otherId && (
                            <button className="text-gray-400 hover:text-red-600 p-1" disabled={busyKey === k} onClick={() => deleteOther(it)} title="Delete custom document">
                              <Trash2 size={13} />
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="px-4 py-2 bg-gray-50 border-t border-gray-100 text-[11px] text-gray-500 flex flex-wrap justify-between gap-2">
          <span>Showing {filtered.length} of {data?.items.length ?? 0} tracked documents.</span>
          <span>Thresholds: Work Permit / LMIA / Passport / Visa (180d / 90d / 30d) · Contract (90d / 60d / 30d) · Cowan &amp; Other (60d / 30d / 14d).</span>
        </div>
      </div>

      {/* Update / Renew Modal */}
      {editing && (
        <UpdateDocumentModal
          item={editing}
          onClose={() => setEditing(null)}
          onSaved={async text => { setEditing(null); setMsg({ ok: true, text }); await load(); }}
        />
      )}

      {/* Add Document Modal */}
      {adding && data && (
        <AddDocumentModal
          employees={data.employees}
          onClose={() => setAdding(false)}
          onSaved={async text => { setAdding(false); setMsg({ ok: true, text }); await load(); }}
        />
      )}
    </div>
  );
}

function KpiCard({ active, onClick, icon, tone, border, label, value }: {
  active: boolean; onClick: () => void; icon: React.ReactNode; tone: string; border: string; label: string; value: number;
}) {
  return (
    <button type="button" onClick={onClick}
      className={`card p-3.5 text-left border-l-4 ${border} transition-all ${active ? 'ring-2 ring-brand-500 bg-brand-50/30' : 'hover:bg-gray-50'}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-gray-500">{label}</span>
        <span className={`p-1.5 rounded-lg ${tone}`}>{icon}</span>
      </div>
      <p className="text-2xl font-bold text-gray-900 mt-1">{value}</p>
    </button>
  );
}

function UpdateDocumentModal({ item, onClose, onSaved }: {
  item: DocumentItem; onClose: () => void; onSaved: (msg: string) => void;
}) {
  const [expiryDate, setExpiryDate] = useState(item.expiryDate ? item.expiryDate.slice(0, 10) : '');
  const [docNumber, setDocNumber] = useState(item.docNumber || '');
  const [docType, setDocType] = useState(item.docLabel);
  const [renewalStatus, setRenewalStatus] = useState<RenewalStatus>(item.renewalStatus);
  const [renewalReference, setRenewalReference] = useState(item.renewalReference || '');
  const [renewalNotes, setRenewalNotes] = useState(item.renewalNotes || '');
  const [markRenewed, setMarkRenewed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const hasNumberField = item.docCategory === 'lmia' || item.docCategory === 'passport' || item.docCategory === 'cowan' || item.docCategory === 'other';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(''); setSaving(true);
    try {
      await documentsApi.update(item.employeeId, item.docKey, {
        expiryDate: expiryDate || null,
        ...(hasNumberField ? { docNumber: docNumber || null } : {}),
        ...(item.docCategory === 'other' ? { docType } : {}),
        renewalStatus: markRenewed ? 'VALID' : renewalStatus,
        renewalReference: markRenewed ? null : (renewalReference || null),
        renewalNotes: renewalNotes || null,
        markRenewed,
      });
      onSaved(markRenewed
        ? `Marked ${item.docLabel} renewed for ${item.employeeName}.`
        : `Updated ${item.docLabel} for ${item.employeeName}.`);
    } catch (err) {
      setError(errMsg(err, 'Could not save changes.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-lg max-h-[92vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
          <div>
            <h2 className="font-bold text-gray-900 text-lg">{item.docLabel}</h2>
            <p className="text-xs text-gray-500">{item.employeeName}{item.employeeNumber ? ` (#${item.employeeNumber})` : ''}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={18} /></button>
        </div>
        <form onSubmit={submit} className="p-5 space-y-4">
          {error && <div className="p-3 rounded-lg bg-red-50 text-red-700 text-xs">{error}</div>}
          {item.docCategory === 'other' && (
            <div><label className="form-label">Document Name</label><input className="form-input" value={docType} onChange={e => setDocType(e.target.value)} required /></div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label className="form-label">Expiry Date</label><input type="date" className="form-input" value={expiryDate} onChange={e => setExpiryDate(e.target.value)} /></div>
            {hasNumberField && (
              <div><label className="form-label">Document / Cert Number</label><input className="form-input" value={docNumber} onChange={e => setDocNumber(e.target.value)} /></div>
            )}
          </div>

          <label className="flex items-start gap-2 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
            <input type="checkbox" className="mt-0.5" checked={markRenewed} onChange={e => setMarkRenewed(e.target.checked)} />
            <span><strong>Mark as Renewed</strong><br />Clears any in-progress renewal flag and logs the renewal in the Audit Log (enter the new expiry date above).</span>
          </label>

          {!markRenewed && (
            <div className="space-y-3 pt-1 border-t border-gray-100">
              <div>
                <label className="form-label">Renewal Status</label>
                <select className="form-select" value={renewalStatus} onChange={e => setRenewalStatus(e.target.value as RenewalStatus)}>
                  <option value="VALID">Not in renewal (normal expiry alerts)</option>
                  <option value="IN_PROGRESS">Renewal Started (pauses automated reminders)</option>
                  <option value="SUBMITTED">Submitted / Maintained Status (pauses automated reminders)</option>
                </select>
              </div>
              <div>
                <label className="form-label">Application / LMIA Reference #</label>
                <input className="form-input" placeholder="e.g. IRCC-W309..., LMIA-..." value={renewalReference} onChange={e => setRenewalReference(e.target.value)} />
              </div>
            </div>
          )}

          <div>
            <label className="form-label">HR Notes</label>
            <textarea className="form-input h-20 text-xs" placeholder="e.g. Maintained status — IRCC submitted Nov 15" value={renewalNotes} onChange={e => setRenewalNotes(e.target.value)} />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save Changes'}</button>
          </div>
        </form>
      </div>
    </div>
  );
}

function AddDocumentModal({ employees, onClose, onSaved }: {
  employees: DocumentDashboardResponse['employees']; onClose: () => void; onSaved: (msg: string) => void;
}) {
  const activeEmps = useMemo(() => employees.filter(e => e.active), [employees]);
  const [employeeId, setEmployeeId] = useState(activeEmps[0]?.id || '');
  const [mode, setMode] = useState<'other' | 'core'>('other');
  const [coreKey, setCoreKey] = useState<CoreDocKey>('contract');
  const [docType, setDocType] = useState(OTHER_PRESETS[0]);
  const [customType, setCustomType] = useState('');
  const [docNumber, setDocNumber] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError('');
    if (!employeeId) { setError('Select an employee.'); return; }
    setSaving(true);
    try {
      const empName = employees.find(x => x.id === employeeId)?.name || 'employee';
      if (mode === 'core') {
        if (!expiryDate) { setError('Enter the expiry date.'); setSaving(false); return; }
        await documentsApi.update(employeeId, coreKey, { expiryDate, docNumber: docNumber || undefined, renewalNotes: notes || undefined });
        onSaved(`Saved ${CORE_ADD_OPTIONS.find(c => c.key === coreKey)?.label} for ${empName}.`);
      } else {
        const finalType = docType === '__custom__' ? customType.trim() : docType;
        if (!finalType) { setError('Enter a document name.'); setSaving(false); return; }
        await documentsApi.addOther(employeeId, { docType: finalType, docNumber: docNumber || undefined, expiryDate: expiryDate || undefined, notes: notes || undefined });
        onSaved(`Added "${finalType}" for ${empName}.`);
      }
    } catch (err) {
      setError(errMsg(err, 'Could not add document.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-lg max-h-[92vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
          <h2 className="font-bold text-gray-900 text-lg">Add Employee Document</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={18} /></button>
        </div>
        <form onSubmit={submit} className="p-5 space-y-4">
          {error && <div className="p-3 rounded-lg bg-red-50 text-red-700 text-xs">{error}</div>}
          <div>
            <label className="form-label">Employee *</label>
            <select className="form-select" value={employeeId} onChange={e => setEmployeeId(e.target.value)} required>
              {activeEmps.map(e => <option key={e.id} value={e.id}>{e.name}{e.employeeNumber ? ` (#${e.employeeNumber})` : ''}</option>)}
            </select>
          </div>
          <div className="flex rounded-lg overflow-hidden border border-gray-200 text-xs font-semibold">
            <button type="button" onClick={() => setMode('other')} className={`flex-1 py-2 ${mode === 'other' ? 'bg-brand-600 text-white' : 'bg-white text-gray-600'}`}>Other Document / Certificate</button>
            <button type="button" onClick={() => setMode('core')} className={`flex-1 py-2 border-l border-gray-200 ${mode === 'core' ? 'bg-brand-600 text-white' : 'bg-white text-gray-600'}`}>Core Document (Contract, LMIA, etc.)</button>
          </div>

          {mode === 'core' ? (
            <div>
              <label className="form-label">Core Document *</label>
              <select className="form-select" value={coreKey} onChange={e => setCoreKey(e.target.value as CoreDocKey)}>
                {CORE_ADD_OPTIONS.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
              </select>
            </div>
          ) : (
            <div className="space-y-2">
              <label className="form-label">Document Type *</label>
              <select className="form-select" value={docType} onChange={e => setDocType(e.target.value)}>
                {OTHER_PRESETS.map(p => <option key={p} value={p}>{p}</option>)}
                <option value="__custom__">Other (type custom name)…</option>
              </select>
              {docType === '__custom__' && (
                <input className="form-input" placeholder="e.g. WorkSafeBC Cert, Housing Inspection" value={customType} onChange={e => setCustomType(e.target.value)} required />
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label className="form-label">Expiry Date {mode === 'core' ? '*' : ''}</label><input type="date" className="form-input" value={expiryDate} onChange={e => setExpiryDate(e.target.value)} required={mode === 'core'} /></div>
            <div><label className="form-label">Document / Cert Number</label><input className="form-input" placeholder="Optional" value={docNumber} onChange={e => setDocNumber(e.target.value)} /></div>
          </div>

          <div><label className="form-label">Notes</label><textarea className="form-input h-16 text-xs" placeholder="Optional notes" value={notes} onChange={e => setNotes(e.target.value)} /></div>

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save Document'}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
