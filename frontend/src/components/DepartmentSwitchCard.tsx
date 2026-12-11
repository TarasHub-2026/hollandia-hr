import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeftRight, CheckCircle2, Clock, QrCode, Home, LogOut, AlertCircle, X } from 'lucide-react';
import { DEPARTMENTS, DEPARTMENT_LABELS } from '../types';
import type { Department } from '../types';
import { labourApi } from '../api/labour';
import type { MySwitchesResponse } from '../api/labour';

const errMsg = (e: unknown, d: string) =>
  (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e instanceof Error ? e.message : d);

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' });

const fmtDate = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });
};

const fmtDur = (mins: number | null) => {
  if (mins == null) return '—';
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
};

interface Props {
  /** Pre-selected department when the employee arrived by scanning a department QR code. */
  qrDepartment?: Department | null;
  onClearQr?: () => void;
  onChanged?: (currentDepartmentLabel: string | null) => void;
}

export default function DepartmentSwitchCard({ qrDepartment, onClearQr, onChanged }: Props) {
  const [data, setData] = useState<MySwitchesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Department | ''>(qrDepartment || '');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (qrDepartment) setSelected(qrDepartment);
  }, [qrDepartment]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await labourApi.mySwitches();
      setData(r);
      onChanged?.(r.activeSwitch ? r.currentDepartmentLabel : null);
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e, 'Could not load department switch history.') });
    } finally {
      setLoading(false);
    }
  }, [onChanged]);

  useEffect(() => { load(); }, [load]);

  const submitSwitch = async (targetDept: Department, source: 'QR' | 'MANUAL') => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await labourApi.recordSwitch({
        toDepartment: targetDept,
        source,
        note: note.trim() || undefined,
      });
      setNote('');
      setSelected('');
      onClearQr?.();
      setMsg({
        ok: true,
        text: r.returningHome
          ? `Recorded return to ${r.currentDepartmentLabel} (your home department).`
          : `Recorded switch to ${r.currentDepartmentLabel}.`,
      });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e, 'Could not record department switch.') });
    } finally {
      setBusy(false);
    }
  };

  const endShift = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await labourApi.endSwitch();
      setMsg({
        ok: true,
        text: r.ended
          ? `Ended your department switch (${fmtDur(r.durationMinutes ?? 0)} recorded).`
          : 'No active department switch to end.',
      });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e, 'Could not end department switch.') });
    } finally {
      setBusy(false);
    }
  };

  const currentDept = data?.currentDepartment || '';
  const homeDept = data?.homeDepartment || '';
  const isQrTargetValid = !!qrDepartment && qrDepartment !== currentDept;

  return (
    <div className="space-y-5">
      {/* QR code scan prompt */}
      {qrDepartment && (
        <div className="rounded-xl border-2 border-brand-500 bg-brand-50 p-4 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2.5">
              <div className="p-2 rounded-lg bg-brand-600 text-white shrink-0">
                <QrCode size={20} />
              </div>
              <div>
                <p className="font-bold text-brand-950 text-base">
                  QR Code Scanned: {DEPARTMENT_LABELS[qrDepartment]}
                </p>
                <p className="text-xs text-brand-800 mt-0.5">
                  {isQrTargetValid
                    ? `Tap confirm below to record switching from ${data?.currentDepartmentLabel || 'your current department'} to ${DEPARTMENT_LABELS[qrDepartment]}.`
                    : `You are already checked into ${DEPARTMENT_LABELS[qrDepartment]}.`}
                </p>
              </div>
            </div>
            {onClearQr && (
              <button type="button" onClick={onClearQr} className="text-brand-600 hover:text-brand-900" aria-label="Dismiss QR prompt">
                <X size={16} />
              </button>
            )}
          </div>
          {isQrTargetValid && (
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                className="form-input bg-white text-sm flex-1"
                placeholder="Optional note (e.g. Helping with orders)"
                maxLength={200}
                value={note}
                onChange={e => setNote(e.target.value)}
                disabled={busy}
              />
              <button
                type="button"
                className="btn-primary shrink-0"
                disabled={busy}
                onClick={() => submitSwitch(qrDepartment, 'QR')}
              >
                <CheckCircle2 size={16} /> {busy ? 'Recording…' : `Confirm Switch to ${DEPARTMENT_LABELS[qrDepartment]}`}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Status banner */}
      {msg && (
        <div className={`p-3 rounded-lg text-sm border flex items-center justify-between gap-2 ${msg.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-700'}`}>
          <span className="flex items-center gap-1.5">
            {msg.ok ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
            {msg.text}
          </span>
          <button type="button" onClick={() => setMsg(null)} className="opacity-60 hover:opacity-100"><X size={14} /></button>
        </div>
      )}

      {/* Current working department */}
      {data && (
        <div className={`rounded-xl border p-4 flex flex-wrap items-center justify-between gap-3 ${data.activeSwitch ? 'bg-blue-50/70 border-blue-200' : 'bg-gray-50 border-gray-200'}`}>
          <div className="space-y-0.5">
            <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">Currently working in</p>
            <p className="text-xl font-bold text-gray-900 flex items-center gap-2">
              {data.currentDepartmentLabel}
              {data.activeSwitch && (
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-blue-100 text-blue-800">
                  Switched at {fmtTime(data.activeSwitch.switchedAt)} ({fmtDur(data.activeSwitch.durationMinutes)})
                </span>
              )}
            </p>
            <p className="text-xs text-gray-500">Home department: <strong>{data.homeDepartmentLabel}</strong></p>
          </div>
          {data.activeSwitch && (
            <div className="flex flex-wrap gap-2">
              {homeDept && homeDept !== currentDept && (
                <button
                  type="button"
                  className="btn-primary !py-1.5 text-xs"
                  disabled={busy}
                  onClick={() => submitSwitch(homeDept as Department, 'MANUAL')}
                >
                  <Home size={13} /> Return to {data.homeDepartmentLabel}
                </button>
              )}
              <button
                type="button"
                className="btn-secondary !py-1.5 text-xs"
                disabled={busy}
                onClick={endShift}
              >
                <LogOut size={13} /> End Shift
              </button>
            </div>
          )}
        </div>
      )}

      {/* Manual department picker */}
      <div className="space-y-3">
        <div>
          <p className="text-sm font-semibold text-gray-900">Switch to another department</p>
          <p className="text-xs text-gray-500">
            Scan the QR code posted in the department you are moving to, or choose the department below.
          </p>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
          {DEPARTMENTS.map(dept => {
            const isCurrent = dept === currentDept;
            const isPicked = selected === dept;
            return (
              <button
                key={dept}
                type="button"
                disabled={isCurrent || busy}
                onClick={() => setSelected(dept)}
                className={`p-3 rounded-xl border text-left transition-all text-sm font-semibold ${
                  isCurrent
                    ? 'bg-gray-100 border-gray-200 text-gray-400 cursor-not-allowed'
                    : isPicked
                      ? 'bg-brand-600 border-brand-600 text-white shadow-sm'
                      : 'bg-white border-gray-200 text-gray-800 hover:border-brand-400 hover:bg-brand-50/40'
                }`}
              >
                <span className="block truncate">{DEPARTMENT_LABELS[dept]}</span>
                <span className={`block text-[10px] font-normal mt-0.5 ${isPicked ? 'text-brand-100' : 'text-gray-400'}`}>
                  {isCurrent ? 'Current' : dept === homeDept ? 'Home dept' : 'Tap to select'}
                </span>
              </button>
            );
          })}
        </div>

        {selected && selected !== currentDept && (
          <div className="flex flex-col sm:flex-row gap-2 pt-1">
            <input
              className="form-input text-sm flex-1"
              placeholder="Optional note (e.g. Covering packing line)"
              maxLength={200}
              value={note}
              onChange={e => setNote(e.target.value)}
              disabled={busy}
            />
            <button
              type="button"
              className="btn-primary shrink-0"
              disabled={busy}
              onClick={() => submitSwitch(selected, qrDepartment === selected ? 'QR' : 'MANUAL')}
            >
              <ArrowLeftRight size={15} /> {busy ? 'Recording…' : `Switch to ${DEPARTMENT_LABELS[selected]}`}
            </button>
          </div>
        )}
      </div>

      {/* Recent switch history */}
      <div className="space-y-2">
        <p className="text-sm font-semibold text-gray-900 flex items-center gap-1.5">
          <Clock size={15} className="text-gray-400" /> Your Recent Department Switches
        </p>
        {loading && !data ? (
          <p className="text-xs text-gray-400">Loading…</p>
        ) : !data?.recentSwitches.length ? (
          <p className="text-xs text-gray-500 rounded-lg bg-gray-50 border border-gray-100 p-3">
            No department switches recorded yet.
          </p>
        ) : (
          <div className="rounded-xl border border-gray-200 overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-gray-50 border-b border-gray-200 text-left text-gray-500">
                <tr>
                  <th className="px-3 py-2">Date</th>
                  <th className="px-3 py-2">Switch</th>
                  <th className="px-3 py-2">Time</th>
                  <th className="px-3 py-2">Duration</th>
                  <th className="px-3 py-2">Via</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {data.recentSwitches.slice(0, 15).map(s => (
                  <tr key={s.id} className={s.active ? 'bg-blue-50/40' : ''}>
                    <td className="px-3 py-2 whitespace-nowrap text-gray-600">{fmtDate(s.workDate)}</td>
                    <td className="px-3 py-2 font-medium text-gray-900">
                      {s.fromDepartmentLabel} <span className="text-gray-400">→</span> {s.toDepartmentLabel}
                      {s.note && <span className="block text-[11px] font-normal text-gray-500">{s.note}</span>}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap text-gray-600">
                      {fmtTime(s.switchedAt)}{s.endedAt && s.endedAt !== s.switchedAt ? ` – ${fmtTime(s.endedAt)}` : s.active ? ' – now' : ''}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap font-semibold text-gray-800">
                      {s.active ? <span className="text-blue-700">{fmtDur(s.durationMinutes)} (active)</span> : fmtDur(s.durationMinutes)}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${s.source === 'KIOSK' ? 'bg-violet-50 text-violet-700' : s.source === 'QR' ? 'bg-emerald-50 text-emerald-700' : 'bg-gray-100 text-gray-600'}`}>
                        {s.source === 'KIOSK' ? 'Kiosk' : s.source === 'QR' ? 'QR' : 'App'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
