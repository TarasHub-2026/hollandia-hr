import React, { useCallback, useEffect, useState } from 'react';
import { ShieldAlert, ShieldCheck, FileWarning, ChevronRight, Edit3, X, CheckCircle2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { documentsApi } from '../api/documents';
import type { DocumentItem, RenewalStatus } from '../api/documents';

const URGENT_DAYS = 90;     // renew now
const WARNING_DAYS = 180;   // the 6-month advisory used for home-country travel

const toLocal = (s: string) => { const [y, m, d] = s.split('T')[0].split('-').map(Number); return new Date(y, m - 1, d); };
const daysLeft = (s: string) => {
  const t = new Date(); t.setHours(0, 0, 0, 0);
  return Math.round((toLocal(s).getTime() - t.getTime()) / 86400000);
};
const fmt = (s: string) => toLocal(s).toLocaleDateString('en-CA', { dateStyle: 'long' });

type Level = 'expired' | 'critical' | 'urgent' | 'warning' | 'ok' | 'missing';
function levelOf(date?: string | null): { level: Level; days: number } {
  if (!date) return { level: 'missing', days: 0 };
  const days = daysLeft(date);
  return { level: days < 0 ? 'expired' : days <= URGENT_DAYS ? 'urgent' : days <= WARNING_DAYS ? 'warning' : 'ok', days };
}
const when = (days: number) => days < 0 ? `Expired ${-days} day${-days === 1 ? '' : 's'} ago` : days === 0 ? 'Expires today' : `Expires in ${days} day${days === 1 ? '' : 's'}`;

const STYLE: Record<Level, { box: string; chip: string; label: string }> = {
  expired:  { box: 'bg-red-50 border-red-300', chip: 'bg-red-600 text-white', label: 'EXPIRED' },
  critical: { box: 'bg-red-50 border-red-300', chip: 'bg-red-600 text-white', label: 'RENEW NOW' },
  urgent:   { box: 'bg-red-50 border-red-200', chip: 'bg-red-100 text-red-800', label: 'RENEW NOW' },
  warning:  { box: 'bg-amber-50 border-amber-200', chip: 'bg-amber-100 text-amber-800', label: 'EXPIRING SOON' },
  ok:       { box: 'bg-white border-gray-200', chip: 'bg-green-100 text-green-800', label: 'VALID' },
  missing:  { box: 'bg-amber-50 border-amber-300 border-dashed', chip: 'bg-amber-200 text-amber-900', label: 'PLEASE ENTER' },
};

const RENEWAL_LABEL: Partial<Record<RenewalStatus, string>> = {
  IN_PROGRESS: 'Renewal Started',
  SUBMITTED:   'Submitted / Maintained Status',
};

const errMsg = (e: unknown, d: string) =>
  (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e instanceof Error ? e.message : d);

interface Props { onOpenProfile?: () => void }

/** 'red' when a document is expired or due within 90 days, 'amber' when one is expiring or has no date, otherwise null. */
export function documentAlert(u: { immigrationStatus?: string; workPermitExpiry?: string; visaExpiry?: string; passportExpiry?: string; cowanCertExpiry?: string; lmiaExpiry?: string; contractExpiry?: string } | null): 'red' | 'amber' | null {
  if (!u) return null;
  const dates: (string | undefined)[] = u.immigrationStatus === 'TFW'
    ? [u.workPermitExpiry, u.visaExpiry, u.passportExpiry, u.cowanCertExpiry, ...(u.lmiaExpiry ? [u.lmiaExpiry] : []), ...(u.contractExpiry ? [u.contractExpiry] : [])]
    : u.contractExpiry ? [u.contractExpiry] : [];
  if (!dates.length) return null;
  const levels = dates.map(d => levelOf(d).level);
  if (levels.some(l => l === 'expired' || l === 'critical' || l === 'urgent')) return 'red';
  if (levels.some(l => l === 'warning' || l === 'missing')) return 'amber';
  return null;
}

/** Expiry alerts for the employee's tracked documents (Work Permit, LMIA, Passport, Visa, Contract, Cowan & Other Documents). */
export default function DocumentExpiryCard({ onOpenProfile }: Props) {
  const { user } = useAuth();
  const [serverDocs, setServerDocs] = useState<DocumentItem[] | null>(null);
  const [editing, setEditing] = useState<{ key: string; name: string; renewalStatus: RenewalStatus; renewalReference: string | null } | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const loadDocs = useCallback(() => {
    if (!user || user.role === 'ADMIN') return;
    documentsApi.my().then(r => setServerDocs(r.items)).catch(() => {});
  }, [user]);

  useEffect(() => {
    loadDocs();
  }, [loadDocs]);

  if (!user) return null;

  const docs = serverDocs
    ? serverDocs.map(d => ({
        key: d.docKey,
        name: d.docLabel,
        date: d.expiryDate || undefined,
        level: d.urgency as Level,
        days: d.daysLeft ?? 0,
        renewalStatus: d.renewalStatus,
        renewalReference: d.renewalReference,
        docNumber: d.docNumber,
      }))
    : user.immigrationStatus === 'TFW'
      ? [
          { key: 'work_permit', name: 'Work Permit',       date: user.workPermitExpiry },
          ...(user.lmiaExpiry ? [{ key: 'lmia', name: 'LMIA', date: user.lmiaExpiry }] : []),
          { key: 'visa',        name: 'Visa',              date: user.visaExpiry },
          { key: 'passport',    name: 'Passport',          date: user.passportExpiry },
          ...(user.contractExpiry ? [{ key: 'contract', name: 'Employment Contract', date: user.contractExpiry }] : []),
          { key: 'cowan',       name: 'Cowan Insurance',   date: user.cowanCertExpiry },
        ].map(d => ({ ...d, ...levelOf(d.date), renewalStatus: 'VALID' as RenewalStatus, renewalReference: null as string | null, docNumber: null as string | null }))
      : [];

  if (!docs.length) return null;

  const expiredUnfilled = docs.filter(d => d.level === 'expired' && d.renewalStatus === 'VALID');
  const expiring = docs.filter(d => (d.level === 'expired' || d.level === 'critical' || d.level === 'urgent' || d.level === 'warning') && d.renewalStatus === 'VALID');
  const missing = docs.filter(d => d.level === 'missing');
  const urgent = docs.some(d => (d.level === 'expired' || d.level === 'critical' || d.level === 'urgent') && d.renewalStatus === 'VALID');
  const tone = urgent ? 'red' : expiring.length || missing.length ? 'amber' : 'green';
  const head = tone === 'red' ? 'border-t-red-500' : tone === 'amber' ? 'border-t-amber-400' : 'border-t-green-500';

  const names = (list: typeof docs) => list.map(d => d.name).join(', ').replace(/, ([^,]*)$/, ' and $1');
  const summary = [
    expiredUnfilled.length ? `${names(expiredUnfilled)} ${expiredUnfilled.length === 1 ? 'is' : 'are'} expired — please update the renewal status and application/LMIA reference below.` : '',
    expiring.length && !expiredUnfilled.length ? `${names(expiring)} ${expiring.length === 1 ? 'is' : 'are'} expiring soon.` : '',
    missing.length ? `Please enter the expiry date for your ${names(missing)}.` : '',
  ].filter(Boolean).join(' ') || 'Your documents are up to date.';

  return (
    <div className={`card p-4 md:p-5 space-y-3 border-t-4 ${head}`} role="region" aria-label="Document expiry alerts">
      <div className="flex items-start gap-2">
        <div className={`p-2 rounded-lg ${tone === 'green' ? 'bg-green-50 text-green-600' : tone === 'amber' ? 'bg-amber-50 text-amber-600' : 'bg-red-50 text-red-600'}`}>
          {tone === 'green' ? <ShieldCheck size={18} /> : tone === 'amber' ? <FileWarning size={18} /> : <ShieldAlert size={18} />}
        </div>
        <div className="flex-1">
          <p className="font-bold text-gray-900 text-sm md:text-base">Document Expiry Alerts</p>
          <p className="text-xs text-gray-600">{summary}</p>
        </div>
        {onOpenProfile && (missing.length > 0 || expiring.length > 0) && (
          <button className="btn-primary !py-1.5 text-xs shrink-0" onClick={onOpenProfile}>Update dates</button>
        )}
      </div>

      {savedMsg && (
        <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5"><CheckCircle2 size={14} /> {savedMsg}</span>
          <button type="button" onClick={() => setSavedMsg(null)} className="opacity-60 hover:opacity-100"><X size={13} /></button>
        </div>
      )}

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {docs.map(d => {
          const s = STYLE[d.level];
          const renewalLabel = RENEWAL_LABEL[d.renewalStatus];
          const needsAction = (d.level === 'expired' || d.level === 'critical' || d.level === 'urgent' || d.level === 'warning' || d.level === 'missing') && !renewalLabel;
          const isExpiredUnfilled = d.level === 'expired' && d.renewalStatus === 'VALID';
          return (
            <div key={d.key} className={`rounded-lg border p-3 flex flex-col ${renewalLabel ? 'bg-blue-50/50 border-blue-200' : s.box}`}>
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-semibold text-gray-900 truncate" title={d.name}>{d.name}</p>
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full whitespace-nowrap ${renewalLabel ? 'bg-blue-100 text-blue-800' : s.chip}`}>
                  {renewalLabel ? 'IN RENEWAL' : s.label}
                </span>
              </div>
              {d.date ? (
                <>
                  <p className="text-xs text-gray-700 mt-1">{fmt(d.date)}</p>
                  <p className={`text-xs font-semibold mt-0.5 ${renewalLabel ? 'text-blue-700' : d.level === 'expired' || d.level === 'critical' || d.level === 'urgent' ? 'text-red-700' : d.level === 'warning' ? 'text-amber-700' : 'text-gray-500'}`}>
                    {renewalLabel || when(d.days)}
                  </p>
                </>
              ) : (
                <p className="text-xs text-gray-700 mt-1">No expiry date on file yet.</p>
              )}
              {d.renewalReference && (
                <p className="text-[11px] text-gray-600 mt-1 truncate" title={d.renewalReference}>
                  Ref: <span className="font-medium text-gray-800">{d.renewalReference}</span>
                </p>
              )}
              <div className="mt-auto pt-2 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => { setSavedMsg(null); setEditing({ key: d.key, name: d.name, renewalStatus: d.renewalStatus, renewalReference: d.renewalReference }); }}
                  className={isExpiredUnfilled
                    ? 'text-xs font-semibold text-white bg-red-600 hover:bg-red-700 px-2.5 py-1 rounded-md flex items-center gap-1'
                    : 'text-xs font-medium text-brand-700 hover:underline flex items-center gap-1'}
                >
                  <Edit3 size={11} /> {isExpiredUnfilled ? 'Update renewal status' : renewalLabel ? 'Edit renewal' : 'Update renewal'}
                </button>
                {needsAction && onOpenProfile && ['work_permit', 'visa', 'passport', 'cowan'].includes(d.key) && (
                  <button type="button" className="text-xs text-gray-600 hover:underline flex items-center gap-0.5" onClick={onOpenProfile}>
                    {d.level === 'missing' ? 'Enter date' : 'Update date'} <ChevronRight size={11} />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <p className="text-[11px] text-gray-500">
        Alerts start 6 months before expiry for immigration documents, 90 days for contracts, and 60 days for Cowan Insurance and other certificates. If a document is expired, automated reminders will continue weekly until you update your Renewal Status or enter the new expiry date.
      </p>

      {editing && (
        <EmployeeRenewalModal
          doc={editing}
          onClose={() => setEditing(null)}
          onSaved={msg => { setEditing(null); setSavedMsg(msg); loadDocs(); }}
        />
      )}
    </div>
  );
}

function EmployeeRenewalModal({ doc, onClose, onSaved }: {
  doc: { key: string; name: string; renewalStatus: RenewalStatus; renewalReference: string | null };
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  const [renewalStatus, setRenewalStatus] = useState<RenewalStatus>(doc.renewalStatus);
  const [renewalReference, setRenewalReference] = useState(doc.renewalReference || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSaving(true);
    try {
      await documentsApi.updateMyRenewal(doc.key, {
        renewalStatus,
        renewalReference: renewalReference.trim() || null,
      });
      onSaved(`Updated renewal status for ${doc.name}.`);
    } catch (err) {
      setError(errMsg(err, 'Could not save renewal details.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-md" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
          <div>
            <h3 className="font-bold text-gray-900 text-base">{doc.name} — Renewal Details</h3>
            <p className="text-xs text-gray-500">Let HR know if you have started or submitted your renewal.</p>
          </div>
          <button type="button" onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={18} /></button>
        </div>
        <form onSubmit={submit} className="p-5 space-y-4">
          {error && <div className="p-3 rounded-lg bg-red-50 text-red-700 text-xs">{error}</div>}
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
            <input
              className="form-input"
              placeholder="e.g. IRCC-W309..., LMIA-..."
              maxLength={120}
              value={renewalReference}
              onChange={e => setRenewalReference(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
