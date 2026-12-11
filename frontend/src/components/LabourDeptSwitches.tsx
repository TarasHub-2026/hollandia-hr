import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  QrCode, Printer, Copy, Check, ArrowLeftRight, RefreshCw, Download, Trash2, Search, Users, Clock,
} from 'lucide-react';
import { DEPARTMENTS, DEPARTMENT_LABELS } from '../types';
import type { Department } from '../types';
import { labourApi } from '../api/labour';
import type { AdminDeptSwitchesResponse } from '../api/labour';
import { qrSvgString } from '../utils/qrCode';

const errMsg = (e: unknown, d: string) =>
  (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e instanceof Error ? e.message : d);

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' });

const fmtDate = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-CA', { year: 'numeric', month: 'short', day: 'numeric' });
};

const fmtDur = (mins: number | null) => {
  if (mins == null) return '—';
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
};

const appBaseUrl = () => `${window.location.origin}${window.location.pathname}`;
const deptSwitchUrl = (dept: Department) => `${appBaseUrl()}#switch-dept=${dept}`;

function openPosterPrintWindow(depts: Department[]) {
  const pages = depts.map(dept => {
    const label = DEPARTMENT_LABELS[dept];
    const url = deptSwitchUrl(dept);
    const svg = qrSvgString(url, 320);
    return `
      <section class="poster">
        <div class="brand">Hollandia Greenhouses · Labour Tracking</div>
        <h1>Switch Department</h1>
        <div class="dept-badge">${label}</div>
        <p class="subtitle">Scan this QR code with your phone camera when you start working in <strong>${label}</strong>.</p>
        <div class="qr-wrap">${svg}</div>
        <ol class="steps">
          <li>Point your phone camera at the QR code above and tap the link.</li>
          <li>Sign in to the Hollandia HR app with your name / employee # and PIN (if not already signed in).</li>
          <li>Tap <strong>Confirm Switch to ${label}</strong>.</li>
        </ol>
        <div class="url">${url}</div>
      </section>
    `;
  }).join('');

  const w = window.open('', '_blank', 'width=850,height=1050');
  if (!w) {
    alert('Please allow pop-ups in your browser to print QR posters.');
    return;
  }
  w.document.write(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Hollandia Department Switch QR Posters</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #111827; background: #fff; }
    .poster {
      min-height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center;
      text-align: center; padding: 36px 40px; page-break-after: always; break-after: page;
    }
    .poster:last-child { page-break-after: auto; break-after: auto; }
    .brand { font-size: 16px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #166534; margin-bottom: 10px; }
    h1 { font-size: 34px; margin: 0 0 14px; color: #111827; }
    .dept-badge {
      display: inline-block; background: #166534; color: #fff; font-size: 38px; font-weight: 800;
      padding: 14px 36px; border-radius: 16px; margin-bottom: 18px;
    }
    .subtitle { font-size: 18px; color: #374151; max-width: 560px; margin: 0 0 24px; line-height: 1.45; }
    .qr-wrap { border: 4px solid #166534; border-radius: 20px; padding: 16px; background: #fff; display: inline-block; margin-bottom: 24px; }
    .steps { text-align: left; max-width: 520px; font-size: 16px; line-height: 1.65; color: #1f2937; margin: 0 0 24px; padding-left: 22px; }
    .url { font-size: 11px; color: #6b7280; word-break: break-all; max-width: 560px; }
    @media print { .no-print { display: none; } }
  </style>
</head>
<body>
  ${pages}
  <script>window.onload = function() { setTimeout(function() { window.print(); }, 150); };</script>
</body>
</html>`);
  w.document.close();
}

function isoDaysAgo(today: string, days: number): string {
  const [y, m, d] = today.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d - days));
  return dt.toISOString().slice(0, 10);
}

export default function LabourDeptSwitches({ canEdit }: { canEdit: boolean }) {
  const [sub, setSub] = useState<'log' | 'qr'>('log');
  const [range, setRange] = useState<'today' | '7d' | '30d' | 'all'>('7d');
  const [dept, setDept] = useState<string>('all');
  const [q, setQ] = useState('');
  const [data, setData] = useState<AdminDeptSwitchesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [copiedDept, setCopiedDept] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Vancouver' });
      const params: { from?: string; to?: string; department?: string } = {};
      if (range === 'today') { params.from = today; params.to = today; }
      else if (range === '7d') { params.from = isoDaysAgo(today, 6); params.to = today; }
      else if (range === '30d') { params.from = isoDaysAgo(today, 29); params.to = today; }
      if (dept !== 'all') params.department = dept;
      setData(await labourApi.deptSwitches(params));
    } catch (e) {
      setError(errMsg(e, 'Could not load department switch records.'));
    } finally {
      setLoading(false);
    }
  }, [range, dept]);

  useEffect(() => { load(); }, [load]);

  const filtered = useMemo(() => {
    if (!data) return [];
    const term = q.trim().toLowerCase();
    if (!term) return data.switches;
    return data.switches.filter(s =>
      `${s.employeeName} ${s.employeeNumber} ${s.fromDepartmentLabel} ${s.toDepartmentLabel} ${s.note || ''}`.toLowerCase().includes(term),
    );
  }, [data, q]);

  const qrCards = useMemo(() =>
    DEPARTMENTS.map(d => {
      const url = deptSwitchUrl(d);
      return { dept: d, label: DEPARTMENT_LABELS[d], url, svg: qrSvgString(url, 176) };
    }),
  []);

  const copyLink = async (d: Department, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedDept(d);
      setTimeout(() => setCopiedDept(cur => (cur === d ? null : cur)), 2000);
    } catch { /* ignore */ }
  };

  const remove = async (id: string, name: string) => {
    if (!confirm(`Remove this department switch record for ${name}?`)) return;
    setBusyId(id);
    try {
      await labourApi.deleteDeptSwitch(id);
      await load();
    } catch (e) {
      setError(errMsg(e, 'Could not remove record.'));
    } finally {
      setBusyId(null);
    }
  };

  const exportCsv = () => {
    if (!filtered.length) return;
    const head = ['Date', 'Year', 'Week', 'Employee', 'Employee #', 'Home Department', 'From Department', 'To Department', 'Switched At', 'Ended At', 'Duration (min)', 'Source', 'Note'];
    const lines = filtered.map(s => [
      s.workDate, s.year, s.week, s.employeeName, s.employeeNumber, s.homeDepartmentLabel,
      s.fromDepartmentLabel, s.toDepartmentLabel, s.switchedAt, s.endedAt || '',
      s.durationMinutes ?? '', s.source, s.note || '',
    ]);
    const csv = [head, ...lines].map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `department-switches-${data?.today || 'report'}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="space-y-5">
      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex rounded-xl overflow-hidden border border-gray-200 text-sm font-semibold">
          <button
            type="button"
            onClick={() => setSub('log')}
            className={`px-4 py-2 flex items-center gap-1.5 ${sub === 'log' ? 'bg-brand-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}
          >
            <ArrowLeftRight size={15} /> Switch Log &amp; Summary
          </button>
          <button
            type="button"
            onClick={() => setSub('qr')}
            className={`px-4 py-2 flex items-center gap-1.5 border-l border-gray-200 ${sub === 'qr' ? 'bg-brand-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}
          >
            <QrCode size={15} /> Department QR Codes ({DEPARTMENTS.length})
          </button>
        </div>

        {sub === 'qr' ? (
          <button type="button" className="btn-primary text-sm" onClick={() => openPosterPrintWindow(DEPARTMENTS)}>
            <Printer size={15} /> Print All Department QR Posters
          </button>
        ) : (
          <div className="flex items-center gap-2">
            <button type="button" className="btn-secondary text-xs" onClick={exportCsv} disabled={!filtered.length}>
              <Download size={14} /> Export CSV
            </button>
            <button type="button" className="btn-secondary text-xs" onClick={load}>
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh
            </button>
          </div>
        )}
      </div>

      {error && <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm">{error}</div>}

      {sub === 'qr' ? (
        <div className="space-y-4">
          <div className="rounded-xl bg-brand-50 border border-brand-200 p-4 text-xs text-brand-900">
            <strong>How to use Department QR Codes:</strong> Print and post each department&apos;s QR poster at its entrance or time-clock station. When an employee moves from one department to another (for example, from <strong>Greenhouse</strong> to <strong>Warehouse</strong>), they scan the destination department&apos;s QR code with their phone camera, sign in if needed, and tap <strong>Confirm Switch</strong>.
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {qrCards.map(c => (
              <div key={c.dept} className="card p-4 flex flex-col items-center text-center space-y-3">
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-brand-700">Scan to switch to</span>
                  <h3 className="text-lg font-bold text-gray-900">{c.label}</h3>
                </div>
                <div
                  className="p-2.5 rounded-xl border-2 border-brand-200 bg-white inline-block"
                  dangerouslySetInnerHTML={{ __html: c.svg }}
                />
                <p className="text-[10px] text-gray-400 break-all px-2">{c.url}</p>
                <div className="flex items-center gap-2 w-full pt-1 mt-auto">
                  <button
                    type="button"
                    className="btn-primary flex-1 !py-1.5 text-xs justify-center"
                    onClick={() => openPosterPrintWindow([c.dept])}
                  >
                    <Printer size={13} /> Print Poster
                  </button>
                  <button
                    type="button"
                    className="btn-secondary !py-1.5 text-xs"
                    onClick={() => copyLink(c.dept, c.url)}
                    title="Copy direct switch link"
                  >
                    {copiedDept === c.dept ? <Check size={13} className="text-emerald-600" /> : <Copy size={13} />}
                    {copiedDept === c.dept ? 'Copied' : 'Link'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          {/* Currently switched today */}
          {data && data.activeNow.length > 0 && (
            <div className="card p-4 border-l-4 border-l-blue-500 space-y-2">
              <p className="text-sm font-bold text-gray-900 flex items-center gap-2">
                <Users size={16} className="text-blue-600" /> Currently switched into another department today ({data.activeNow.length})
              </p>
              <div className="flex flex-wrap gap-2">
                {data.activeNow.map(a => (
                  <div key={a.id} className="rounded-lg bg-blue-50 border border-blue-200 px-3 py-1.5 text-xs">
                    <span className="font-bold text-gray-900">{a.employeeName}</span>{' '}
                    <span className="text-gray-600">{a.fromDepartmentLabel} → <strong>{a.toDepartmentLabel}</strong></span>{' '}
                    <span className="text-blue-700 font-semibold">({fmtDur(a.durationMinutes)})</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Filters */}
          <div className="card p-3 md:p-4 flex flex-wrap items-center gap-3">
            <div className="flex rounded-lg overflow-hidden border border-gray-200 text-xs font-semibold">
              {([['today', 'Today'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['all', 'All time']] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setRange(id)}
                  className={`px-3 py-1.5 border-r last:border-r-0 border-gray-200 ${range === id ? 'bg-brand-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <select className="form-select !w-auto text-xs" value={dept} onChange={e => setDept(e.target.value)}>
              <option value="all">All departments</option>
              {DEPARTMENTS.map(d => <option key={d} value={d}>{DEPARTMENT_LABELS[d]}</option>)}
            </select>
            <div className="relative flex-1 min-w-[180px]">
              <Search size={14} className="absolute left-3 top-2.5 text-gray-400" />
              <input className="form-input pl-8 text-xs" placeholder="Search employee, department, note…" value={q} onChange={e => setQ(e.target.value)} />
            </div>
          </div>

          {/* Summary tables */}
          {data && (data.byDepartment.length > 0 || data.flows.length > 0) && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="card overflow-hidden">
                <div className="px-4 py-2.5 bg-gray-50 border-b border-gray-100 text-sm font-semibold text-gray-800 flex items-center gap-1.5">
                  <Clock size={15} className="text-brand-600" /> Hours &amp; Switches by Department
                </div>
                <table className="w-full text-xs">
                  <thead className="border-b border-gray-100 text-gray-500 text-left">
                    <tr>
                      <th className="px-4 py-2">Department</th>
                      <th className="px-3 py-2 text-right">Switched In</th>
                      <th className="px-3 py-2 text-right">Switched Out</th>
                      <th className="px-4 py-2 text-right">Recorded Hours In</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50">
                    {data.byDepartment.map(d => (
                      <tr key={d.department}>
                        <td className="px-4 py-2 font-medium text-gray-900">{d.label}</td>
                        <td className="px-3 py-2 text-right font-semibold text-emerald-700">{d.switchesIn}</td>
                        <td className="px-3 py-2 text-right text-gray-600">{d.switchesOut}</td>
                        <td className="px-4 py-2 text-right font-semibold text-gray-900">{d.hoursIn.toFixed(1)} h</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="card overflow-hidden">
                <div className="px-4 py-2.5 bg-gray-50 border-b border-gray-100 text-sm font-semibold text-gray-800 flex items-center gap-1.5">
                  <ArrowLeftRight size={15} className="text-brand-600" /> Department Movement Flows
                </div>
                <table className="w-full text-xs">
                  <thead className="border-b border-gray-100 text-gray-500 text-left">
                    <tr>
                      <th className="px-4 py-2">From → To</th>
                      <th className="px-3 py-2 text-right">Switches</th>
                      <th className="px-4 py-2 text-right">Recorded Hours</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50">
                    {data.flows.slice(0, 10).map(f => (
                      <tr key={`${f.from}-${f.to}`}>
                        <td className="px-4 py-2 font-medium text-gray-900">{f.fromLabel} <span className="text-gray-400">→</span> {f.toLabel}</td>
                        <td className="px-3 py-2 text-right font-semibold">{f.count}</td>
                        <td className="px-4 py-2 text-right font-semibold text-gray-900">{f.hours.toFixed(1)} h</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Switch log table */}
          <div className="card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 border-b border-gray-200 text-left text-xs text-gray-500 uppercase">
                  <tr>
                    <th className="px-4 py-2.5">Date</th>
                    <th className="px-3 py-2.5">Employee</th>
                    <th className="px-3 py-2.5">Switch</th>
                    <th className="px-3 py-2.5">Time</th>
                    <th className="px-3 py-2.5">Duration</th>
                    <th className="px-3 py-2.5">Source</th>
                    {canEdit && <th className="px-3 py-2.5 text-right"></th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {loading && !data ? (
                    <tr><td colSpan={7} className="px-4 py-8 text-center text-gray-400 text-xs">Loading department switches…</td></tr>
                  ) : filtered.length === 0 ? (
                    <tr><td colSpan={7} className="px-4 py-8 text-center text-gray-500 text-xs">No department switches recorded for this filter.</td></tr>
                  ) : filtered.map(s => (
                    <tr key={s.id} className={s.active ? 'bg-blue-50/40' : ''}>
                      <td className="px-4 py-2.5 whitespace-nowrap text-xs text-gray-600">
                        <span className="font-medium text-gray-900 block">{fmtDate(s.workDate)}</span>
                        <span className="text-[10px] text-gray-400">{s.year} · Wk {s.week}</span>
                      </td>
                      <td className="px-3 py-2.5">
                        <p className="font-semibold text-gray-900 text-xs">{s.employeeName}</p>
                        <p className="text-[11px] text-gray-500">{s.employeeNumber ? `#${s.employeeNumber} · ` : ''}Home: {s.homeDepartmentLabel}</p>
                      </td>
                      <td className="px-3 py-2.5 text-xs">
                        <span className="font-medium text-gray-900">{s.fromDepartmentLabel} <span className="text-gray-400">→</span> {s.toDepartmentLabel}</span>
                        {s.note && <p className="text-[11px] text-gray-500">{s.note}</p>}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap text-xs text-gray-600">
                        {fmtTime(s.switchedAt)}{s.endedAt && s.endedAt !== s.switchedAt ? ` – ${fmtTime(s.endedAt)}` : s.active ? ' – now' : ''}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap text-xs font-semibold">
                        {s.active ? <span className="text-blue-700">{fmtDur(s.durationMinutes)} (active)</span> : fmtDur(s.durationMinutes)}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${s.source === 'QR' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-gray-100 text-gray-600'}`}>
                          {s.source === 'QR' ? 'QR Scan' : 'App'}
                        </span>
                      </td>
                      {canEdit && (
                        <td className="px-3 py-2.5 text-right">
                          <button
                            type="button"
                            disabled={busyId === s.id}
                            onClick={() => remove(s.id, s.employeeName)}
                            className="text-gray-400 hover:text-red-600 p-1"
                            title="Remove switch record"
                          >
                            <Trash2 size={13} />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
