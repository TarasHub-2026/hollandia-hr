import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarRange, Flower2, Clock, Users, HardHat, Palmtree, TrendingUp, TrendingDown, Printer, Download, Save, RotateCcw, Settings2, ChevronDown, Info, ClipboardPaste } from 'lucide-react';
import { labourApi, parseTable, toNum } from '../api/labour';
import type { LabourWeek, LabourLimits, ForecastSettings, ForecastData, ForecastLeaveWeek } from '../api/labour';
import { buildForecast, isoWeekOf } from '../utils/labourForecast';
import type { ForecastRow } from '../utils/labourForecast';

/**
 * Labour Efficiency › Manpower forecast: how many people are needed each week of the coming year for the stems
 * expected to be harvested, modelled on a past year (2025 by default). See utils/labourForecast for the model.
 */

const n0 = (n: number) => n.toLocaleString('en-CA', { maximumFractionDigits: 0 });
const n1 = (n: number) => n.toLocaleString('en-CA', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const pctTxt = (n: number) => `${n >= 0 ? '+' : ''}${(n * 100).toFixed(1)}%`;
const md = (d: Date) => `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`;
const errMsg = (e: unknown, d: string) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e instanceof Error ? e.message : d);
const DEFAULTS: ForecastSettings = { baseYear: 2025, growth: 0, model: 'efficient', hoursPerWorker: 40, useOvertime: true, absence: 0, coreCrew: null, productivityGain: 0, leave: 'approved' };

function Change({ now, before, invert = false }: { now: number | null; before: number | null; invert?: boolean }) {
  if (now == null || before == null || before === 0) return null;
  const c = (now - before) / before, good = invert ? c <= 0 : c >= 0;
  return <span className={`text-[11px] font-semibold inline-flex items-center gap-0.5 ${good ? 'text-emerald-700' : 'text-red-600'}`}>{c >= 0 ? <TrendingUp size={12} /> : <TrendingDown size={12} />}{pctTxt(c)}</span>;
}

function Stat({ icon, tone, label, value, sub }: { icon: React.ReactNode; tone: string; label: string; value: string; sub?: React.ReactNode }) {
  return (
    <div className="card p-4 flex items-start gap-3">
      <div className={`p-2.5 rounded-xl shrink-0 ${tone}`}>{icon}</div>
      <div className="min-w-0">
        <p className="text-xs text-gray-500">{label}</p>
        <p className="text-xl md:text-2xl font-bold text-gray-900 leading-tight">{value}</p>
        {sub && <div className="mt-0.5 text-[11px] text-gray-500 flex flex-wrap gap-x-2">{sub}</div>}
      </div>
    </div>
  );
}

/** Reads a pasted harvest plan: columns Week # and Expected Stems (a Year column, if any, keeps only the forecast year). */
function parsePlan(text: string, year: number): { week: number; stems: number }[] {
  const rows = parseTable(text);
  if (!rows.length) return [];
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');
  const hi = rows.findIndex(r => r.some(c => norm(c).startsWith('week')));
  let wc = 0, sc = 1, yc = -1, start = 0;
  if (hi >= 0) {
    const h = rows[hi].map(norm);
    wc = h.findIndex(c => c.startsWith('week'));
    sc = h.findIndex(c => c.includes('stem') || c.includes('expected') || c.includes('harvest') || c.includes('forecast'));
    if (sc < 0) sc = h.findIndex((_, i) => i !== wc && i !== h.findIndex(c => c === 'year'));
    yc = h.findIndex(c => c === 'year');
    start = hi + 1;
  }
  const out = new Map<number, number>();
  for (const r of rows.slice(start)) {
    const week = parseInt(String(r[wc] ?? '').replace(/[^0-9]/g, ''), 10);
    if (!week || week < 1 || week > 53 || r[sc] == null || String(r[sc]).trim() === '') continue;
    if (yc >= 0 && r[yc] && parseInt(r[yc], 10) !== year) continue;
    out.set(week, Math.max(0, Math.round(toNum(r[sc]))));
  }
  return [...out].map(([week, stems]) => ({ week, stems })).sort((a, b) => a.week - b.week);
}

export default function LabourForecast({ weeks, limits, includeDumped, canEdit }: { weeks: LabourWeek[]; limits: LabourLimits; includeDumped: boolean; canEdit: boolean }) {
  const now = isoWeekOf(new Date());
  // From October on, plan the coming year.
  const [year, setYear] = useState(now.week >= 40 ? now.year + 1 : now.year);
  const [data, setData] = useState<ForecastData | null>(null);
  const [draft, setDraft] = useState<ForecastSettings>(DEFAULTS);
  const [edits, setEdits] = useState<Map<number, string>>(new Map());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(true);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');

  const modelYears = useMemo(() => [...new Set(weeks.filter(w => w.hasHours && w.produced != null).map(w => w.year))].sort((a, b) => b - a), [weeks]);
  const latestCrew = useMemo(() => weeks.find(w => w.hasHours)?.headcount ?? 0, [weeks]);

  const load = useCallback(async () => {
    setMsg(null);
    try {
      const d = await labourApi.forecast(year);
      // 2025 is the model year unless HR chose another; if it has no data yet, fall back to the latest year that has.
      const s = { ...d.settings };
      if (!d.saved && !modelYears.includes(s.baseYear) && modelYears.length) s.baseYear = modelYears.find(y => y < year) ?? modelYears[0];
      setData(d); setDraft(s); setEdits(new Map());
    } catch (e) { setMsg({ ok: false, text: errMsg(e, 'Could not load the forecast') }); }
  }, [year, modelYears]);
  useEffect(() => { load(); }, [load]);

  const plan = useMemo(() => {
    const m = new Map<number, number>((data?.plan || []).map(p => [p.week, p.expectedStems]));
    for (const [w, v] of edits) { if (v.trim() === '') m.delete(w); else { const k = Math.round(toNum(v)); if (Number.isFinite(k) && k >= 0) m.set(w, k); } }
    return m;
  }, [data, edits]);

  // Leave recorded in the app, per week, as chosen in the parameters (approved, approved + pending, or none).
  const leaveWeeks = useMemo(() => new Map((data?.leave || []).map(l => [l.week, l])), [data]);
  const leaveMap = useMemo(() => {
    const m = new Map<number, number>();
    if (draft.leave === 'none') return m;
    for (const l of data?.leave || []) { const v = l.approved + (draft.leave === 'all' ? l.pending : 0); if (v > 0) m.set(l.week, v); }
    return m;
  }, [data, draft.leave]);
  const leaveTotals = useMemo(() => (data?.leave || []).reduce((s, l) => ({ approved: s.approved + l.approved, pending: s.pending + l.pending }), { approved: 0, pending: 0 }), [data]);
  // Recorded leave is taken off separately, so the full active roster is the core crew unless HR sets another number.
  const defaultCrew = data?.rosterActive || latestCrew;
  const leavePeople = (week: number) => (leaveWeeks.get(week)?.people || []).filter(p => draft.leave === 'all' || (draft.leave === 'approved' && p.status === 'APPROVED'));

  const fc = useMemo(() => buildForecast({ weeks, year, settings: draft, plan, includeDumped, otLimit: limits.otRatio, defaultCrew, leave: leaveMap }), [weeks, year, draft, plan, includeDumped, limits.otRatio, defaultCrew, leaveMap]);
  const t = fc.totals, base = draft.baseYear;
  const settingsDirty = !!data && JSON.stringify(draft) !== JSON.stringify(data.settings);

  const saveSettings = async () => {
    setBusy(true); setMsg(null);
    try { const r = await labourApi.saveForecastSettings(year, draft); setData(d => d && { ...d, settings: r.settings, saved: true }); setDraft(r.settings); setMsg({ ok: true, text: 'Forecast settings saved.' }); }
    catch (e) { setMsg({ ok: false, text: errMsg(e, 'Could not save the settings') }); }
    finally { setBusy(false); }
  };
  const saveStems = async (rows: { week: number; expectedStems: number | null }[]) => {
    if (!rows.length) return;
    setBusy(true); setMsg(null);
    try {
      const r = await labourApi.saveForecastStems(year, rows);
      setMsg({ ok: true, text: `Expected stems saved for ${r.saved} week(s)${r.cleared ? `; ${r.cleared} week(s) back to ${base} × growth` : ''}.` });
      await load();
    } catch (e) { setMsg({ ok: false, text: errMsg(e, 'Could not save the expected stems') }); }
    finally { setBusy(false); }
  };
  const saveEdits = () => saveStems([...edits].map(([week, v]) => ({ week, expectedStems: v.trim() === '' ? null : Math.round(toNum(v)) })));
  const pasted = useMemo(() => (pasteText.trim() ? parsePlan(pasteText, year) : []), [pasteText, year]);

  const exportCsv = () => {
    const head = ['Week', 'Start', 'End', `${base} stems`, 'Expected stems', 'Source', `${base} labour hours`, 'Labour hours needed', 'Target stems per hour', `${base} manpower`, 'Manpower needed', 'On leave (person-weeks)', 'Crew available', 'Employees', 'Contractors', 'Spare employees', 'Employees on leave'];
    const iso = (d: Date) => d.toISOString().slice(0, 10);
    const lines = fc.rows.map(r => [r.week, iso(r.start), iso(r.end), r.baseStems ?? '', r.expectedStems ?? '', r.planned ? 'Harvest plan' : `${base} x growth`,
      r.baseHours?.toFixed(1) ?? '', r.hours?.toFixed(1) ?? '', r.rate?.toFixed(1) ?? '', r.baseManpower?.toFixed(1) ?? '', r.manpower ?? '',
      r.onLeave.toFixed(1), r.available.toFixed(1), r.employees ?? '', r.contractors ?? '', r.spare ?? '',
      leavePeople(r.week).map(p => `${p.name} (${p.days}d${p.status === 'PENDING' ? ', pending' : ''})`).join('; ')]);
    const csv = [head, ...lines].map(l => l.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `manpower-forecast-${year}.csv`; a.click(); URL.revokeObjectURL(a.href);
  };

  if (!modelYears.length) return <div className="card p-10 text-center text-sm text-gray-500">Upload a year of TA 100 hours and stems (2025) to build the manpower forecast.</div>;

  const yearOptions = [...new Set([now.year, now.year + 1, now.year + 2, year])].sort();
  const set = <K extends keyof ForecastSettings>(k: K, v: ForecastSettings[K]) => setDraft(d => ({ ...d, [k]: v }));
  const maxBar = Math.max(1, ...fc.rows.map(r => Math.max(r.manpower ?? 0, r.baseManpower ?? 0, r.available)));
  const m = fc.model;

  return (
    <div className="space-y-5 labour-forecast">
      {/* Header */}
      <div className="card p-4 flex flex-wrap items-center gap-3">
        <div className="min-w-0">
          <h3 className="font-bold text-gray-900 text-lg flex items-center gap-2"><CalendarRange size={18} className="text-brand-700" /> {fc.rows.length}-Week Predictive Manpower Forecast</h3>
          <p className="text-xs text-gray-500">People needed each week of {year} for the stems expected to be harvested, modelled on {base}{draft.model === 'efficient' ? ' at the efficiency of its best weeks' : ''}.</p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2 print:hidden">
          <label className="text-sm font-semibold text-gray-700">Forecast year</label>
          <select className="form-select !w-auto" value={year} onChange={e => setYear(+e.target.value)}>{yearOptions.map(y => <option key={y} value={y}>{y}</option>)}</select>
          <button className="btn-secondary" onClick={exportCsv}><Download size={14} /> CSV</button>
          <button className="btn-secondary" onClick={() => window.print()}><Printer size={14} /> Print</button>
        </div>
      </div>

      {/* Settings */}
      <div className="card overflow-hidden print:hidden">
        <button type="button" onClick={() => setSettingsOpen(o => !o)} className="w-full px-4 py-3 flex items-center gap-2 text-left bg-gray-50 border-b border-gray-100">
          <ChevronDown size={15} className={`text-gray-500 transition-transform ${settingsOpen ? '' : '-rotate-90'}`} />
          <Settings2 size={15} className="text-gray-600" /><span className="font-semibold text-gray-800">Model parameters</span>
          {settingsDirty && <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200">Not saved</span>}
        </button>
        {settingsOpen && (
          <div className="p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <label className="text-xs font-semibold text-gray-600">Model year
                <select className="form-select mt-1" value={draft.baseYear} onChange={e => set('baseYear', +e.target.value)}>{modelYears.map(y => <option key={y} value={y}>{y}</option>)}</select>
              </label>
              <label className="text-xs font-semibold text-gray-600">Staffing standard
                <select className="form-select mt-1" value={draft.model} onChange={e => set('model', e.target.value as ForecastSettings['model'])}>
                  <option value="efficient">Most efficient (best 25% of {base} weeks)</option>
                  <option value="typical">Typical ({base} average)</option>
                </select>
              </label>
              <label className="text-xs font-semibold text-gray-600">Stems vs {base} (weeks without a harvest plan)
                <div className="flex items-center gap-1 mt-1"><input type="number" step="0.5" className="form-input" value={+(draft.growth * 100).toFixed(2)} onChange={e => set('growth', (parseFloat(e.target.value) || 0) / 100)} /><span className="text-gray-500">%</span></div>
              </label>
              <label className="text-xs font-semibold text-gray-600">Productivity gain target
                <div className="flex items-center gap-1 mt-1"><input type="number" step="0.5" className="form-input" value={+(draft.productivityGain * 100).toFixed(2)} onChange={e => set('productivityGain', (parseFloat(e.target.value) || 0) / 100)} /><span className="text-gray-500">%</span></div>
              </label>
              <label className="text-xs font-semibold text-gray-600">Standard hours per person per week
                <input type="number" step="0.5" className="form-input mt-1" value={draft.hoursPerWorker} onChange={e => set('hoursPerWorker', parseFloat(e.target.value) || 40)} />
              </label>
              <label className="text-xs font-semibold text-gray-600">Unplanned absence allowance
                <div className="flex items-center gap-1 mt-1"><input type="number" step="0.5" min="0" className="form-input" value={+(draft.absence * 100).toFixed(2)} onChange={e => set('absence', Math.max(0, (parseFloat(e.target.value) || 0) / 100))} /><span className="text-gray-500">%</span></div>
                <span className="block font-normal text-[10px] text-gray-400 mt-0.5">Sick days and no-shows. Leave recorded in the app is taken off separately.</span>
              </label>
              <label className="text-xs font-semibold text-gray-600">Core crew (employees)
                <input type="number" min="0" className="form-input mt-1" placeholder={`${defaultCrew} (active roster)`} value={draft.coreCrew ?? ''} onChange={e => set('coreCrew', e.target.value === '' ? null : Math.max(0, parseInt(e.target.value, 10) || 0))} />
                <span className="block font-normal text-[10px] text-gray-400 mt-0.5">Blank = {defaultCrew} active on the Employee Roster · {latestCrew} on the latest TA 100 week</span>
              </label>
              <label className="text-xs font-semibold text-gray-600">Employees on leave (recorded in the app)
                <select className="form-select mt-1" value={draft.leave} onChange={e => set('leave', e.target.value as ForecastSettings['leave'])}>
                  <option value="approved">Take off approved leave</option>
                  <option value="all">Take off approved + pending leave</option>
                  <option value="none">Do not take off leave</option>
                </select>
                <span className="block font-normal text-[10px] text-gray-400 mt-0.5">{year}: {n1(leaveTotals.approved)} approved · {n1(leaveTotals.pending)} pending person-weeks</span>
              </label>
              <label className="text-xs font-semibold text-gray-600 flex items-start gap-2 pt-5">
                <input type="checkbox" className="mt-0.5" checked={draft.useOvertime} onChange={e => set('useOvertime', e.target.checked)} />
                <span>Plan overtime up to the {(limits.otRatio * 100).toFixed(0)}% limit<span className="block font-normal text-[10px] text-gray-400">One person = {n1(fc.capacity)} h/week</span></span>
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {canEdit && <button className="btn-primary" disabled={busy || !settingsDirty} onClick={saveSettings}><Save size={14} /> Save parameters for {year}</button>}
              {settingsDirty && data && <button className="btn-secondary" disabled={busy} onClick={() => setDraft(data.settings)}><RotateCcw size={14} /> Undo changes</button>}
              <span className="text-[11px] text-gray-400">The forecast updates as you change a parameter; saving keeps them for everyone.</span>
            </div>
          </div>
        )}
      </div>

      {msg && <p className={`text-sm ${msg.ok ? 'text-emerald-700' : 'text-red-600'} print:hidden`}>{msg.text}</p>}

      {m.kind === 'none' ? (
        <div className="card p-8 text-center text-sm text-gray-500">{base} has only {m.points} week(s) with both TA 100 hours and stems. Upload more of {base} (at least 4 weeks, ideally all 52) to build the forecast.</div>
      ) : <>
        {/* Summary */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
          <Stat icon={<Flower2 size={18} />} tone="bg-pink-50 text-pink-700" label={`Stems expected in ${year}`} value={n0(t.stems)}
            sub={<><span>{base}: {n0(t.baseStems)}</span><Change now={t.stems} before={t.baseStems} /></>} />
          <Stat icon={<Clock size={18} />} tone="bg-violet-50 text-violet-700" label="Labour hours needed (employees + contractors)" value={n0(t.hours)}
            sub={<><span>{base}: {n0(t.baseHours)}</span><Change now={t.comparedHours} before={t.baseComparedHours} invert />{t.baseComparedHours > t.comparedHours && <span className="text-emerald-700">{n0(t.baseComparedHours - t.comparedHours)} h fewer</span>}</>} />
          <Stat icon={<TrendingUp size={18} />} tone="bg-emerald-50 text-emerald-700" label="Planned stems per labour hour" value={t.rate == null ? '–' : n1(t.rate)}
            sub={<><span>{base}: {t.baseRate == null ? '–' : n1(t.baseRate)}</span><Change now={t.rate} before={t.baseRate} /></>} />
          <Stat icon={<Users size={18} />} tone="bg-blue-50 text-blue-700" label="Average manpower per week" value={n1(t.avgManpower)}
            sub={<>{t.baseAvgManpower != null && <span>{base}: {n1(t.baseAvgManpower)}</span>}<Change now={t.avgManpower} before={t.baseAvgManpower} invert /></>} />
          <Stat icon={<HardHat size={18} />} tone="bg-amber-50 text-amber-700" label={`Peak: week ${t.peak?.week ?? '–'}`} value={t.peak ? `${t.peak.manpower} people` : '–'}
            sub={<span>{t.contractorWeeks} week(s) above the crew available · {n0(t.contractorPersonWeeks)} contractor person-weeks</span>} />
          <Stat icon={<Palmtree size={18} />} tone="bg-teal-50 text-teal-700" label={`Lowest: week ${t.low?.week ?? '–'}`} value={t.low ? `${t.low.manpower} people` : '–'}
            sub={<span>{t.spareWeeks} week(s) below the crew available · {n0(t.sparePersonWeeks)} spare person-weeks for vacation</span>} />
        </div>

        {/* Leave recorded in the app */}
        <div className="rounded-lg bg-teal-50 border border-teal-200 text-teal-900 text-xs px-4 py-3 flex flex-wrap items-start gap-x-4 gap-y-1">
          <p className="font-semibold flex items-center gap-1.5"><Palmtree size={14} /> Leave recorded in the app</p>
          {draft.leave === 'none' ? <p>Not taken off the core crew (parameter set to &ldquo;Do not take off leave&rdquo;).</p> : t.leaveWeeks === 0 ? (
            <p>No {draft.leave === 'all' ? 'approved or pending' : 'approved'} leave falls in {year} yet; the full core crew of {fc.coreCrew} is available every week.</p>
          ) : (
            <p>
              <b>{n1(t.leavePersonWeeks)} person-weeks</b> of {draft.leave === 'all' ? 'approved and pending' : 'approved'} leave across <b>{t.leaveWeeks} week(s)</b> are taken off the core crew of {fc.coreCrew}.
              {(() => { const top = [...fc.rows].sort((a, b) => b.onLeave - a.onLeave)[0]; return top && top.onLeave > 0 ? <> Most away: week {top.week} ({n1(top.onLeave)} people, {n1(top.available)} available).</> : null; })()}
              {t.leaveContractorWeeks > 0 && <> <b className="text-amber-800">{t.leaveContractorWeeks} week(s) need contractors only because of leave.</b></>}
              {draft.leave === 'approved' && leaveTotals.pending > 0 && <> {n1(leaveTotals.pending)} pending person-weeks are not counted yet.</>}
            </p>
          )}
        </div>

        {/* Chart */}
        <div className="card p-4 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div><h3 className="font-bold text-gray-900 flex items-center gap-2"><Users size={16} className="text-blue-600" /> Manpower needed per week</h3>
              <p className="text-[11px] text-gray-500">Employees up to the crew available (core crew less those on leave), contractors above it; the grey tick is what {base} actually used.</p></div>
            <div className="flex flex-wrap gap-3 text-[11px] text-gray-600">
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-blue-600" />Employees</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-amber-500" />Contractors</span>
              <span className="flex items-center gap-1"><span className="w-3 h-0.5 bg-gray-700" />{base} manpower</span>
              <span className="flex items-center gap-1"><span className="w-3 border-t-2 border-dashed border-red-400" />Crew available (core {fc.coreCrew} − leave)</span>
            </div>
          </div>
          <div className="relative h-56 border-b border-gray-200">
            <div className="absolute inset-0 flex items-end gap-[2px]">
              {fc.rows.map(r => (
                <div key={r.week} className="flex-1 min-w-0 h-full flex flex-col justify-end relative group"
                  title={`Week ${r.week} (${md(r.start)} – ${md(r.end)}): ${r.manpower ?? '–'} people (${r.employees ?? 0} employees + ${r.contractors ?? 0} contractors) for ${r.expectedStems == null ? '–' : n0(r.expectedStems)} stems · crew available ${n1(r.available)}${r.onLeave ? ` (${n1(r.onLeave)} on leave)` : ''}${r.baseManpower != null ? ` · ${base}: ${n1(r.baseManpower)}` : ''}`}>
                  {r.contractors ? <div className="bg-amber-500 rounded-t-sm" style={{ height: `${(r.contractors / maxBar) * 100}%` }} /> : null}
                  <div className={`bg-blue-600 ${r.contractors ? '' : 'rounded-t-sm'} group-hover:bg-blue-700`} style={{ height: `${((r.employees ?? 0) / maxBar) * 100}%` }} />
                  {r.baseManpower != null && <div className="absolute left-0 right-0 h-0.5 bg-gray-700" style={{ bottom: `${(r.baseManpower / maxBar) * 100}%` }} />}
                  <div className="absolute -left-px -right-px border-t-2 border-dashed border-red-400 pointer-events-none" style={{ bottom: `${(r.available / maxBar) * 100}%` }} />
                </div>
              ))}
            </div>
          </div>
          <div className="flex gap-[2px]">{fc.rows.map(r => <span key={r.week} className="flex-1 text-center text-[8px] text-gray-400">{r.week % 4 === 1 ? r.week : ''}</span>)}</div>
        </div>

        {/* How it works */}
        <div className="rounded-lg bg-blue-50 border border-blue-200 text-blue-900 text-xs px-4 py-3 space-y-1">
          <p className="font-semibold flex items-center gap-1.5"><Info size={14} /> How the forecast is worked out</p>
          {m.kind === 'regression' ? (
            <p>From {m.points} weeks of {base}: labour hours ≈ <b>{n0(Math.max(0, m.fixedHours))} h base crew</b> + <b>{n1(m.hoursPer1000)} h per 1,000 stems</b>{m.fit != null && <> (volume explains {(m.fit * 100).toFixed(0)}% of the weekly hours)</>}, plus a seasonal adjustment for each week from the same weeks of {base}.
              {draft.model === 'efficient' && <> Most efficient: {n0(-m.efficientGap)} h a week less than the {base} average, the level its best 25% of weeks reached.</>}</p>
          ) : (
            <p>{base} has {m.points} weeks of data, too few for a volume model, so its overall {m.baseRate == null ? '–' : n1(m.baseRate)} stems per labour hour is used with a seasonal adjustment.</p>
          )}
          <p>No week is planned above {base}&apos;s best {m.bestRate == null ? '–' : n1(m.bestRate)} stems per labour hour. Manpower = hours ÷ {n1(fc.capacity)} h per person ({draft.hoursPerWorker} h{draft.useOvertime ? ` + overtime within the ${(limits.otRatio * 100).toFixed(0)}% limit` : ''}{draft.absence ? `, less ${(draft.absence * 100).toFixed(1)}% unplanned absence` : ''}), rounded up. Employees on {draft.leave === 'none' ? 'leave are not taken off' : `${draft.leave === 'all' ? 'approved or pending' : 'approved'} leave in the app are taken off the core crew for the days they are away`}; anyone needed beyond the crew available is a contractor. Stems {includeDumped ? 'include' : 'exclude'} the dumped stems (the Dumped stems switch above).</p>
        </div>

        {/* Week by week */}
        <div className="card overflow-hidden">
          <div className="px-4 py-3 flex flex-wrap items-center gap-2 border-b border-gray-100">
            <h3 className="font-bold text-gray-900">Week by week</h3>
            <span className="text-xs text-gray-500">Type the stems expected for a week to replace {base} × growth; clear it to go back.</span>
            {canEdit && (
              <div className="ml-auto flex flex-wrap gap-2 print:hidden">
                <button className="btn-secondary !py-1.5 text-xs" onClick={() => setPasteOpen(o => !o)}><ClipboardPaste size={13} /> Paste harvest plan</button>
                {(data?.plan.length ?? 0) > 0 && <button className="btn-secondary !py-1.5 text-xs" disabled={busy} onClick={() => { if (confirm(`Clear the harvest plan for all ${data!.plan.length} week(s) and go back to ${base} × growth?`)) saveStems(data!.plan.map(p => ({ week: p.week, expectedStems: null }))); }}><RotateCcw size={13} /> Clear plan</button>}
                {edits.size > 0 && <>
                  <button className="btn-secondary !py-1.5 text-xs" disabled={busy} onClick={() => setEdits(new Map())}>Undo</button>
                  <button className="btn-primary !py-1.5 text-xs" disabled={busy} onClick={saveEdits}><Save size={13} /> Save {edits.size} week{edits.size === 1 ? '' : 's'}</button>
                </>}
              </div>
            )}
          </div>
          {pasteOpen && canEdit && (
            <div className="p-4 border-b border-gray-100 bg-gray-50 space-y-2 print:hidden">
              <p className="text-xs text-gray-600">Paste the cells from Google Sheets (or a CSV) with the columns <b>Week #</b> and <b>Expected Stems</b>. A Year column, if there is one, keeps only {year}.</p>
              <textarea className="form-input font-mono text-xs h-24" value={pasteText} onChange={e => setPasteText(e.target.value)} placeholder={'Week #\tExpected Stems\n1\t420,000\n2\t455,000'} />
              <div className="flex flex-wrap items-center gap-2">
                <button className="btn-primary !py-1.5 text-xs" disabled={busy || !pasted.length} onClick={async () => { await saveStems(pasted.map(p => ({ week: p.week, expectedStems: p.stems }))); setPasteText(''); setPasteOpen(false); }}>Save {pasted.length} week{pasted.length === 1 ? '' : 's'}</button>
                {pasteText.trim() && !pasted.length && <span className="text-xs text-red-600">No week numbers and stems were found.</span>}
                {pasted.length > 0 && <span className="text-xs text-gray-500">Weeks {pasted[0].week}–{pasted[pasted.length - 1].week}, {n0(pasted.reduce((s, p) => s + p.stems, 0))} stems in total.</span>}
              </div>
            </div>
          )}
          <div className="overflow-x-auto max-h-[36rem] overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-[#0f3d2e] text-white uppercase text-[10px] tracking-wide z-10">
                <tr>
                  <th className="px-3 py-2.5 text-left">Week</th>
                  <th className="px-2 py-2.5 text-right">{base} stems</th>
                  <th className="px-2 py-2.5 text-right bg-[#14513c]">Expected stems</th>
                  <th className="px-2 py-2.5 text-right">{base} hours</th>
                  <th className="px-2 py-2.5 text-right bg-[#14513c]">Hours needed</th>
                  <th className="px-2 py-2.5 text-right">{base} stems/h</th>
                  <th className="px-2 py-2.5 text-right bg-[#14513c]">Target stems/h</th>
                  <th className="px-2 py-2.5 text-right">{base} manpower</th>
                  <th className="px-2 py-2.5 text-right bg-[#14513c]">Manpower needed</th>
                  <th className="px-2 py-2.5 text-right bg-[#1f5f5a]" title="Person-weeks of employees on leave recorded in the app (number of people in brackets)">On leave</th>
                  <th className="px-2 py-2.5 text-right">Crew available</th>
                  <th className="px-2 py-2.5 text-right">Employees</th>
                  <th className="px-2 py-2.5 text-right bg-[#5c4a1d]">Contractors</th>
                  <th className="px-2 py-2.5 text-right">Spare</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {fc.rows.map(r => <Row key={r.week} r={r} canEdit={canEdit} edit={edits.get(r.week)} isCurrent={year === now.year && r.week === now.week} leave={leavePeople(r.week)}
                  onEdit={v => setEdits(m0 => { const m2 = new Map(m0); const saved = data?.plan.find(p => p.week === r.week); if ((saved ? String(saved.expectedStems) : '') === v.replace(/[,\s]/g, '')) m2.delete(r.week); else m2.set(r.week, v); return m2; })} />)}
              </tbody>
              <tfoot className="bg-gray-50 font-semibold text-gray-800 border-t-2 border-gray-200">
                <tr>
                  <td className="px-3 py-2">Total / average</td>
                  <td className="px-2 py-2 text-right">{n0(t.baseStems)}</td>
                  <td className="px-2 py-2 text-right">{n0(t.stems)}</td>
                  <td className="px-2 py-2 text-right">{n0(t.baseHours)}</td>
                  <td className="px-2 py-2 text-right">{n0(t.hours)}</td>
                  <td className="px-2 py-2 text-right">{t.baseRate == null ? '–' : n1(t.baseRate)}</td>
                  <td className="px-2 py-2 text-right">{t.rate == null ? '–' : n1(t.rate)}</td>
                  <td className="px-2 py-2 text-right">{t.baseAvgManpower == null ? '–' : n1(t.baseAvgManpower)}</td>
                  <td className="px-2 py-2 text-right">{n1(t.avgManpower)}</td>
                  <td className="px-2 py-2 text-right">{n1(t.leavePersonWeeks)}</td>
                  <td className="px-2 py-2 text-right" colSpan={4}><span className="text-[11px] font-normal text-gray-500">{n0(t.contractorPersonWeeks)} contractor · {n0(t.sparePersonWeeks)} spare person-weeks</span></td>
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="px-4 py-2 text-[10px] text-gray-400 border-t border-gray-100">Hours = employee hours worked (regular + overtime) + contractor hours. {base} manpower = employees who worked + the average contract workers per day. Manpower needed is rounded up to whole people. On leave = person-weeks of employees away on leave recorded in the app (3 days = 0.4; hover to see who). Crew available = core crew − on leave. Spare = available employees not needed that week (schedule vacation or reduce hours). A <b>plan</b> badge marks weeks with HR&apos;s expected stems.</p>
        </div>
      </>}
    </div>
  );
}

function Row({ r, canEdit, edit, onEdit, isCurrent, leave }: { r: ForecastRow; canEdit: boolean; edit: string | undefined; onEdit: (v: string) => void; isCurrent: boolean; leave: ForecastLeaveWeek['people'] }) {
  const dash = <span className="text-gray-300">–</span>;
  const diff = r.manpower != null && r.baseManpower != null ? r.manpower - r.baseManpower : null;
  return (
    <tr className={`${isCurrent ? 'bg-brand-50' : ''} ${r.contractors ? 'bg-amber-50/30' : ''}`}>
      <td className="px-3 py-1.5 whitespace-nowrap"><span className="font-semibold text-gray-900">Wk {r.week}</span> <span className="text-[10px] text-gray-400">{md(r.start)}–{md(r.end)}</span></td>
      <td className="px-2 py-1.5 text-right text-gray-500">{r.baseStems == null ? dash : n0(r.baseStems)}</td>
      <td className="px-2 py-1.5 text-right bg-emerald-50/40">
        {canEdit ? (
          <div className="flex items-center justify-end gap-1">
            {r.planned && edit === undefined && <span className="text-[9px] font-bold px-1 rounded bg-emerald-600 text-white">PLAN</span>}
            <input className={`w-24 text-right rounded border px-1.5 py-0.5 text-xs print:border-0 ${edit !== undefined ? 'border-amber-400 bg-amber-50' : r.planned ? 'border-emerald-300 font-semibold' : 'border-gray-200'}`}
              inputMode="numeric" value={edit ?? (r.planned && r.expectedStems != null ? n0(r.expectedStems) : '')} placeholder={r.expectedStems == null ? '–' : n0(r.expectedStems)}
              onChange={e => onEdit(e.target.value)} />
          </div>
        ) : <span className={r.planned ? 'font-semibold' : ''}>{r.expectedStems == null ? dash : n0(r.expectedStems)}</span>}
      </td>
      <td className="px-2 py-1.5 text-right text-gray-500">{r.baseHours == null ? dash : n0(r.baseHours)}</td>
      <td className="px-2 py-1.5 text-right font-semibold bg-emerald-50/40">{r.hours == null ? dash : n0(r.hours)}</td>
      <td className="px-2 py-1.5 text-right text-gray-500">{r.baseRate == null ? dash : n1(r.baseRate)}</td>
      <td className="px-2 py-1.5 text-right bg-emerald-50/40">{r.rate == null ? dash : n1(r.rate)}</td>
      <td className="px-2 py-1.5 text-right text-gray-500">{r.baseManpower == null ? dash : n1(r.baseManpower)}</td>
      <td className="px-2 py-1.5 text-right bg-emerald-50/40">
        {r.manpower == null ? dash : <span className="font-bold text-gray-900">{r.manpower}</span>}
        {diff != null && Math.abs(diff) >= 0.5 && <span className={`ml-1 text-[10px] font-semibold ${diff < 0 ? 'text-emerald-700' : 'text-red-600'}`}>{diff > 0 ? '+' : ''}{n0(diff)}</span>}
      </td>
      <td className="px-2 py-1.5 text-right bg-teal-50/40" title={leave.length ? leave.map(p => `${p.name} — ${p.department}, ${p.days} day${p.days === 1 ? '' : 's'}${p.category ? ` (${p.category})` : ''}${p.status === 'PENDING' ? ' · pending' : ''}`).join('\n') : undefined}>
        {r.onLeave > 0 ? <span className="text-teal-800 font-semibold cursor-help underline decoration-dotted">{n1(r.onLeave)}<span className="font-normal text-[10px] text-teal-700"> ({leave.length})</span></span> : dash}
      </td>
      <td className="px-2 py-1.5 text-right text-gray-600">{n1(r.available)}</td>
      <td className="px-2 py-1.5 text-right">{r.employees == null ? dash : r.employees}</td>
      <td className="px-2 py-1.5 text-right bg-amber-50/50">{r.contractors ? <span className="font-bold text-amber-800">{r.contractors}</span> : dash}</td>
      <td className="px-2 py-1.5 text-right">{r.spare ? <span className="text-teal-700">{r.spare}</span> : dash}</td>
    </tr>
  );
}
