import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CalendarRange, Flower2, Clock, Users, HardHat, Palmtree, TrendingUp, TrendingDown, Printer, Download, Save, RotateCcw, Settings2, Info,
  ClipboardPaste, LayoutDashboard, Table2, Building2, Search, ArrowUpDown, X, ChevronLeft, ChevronRight, AlertTriangle,
} from 'lucide-react';
import { labourApi, parseTable, toNum } from '../api/labour';
import type { LabourWeek, LabourLimits, ForecastSettings, ForecastData, ForecastLeaveWeek } from '../api/labour';
import { buildForecast, isoWeekOf, surgeWindows, departmentMix, SURGE_CONTRACTORS } from '../utils/labourForecast';
import type { ForecastRow, StaffingStatus, DeptMix } from '../utils/labourForecast';

/**
 * Labour Efficiency › Manpower forecast: how many people are needed each week of the coming year for the stems
 * expected to be harvested. The default method is the Manpower Forecast sheet's (3-year average stems × growth ÷ baseline
 * stems per hour ÷ hours per worker, compared with the core capacity); the 2025 labour model is the other method.
 * See utils/labourForecast for the arithmetic.
 */

const n0 = (n: number) => n.toLocaleString('en-CA', { maximumFractionDigits: 0 });
const n1 = (n: number) => n.toLocaleString('en-CA', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const n2 = (n: number) => n.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pctTxt = (n: number) => `${n >= 0 ? '+' : ''}${(n * 100).toFixed(1)}%`;
const md = (d: Date) => `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`;
const errMsg = (e: unknown, d: string) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e instanceof Error ? e.message : d);
const DEFAULTS: ForecastSettings = { baseYear: 2025, growth: 0.05, model: 'efficient', hoursPerWorker: 50, useOvertime: false, absence: 0, coreCrew: null, productivityGain: 0, leave: 'approved', method: 'sheet', baselineRate: null };
const dash = <span className="text-gray-300">–</span>;

type Tab = 'executive' | 'schedule' | 'departments' | 'parameters';
type SortKey = 'week' | 'manpower' | 'contractors' | 'stems';
const STATUSES: StaffingStatus[] = ['Peak Surge', 'Contractors Needed', 'Core Sufficient'];
const STATUS_STYLE: Record<StaffingStatus, string> = {
  'Peak Surge': 'bg-red-50 text-red-700 border-red-200',
  'Contractors Needed': 'bg-amber-50 text-amber-800 border-amber-200',
  'Core Sufficient': 'bg-emerald-50 text-emerald-700 border-emerald-200',
};
const StatusBadge = ({ s }: { s: StaffingStatus | null }) => (s ? <span className={`inline-block whitespace-nowrap text-[10px] font-bold px-1.5 py-0.5 rounded-full border ${STATUS_STYLE[s]}`}>{s}</span> : dash);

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
  const [tab, setTab] = useState<Tab>('executive');
  const [openWeek, setOpenWeek] = useState<number | null>(null);
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | StaffingStatus>('all');
  const [sortKey, setSortKey] = useState<SortKey>('week');
  const [sortDesc, setSortDesc] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');

  const modelYears = useMemo(() => [...new Set(weeks.filter(w => w.hasHours && w.produced != null).map(w => w.year))].sort((a, b) => b - a), [weeks]);
  const latestCrew = useMemo(() => weeks.find(w => w.hasHours)?.headcount ?? 0, [weeks]);

  const load = useCallback(async () => {
    setMsg(null);
    try {
      const d = await labourApi.forecast(year);
      // 2025 is the comparison / model year unless HR chose another; if it has no data yet, fall back to the latest year that has.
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
  const leavePeople = (week: number): ForecastLeaveWeek['people'] => (leaveWeeks.get(week)?.people || []).filter(p => draft.leave === 'all' || (draft.leave === 'approved' && p.status === 'APPROVED'));

  const fc = useMemo(() => buildForecast({ weeks, year, settings: draft, plan, includeDumped, otLimit: limits.otRatio, defaultCrew, leave: leaveMap }), [weeks, year, draft, plan, includeDumped, limits.otRatio, defaultCrew, leaveMap]);
  const t = fc.totals, base = draft.baseYear, m = fc.model, sheet = draft.method === 'sheet';
  const settingsDirty = !!data && JSON.stringify(draft) !== JSON.stringify(data.settings);
  const mix: DeptMix[] = useMemo(() => departmentMix(fc.rows, data?.mix?.departments || []), [fc.rows, data]);
  const windows = useMemo(() => surgeWindows(fc.rows), [fc.rows]);

  const counts = useMemo(() => {
    const c: Record<StaffingStatus, number> = { 'Peak Surge': 0, 'Contractors Needed': 0, 'Core Sufficient': 0 };
    for (const r of fc.rows) if (r.status) c[r.status]++;
    return c;
  }, [fc.rows]);
  const scheduleRows = useMemo(() => {
    const term = q.trim().toLowerCase();
    const list = fc.rows.filter(r => (statusFilter === 'all' || r.status === statusFilter)
      && (!term || String(r.week) === term || `week ${r.week}`.includes(term) || (r.status || '').toLowerCase().includes(term)));
    const val = (r: ForecastRow) => sortKey === 'week' ? r.week : sortKey === 'manpower' ? r.manpower ?? -1 : sortKey === 'contractors' ? r.contractors ?? -1 : r.expectedStems ?? -1;
    return [...list].sort((a, b) => ((val(a) - val(b)) || (a.week - b.week)) * (sortDesc ? -1 : 1));
  }, [fc.rows, q, statusFilter, sortKey, sortDesc]);

  // Arrow keys and Escape in the week window.
  useEffect(() => {
    if (openWeek == null) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenWeek(null);
      else if (e.key === 'ArrowLeft') setOpenWeek(w => (w && w > 1 ? w - 1 : w));
      else if (e.key === 'ArrowRight') setOpenWeek(w => (w && w < fc.rows.length ? w + 1 : w));
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [openWeek, fc.rows.length]);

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
      setMsg({ ok: true, text: `Expected stems saved for ${r.saved} week(s)${r.cleared ? `; ${r.cleared} week(s) back to the ${sheet ? '3-year average' : base} × growth` : ''}.` });
      await load();
    } catch (e) { setMsg({ ok: false, text: errMsg(e, 'Could not save the expected stems') }); }
    finally { setBusy(false); }
  };
  const saveEdits = () => saveStems([...edits].map(([week, v]) => ({ week, expectedStems: v.trim() === '' ? null : Math.round(toNum(v)) })));
  const pasted = useMemo(() => (pasteText.trim() ? parsePlan(pasteText, year) : []), [pasteText, year]);

  const exportCsv = () => {
    const head = ['Week', 'Start', 'End', ...m.historyYears.map(y => `${y} stems`), '3-yr avg stems', 'Trend stems', 'Seasonal index', `${base} stems`, 'Expected stems', 'Source', `${base} labour hours`, 'Labour hours needed',
      'Target stems per hour', `${base} manpower`, 'Headcount needed', 'On leave (person-weeks)', 'Core capacity', 'Crew available', 'Employees', 'Contractor gap', 'Spare employees', 'Staffing status', 'Employees on leave',
      ...mix.map(d => `${d.department} headcount`)];
    const iso = (d: Date) => d.toISOString().slice(0, 10);
    const lines = fc.rows.map((r, i) => [r.week, iso(r.start), iso(r.end), ...r.hist.map(v => v ?? ''), r.avgStems?.toFixed(0) ?? '', r.trendStems?.toFixed(0) ?? '', r.seasonalIndex?.toFixed(3) ?? '',
      r.baseStems ?? '', r.expectedStems ?? '', r.planned ? 'Harvest plan' : sheet ? '3-yr average x growth' : `${base} x growth`,
      r.baseHours?.toFixed(1) ?? '', r.hours?.toFixed(1) ?? '', r.rate?.toFixed(1) ?? '', r.baseManpower?.toFixed(1) ?? '', r.manpower ?? '',
      r.onLeave.toFixed(1), fc.coreCrew, r.available.toFixed(1), r.employees ?? '', r.contractors ?? '', r.spare ?? '', r.status ?? '',
      leavePeople(r.week).map(p => `${p.name} (${p.days}d${p.status === 'PENDING' ? ', pending' : ''})`).join('; '),
      ...mix.map(d => d.weekly[i] == null ? '' : d.weekly[i]!.toFixed(1))]);
    const csv = [head, ...lines].map(l => l.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `manpower-forecast-${year}.csv`; a.click(); URL.revokeObjectURL(a.href);
  };

  if (!modelYears.length) return <div className="card p-10 text-center text-sm text-gray-500">Upload a year of TA 100 hours and stems to build the manpower forecast.</div>;

  const yearOptions = [...new Set([now.year, now.year + 1, now.year + 2, year])].sort();
  const set = <K extends keyof ForecastSettings>(k: K, v: ForecastSettings[K]) => setDraft(d => ({ ...d, [k]: v }));
  const maxBar = Math.max(1, ...fc.rows.map(r => Math.max(r.manpower ?? 0, r.baseManpower ?? 0, r.available)));
  const sortBy = (k: SortKey) => { if (sortKey === k) setSortDesc(d => !d); else { setSortKey(k); setSortDesc(k !== 'week'); } };
  const openRow = openWeek == null ? null : fc.rows.find(r => r.week === openWeek) || null;
  const sourceLabel = sheet ? `the ${m.historyYears[0]}–${m.historyYears[2]} average` : String(base);

  const TabButton = ({ id, icon, label }: { id: Tab; icon: React.ReactNode; label: string }) => (
    <button type="button" onClick={() => setTab(id)} className={`px-3 md:px-4 py-2 text-sm font-semibold inline-flex items-center gap-1.5 whitespace-nowrap ${tab === id ? 'bg-brand-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}>{icon}{label}</button>
  );

  return (
    <div className="space-y-5 labour-forecast">
      {/* Header */}
      <div className="card p-4 flex flex-wrap items-center gap-3">
        <div className="min-w-0">
          <h3 className="font-bold text-gray-900 text-lg flex items-center gap-2"><CalendarRange size={18} className="text-brand-700" /> {fc.rows.length}-Week Predictive Manpower Forecast ({year})</h3>
          <p className="text-xs text-gray-500">People needed each week of {year} for the stems expected to be harvested — {sheet ? `from the ${m.historyYears[0]}–${m.historyYears[2]} stems history` : `modelled on ${base}${draft.model === 'efficient' ? ' at the efficiency of its best weeks' : ''}`}.</p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2 print:hidden">
          <label className="text-sm font-semibold text-gray-700">Forecast year</label>
          <select className="form-select !w-auto" value={year} onChange={e => setYear(+e.target.value)}>{yearOptions.map(y => <option key={y} value={y}>{y}</option>)}</select>
          <button className="btn-secondary" onClick={exportCsv}><Download size={14} /> CSV</button>
          <button className="btn-secondary" onClick={() => window.print()}><Printer size={14} /> Print</button>
        </div>
      </div>

      {settingsDirty && (
        <div className="rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-sm px-4 py-2.5 flex flex-wrap items-center gap-3 print:hidden">
          <span className="font-semibold">Parameters changed (not saved).</span> The forecast below already uses them.
          <span className="ml-auto flex gap-2">
            {data && <button className="btn-secondary !py-1.5 text-xs" disabled={busy} onClick={() => setDraft(data.settings)}><RotateCcw size={13} /> Undo</button>}
            {canEdit && <button className="btn-primary !py-1.5 text-xs" disabled={busy} onClick={saveSettings}><Save size={13} /> Save parameters for {year}</button>}
          </span>
        </div>
      )}
      {msg && <p className={`text-sm ${msg.ok ? 'text-emerald-700' : 'text-red-600'} print:hidden`}>{msg.text}</p>}

      {/* Tabs */}
      <div className="flex rounded-xl overflow-x-auto border border-gray-200 w-fit max-w-full print:hidden">
        <TabButton id="executive" icon={<LayoutDashboard size={14} />} label="Executive forecast & curve" />
        <TabButton id="schedule" icon={<Table2 size={14} />} label="52-week schedule" />
        <TabButton id="departments" icon={<Building2 size={14} />} label="Department mix" />
        <TabButton id="parameters" icon={<Settings2 size={14} />} label="Model parameters" />
      </div>

      {m.kind === 'none' ? (
        <div className="card p-8 text-center text-sm text-gray-500 space-y-2">
          {sheet
            ? <p>The sheet method needs stems for at least one of {m.historyYears.join(', ')} and a baseline stems per labour hour (a year with at least 4 weeks of TA 100 hours, contractor hours and stems). Upload them, or type a baseline in <b>Model parameters</b>.</p>
            : <p>{base} has only {m.points} week(s) with both TA 100 hours and stems. Upload more of {base} (at least 4 weeks, ideally all 52), or switch the forecast method in <b>Model parameters</b>.</p>}
          {tab !== 'parameters' && <button className="btn-secondary" onClick={() => setTab('parameters')}>Open model parameters</button>}
        </div>
      ) : null}

      {/* ── Executive forecast & curve ── */}
      {tab === 'executive' && m.kind !== 'none' && <>
        <div className="card p-4 space-y-2 print:hidden">
          <p className="text-sm font-semibold text-gray-800">Quick edit drivers</p>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <label className="text-xs font-semibold text-gray-600">Weekly hours per worker
              <input type="number" step="0.5" className="form-input mt-1" value={draft.hoursPerWorker} onChange={e => set('hoursPerWorker', parseFloat(e.target.value) || 40)} />
            </label>
            <label className="text-xs font-semibold text-gray-600">Projected growth rate
              <div className="flex items-center gap-1 mt-1"><input type="number" step="0.5" className="form-input" value={+(draft.growth * 100).toFixed(2)} onChange={e => set('growth', (parseFloat(e.target.value) || 0) / 100)} /><span className="text-gray-500">%</span></div>
            </label>
            {sheet && (
              <label className="text-xs font-semibold text-gray-600">Baseline stems / labour hour
                <input type="number" step="0.1" className="form-input mt-1" placeholder={m.autoBaselineRate ? n1(m.autoBaselineRate) : '–'} value={draft.baselineRate ?? ''} onChange={e => set('baselineRate', e.target.value === '' ? null : Math.max(0, parseFloat(e.target.value) || 0) || null)} />
              </label>
            )}
            <label className="text-xs font-semibold text-gray-600">Core staff capacity
              <input type="number" min="0" className="form-input mt-1" placeholder={`${defaultCrew}`} value={draft.coreCrew ?? ''} onChange={e => set('coreCrew', e.target.value === '' ? null : Math.max(0, parseInt(e.target.value, 10) || 0))} />
            </label>
          </div>
          <p className="text-[11px] text-gray-400">Changes recalculate every week straight away. Blank baseline or core capacity = calculated (see Model parameters).</p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
          <Stat icon={<Flower2 size={18} />} tone="bg-pink-50 text-pink-700" label={`Total projected stems ${year}`} value={n0(t.stems)}
            sub={<><span>{base}: {n0(t.baseStems)}</span><Change now={t.stems} before={t.baseStems} /></>} />
          <Stat icon={<Clock size={18} />} tone="bg-violet-50 text-violet-700" label="Total projected labour hours" value={n0(t.hours)}
            sub={<><span>{base}: {n0(t.baseHours)}</span><Change now={t.comparedHours} before={t.baseComparedHours} invert /><span>{t.rate == null ? '' : `${n1(t.rate)} stems/h`}</span></>} />
          <Stat icon={<Users size={18} />} tone="bg-blue-50 text-blue-700" label="Avg weekly manpower" value={n1(t.avgManpower)}
            sub={<>{t.baseAvgManpower != null && <span>{base}: {n1(t.baseAvgManpower)}</span>}<Change now={t.avgManpower} before={t.baseAvgManpower} invert /></>} />
          <Stat icon={<TrendingUp size={18} />} tone="bg-amber-50 text-amber-700" label={`Peak weekly manpower · Peak Week #${t.peak?.week ?? '–'}`} value={t.peak ? `${t.peak.manpower} workers` : '–'}
            sub={<span>Core capacity {fc.coreCrew} · {t.surgeWeeks} peak surge week(s)</span>} />
          <Stat icon={<HardHat size={18} />} tone="bg-red-50 text-red-700" label="Max contractor gap" value={`${t.maxContractors} workers`}
            sub={<span>Avg contractor need {n1(t.avgContractors)} · {t.contractorWeeks} week(s) with contractors</span>} />
          <Stat icon={<Palmtree size={18} />} tone="bg-teal-50 text-teal-700" label={`Lowest week #${t.low?.week ?? '–'}`} value={t.low ? `${t.low.manpower} workers` : '–'}
            sub={<span>{t.spareWeeks} week(s) below the crew available · {n0(t.sparePersonWeeks)} spare person-weeks for vacation</span>} />
        </div>

        {/* Leave recorded in the app */}
        <div className="rounded-lg bg-teal-50 border border-teal-200 text-teal-900 text-xs px-4 py-3 flex flex-wrap items-start gap-x-4 gap-y-1">
          <p className="font-semibold flex items-center gap-1.5"><Palmtree size={14} /> Leave recorded in the app</p>
          {draft.leave === 'none' ? <p>Not taken off the core capacity (parameter set to &ldquo;Do not take off leave&rdquo;).</p> : t.leaveWeeks === 0 ? (
            <p>No {draft.leave === 'all' ? 'approved or pending' : 'approved'} leave falls in {year} yet; the full core capacity of {fc.coreCrew} is available every week.</p>
          ) : (
            <p>
              <b>{n1(t.leavePersonWeeks)} person-weeks</b> of {draft.leave === 'all' ? 'approved and pending' : 'approved'} leave across <b>{t.leaveWeeks} week(s)</b> are taken off the core capacity of {fc.coreCrew}.
              {(() => { const top = [...fc.rows].sort((a, b) => b.onLeave - a.onLeave)[0]; return top && top.onLeave > 0 ? <> Most away: week {top.week} ({n1(top.onLeave)} people, {n1(top.available)} available).</> : null; })()}
              {t.leaveContractorWeeks > 0 && <> <b className="text-amber-800">{t.leaveContractorWeeks} week(s) need contractors only because of leave.</b></>}
              {draft.leave === 'approved' && leaveTotals.pending > 0 && <> {n1(leaveTotals.pending)} pending person-weeks are not counted yet.</>}
            </p>
          )}
        </div>

        {/* Chart */}
        <div className="card p-4 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div><h3 className="font-bold text-gray-900 flex items-center gap-2"><Users size={16} className="text-blue-600" /> Headcount needed vs core capacity</h3>
              <p className="text-[11px] text-gray-500">Employees up to the crew available (core capacity less those on leave), contractors above it; the grey tick is what {base} actually used. Click a week for its profile.</p></div>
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
                <button key={r.week} type="button" onClick={() => setOpenWeek(r.week)} className="flex-1 min-w-0 h-full flex flex-col justify-end relative group"
                  title={`Week ${r.week} (${md(r.start)} – ${md(r.end)}): ${r.manpower ?? '–'} people (${r.employees ?? 0} employees + ${r.contractors ?? 0} contractors) for ${r.expectedStems == null ? '–' : n0(r.expectedStems)} stems · crew available ${n1(r.available)}${r.onLeave ? ` (${n1(r.onLeave)} on leave)` : ''}${r.baseManpower != null ? ` · ${base}: ${n1(r.baseManpower)}` : ''}`}>
                  {r.contractors ? <div className="bg-amber-500 rounded-t-sm" style={{ height: `${(r.contractors / maxBar) * 100}%` }} /> : null}
                  <div className={`bg-blue-600 ${r.contractors ? '' : 'rounded-t-sm'} group-hover:bg-blue-700`} style={{ height: `${((r.employees ?? 0) / maxBar) * 100}%` }} />
                  {r.baseManpower != null && <div className="absolute left-0 right-0 h-0.5 bg-gray-700" style={{ bottom: `${(r.baseManpower / maxBar) * 100}%` }} />}
                  <div className="absolute -left-px -right-px border-t-2 border-dashed border-red-400 pointer-events-none" style={{ bottom: `${(r.available / maxBar) * 100}%` }} />
                </button>
              ))}
            </div>
          </div>
          <div className="flex gap-[2px]">{fc.rows.map(r => <span key={r.week} className="flex-1 text-center text-[8px] text-gray-400">{r.week % 4 === 1 ? r.week : ''}</span>)}</div>
        </div>

        {/* Contractor surge windows */}
        <div className="card p-4 space-y-2">
          <h3 className="font-bold text-gray-900 flex items-center gap-2"><HardHat size={16} className="text-amber-600" /> Top contractor surge windows</h3>
          {windows.length === 0 ? <p className="text-sm text-emerald-700">No week needs contractors: the crew available covers every week.</p> : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {windows.map(w => (
                <button key={w.from} type="button" onClick={() => setOpenWeek(w.peakWeek)} className="text-left rounded-lg border border-gray-200 hover:bg-gray-50 px-3 py-2 flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-gray-900">{w.from === w.to ? `Week ${w.from}` : `Weeks ${w.from}–${w.to}`} <span className="font-normal text-gray-500">({w.weeks} week{w.weeks === 1 ? '' : 's'})</span></p>
                    <p className="text-[11px] text-gray-500">Peak {w.peak} contractors in week {w.peakWeek} · {n0(w.personWeeks)} contractor person-weeks</p>
                  </div>
                  <StatusBadge s={w.surge ? 'Peak Surge' : 'Contractors Needed'} />
                </button>
              ))}
            </div>
          )}
        </div>

        {/* How it works */}
        <div className="rounded-lg bg-blue-50 border border-blue-200 text-blue-900 text-xs px-4 py-3 space-y-1">
          <p className="font-semibold flex items-center gap-1.5"><Info size={14} /> How the forecast is worked out</p>
          {m.kind === 'sheet' ? (
            <p>Projected stems = the average of the same week in {m.historyYears.join(', ')} (blank weeks ignored) × (1 {draft.growth >= 0 ? '+' : '−'} {Math.abs(draft.growth * 100).toFixed(1)}% growth), or HR&apos;s harvest plan for the week. Required hours = projected stems ÷ <b>{n1(m.baselineRate || 0)} stems per labour hour</b> ({draft.baselineRate ? 'your baseline' : `${m.baselineYear} stems ÷ employee + contractor hours`}).
              Headcount needed = hours ÷ {n1(fc.capacity)} h per worker, rounded up. Contractor gap = headcount above the crew available. Peak Surge = {SURGE_CONTRACTORS} or more contractors.</p>
          ) : m.kind === 'regression' ? (
            <p>From {m.points} weeks of {base}: labour hours ≈ <b>{n0(Math.max(0, m.fixedHours))} h base crew</b> + <b>{n1(m.hoursPer1000)} h per 1,000 stems</b>{m.fit != null && <> (volume explains {(m.fit * 100).toFixed(0)}% of the weekly hours)</>}, plus a seasonal adjustment for each week from the same weeks of {base}.
              {draft.model === 'efficient' && <> Most efficient: {n0(-m.efficientGap)} h a week less than the {base} average, the level its best 25% of weeks reached.</>} No week is planned above {base}&apos;s best {m.bestRate == null ? '–' : n1(m.bestRate)} stems per labour hour.</p>
          ) : (
            <p>{base} has {m.points} weeks of data, too few for a volume model, so its overall {m.baseRate == null ? '–' : n1(m.baseRate)} stems per labour hour is used with a seasonal adjustment.</p>
          )}
          <p>Manpower = hours ÷ {n1(fc.capacity)} h per person ({draft.hoursPerWorker} h{draft.useOvertime ? ` + overtime within the ${(limits.otRatio * 100).toFixed(0)}% limit` : ''}{draft.absence ? `, less ${(draft.absence * 100).toFixed(1)}% unplanned absence` : ''}), rounded up. Employees on {draft.leave === 'none' ? 'leave are not taken off' : `${draft.leave === 'all' ? 'approved or pending' : 'approved'} leave in the app are taken off the core capacity for the days they are away`}. Stems {includeDumped ? 'include' : 'exclude'} the dumped stems (the Dumped stems switch above).</p>
        </div>
      </>}

      {/* ── 52-week schedule ── */}
      {tab === 'schedule' && m.kind !== 'none' && (
        <div className="card overflow-hidden">
          <div className="px-4 py-3 space-y-3 border-b border-gray-100">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-bold text-gray-900">52-week schedule</h3>
              <span className="text-xs text-gray-500">Type the stems expected for a week to replace {sourceLabel} × growth; clear it to go back.</span>
              {canEdit && (
                <div className="ml-auto flex flex-wrap gap-2 print:hidden">
                  <button className="btn-secondary !py-1.5 text-xs" onClick={() => setPasteOpen(o => !o)}><ClipboardPaste size={13} /> Paste harvest plan</button>
                  {(data?.plan.length ?? 0) > 0 && <button className="btn-secondary !py-1.5 text-xs" disabled={busy} onClick={() => { if (confirm(`Clear the harvest plan for all ${data!.plan.length} week(s) and go back to ${sourceLabel} × growth?`)) saveStems(data!.plan.map(p => ({ week: p.week, expectedStems: null }))); }}><RotateCcw size={13} /> Clear plan</button>}
                  {edits.size > 0 && <>
                    <button className="btn-secondary !py-1.5 text-xs" disabled={busy} onClick={() => setEdits(new Map())}>Undo</button>
                    <button className="btn-primary !py-1.5 text-xs" disabled={busy} onClick={saveEdits}><Save size={13} /> Save {edits.size} week{edits.size === 1 ? '' : 's'}</button>
                  </>}
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 print:hidden">
              <div className="relative"><Search size={13} className="absolute left-2.5 top-2.5 text-gray-400" /><input className="form-input !py-1.5 pl-8 w-44 text-xs" placeholder="Search week or status…" value={q} onChange={e => setQ(e.target.value)} /></div>
              <div className="flex flex-wrap rounded-lg overflow-hidden border border-gray-200 text-xs font-semibold">
                <button className={`px-3 py-1.5 ${statusFilter === 'all' ? 'bg-[#0f3d2e] text-white' : 'bg-white text-gray-600'}`} onClick={() => setStatusFilter('all')}>All ({fc.rows.length})</button>
                {STATUSES.map(s => <button key={s} className={`px-3 py-1.5 border-l border-gray-200 ${statusFilter === s ? 'bg-[#0f3d2e] text-white' : 'bg-white text-gray-600'}`} onClick={() => setStatusFilter(s)}>{s} ({counts[s]})</button>)}
              </div>
              <label className="text-xs text-gray-600 flex items-center gap-1.5 ml-auto">Sort by
                <select className="form-select !w-auto !py-1 text-xs" value={sortKey} onChange={e => { setSortKey(e.target.value as SortKey); setSortDesc(e.target.value !== 'week'); }}>
                  <option value="week">Week number</option><option value="manpower">Headcount needed</option><option value="contractors">Contractor gap</option><option value="stems">Projected stems</option>
                </select>
                <button className="btn-secondary !py-1 !px-2 text-xs" onClick={() => setSortDesc(d => !d)} title="Reverse the order"><ArrowUpDown size={12} /> {sortDesc ? 'High → low' : 'Low → high'}</button>
              </label>
            </div>
            {canEdit && pasteOpen && (
              <div className="p-3 rounded-lg border border-gray-200 bg-gray-50 space-y-2 print:hidden">
                <p className="text-xs text-gray-600">Paste the cells from Google Sheets (or a CSV) with the columns <b>Week #</b> and <b>Expected Stems</b>. A Year column, if there is one, keeps only {year}.</p>
                <textarea className="form-input font-mono text-xs h-24" value={pasteText} onChange={e => setPasteText(e.target.value)} placeholder={'Week #\tExpected Stems\n1\t420,000\n2\t455,000'} />
                <div className="flex flex-wrap items-center gap-2">
                  <button className="btn-primary !py-1.5 text-xs" disabled={busy || !pasted.length} onClick={async () => { await saveStems(pasted.map(p => ({ week: p.week, expectedStems: p.stems }))); setPasteText(''); setPasteOpen(false); }}>Save {pasted.length} week{pasted.length === 1 ? '' : 's'}</button>
                  {pasteText.trim() && !pasted.length && <span className="text-xs text-red-600">No week numbers and stems were found.</span>}
                  {pasted.length > 0 && <span className="text-xs text-gray-500">Weeks {pasted[0].week}–{pasted[pasted.length - 1].week}, {n0(pasted.reduce((s, p) => s + p.stems, 0))} stems in total.</span>}
                </div>
              </div>
            )}
          </div>
          <div className="overflow-x-auto max-h-[36rem] overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-[#0f3d2e] text-white uppercase text-[10px] tracking-wide z-10">
                <tr>
                  <th className="px-3 py-2.5 text-left cursor-pointer" onClick={() => sortBy('week')}>Week</th>
                  {sheet && <th className="px-2 py-2.5 text-right" title={`Average of ${m.historyYears.join(', ')}`}>3-yr avg stems</th>}
                  {sheet && <th className="px-2 py-2.5 text-right" title="This week's 3-year average ÷ the 52-week average">Seasonal idx</th>}
                  <th className="px-2 py-2.5 text-right">{base} stems</th>
                  <th className="px-2 py-2.5 text-right bg-[#14513c] cursor-pointer" onClick={() => sortBy('stems')}>Projected stems</th>
                  <th className="px-2 py-2.5 text-right">{base} hours</th>
                  <th className="px-2 py-2.5 text-right bg-[#14513c]">Hours needed</th>
                  <th className="px-2 py-2.5 text-right">{base} manpower</th>
                  <th className="px-2 py-2.5 text-right bg-[#14513c] cursor-pointer" onClick={() => sortBy('manpower')}>Headcount needed</th>
                  <th className="px-2 py-2.5 text-right bg-[#1f5f5a]" title="Person-weeks of employees on leave recorded in the app (number of people in brackets)">On leave</th>
                  <th className="px-2 py-2.5 text-right" title="Core capacity less the employees on leave">Crew available</th>
                  <th className="px-2 py-2.5 text-right">Employees</th>
                  <th className="px-2 py-2.5 text-right bg-[#5c4a1d] cursor-pointer" onClick={() => sortBy('contractors')}>Contractor gap</th>
                  <th className="px-2 py-2.5 text-right">Spare</th>
                  <th className="px-2 py-2.5 text-left">Staffing status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {scheduleRows.map(r => <Row key={r.week} r={r} sheet={sheet} canEdit={canEdit} edit={edits.get(r.week)} isCurrent={year === now.year && r.week === now.week} leave={leavePeople(r.week)} onOpen={() => setOpenWeek(r.week)}
                  onEdit={v => setEdits(m0 => { const m2 = new Map(m0); const saved = data?.plan.find(p => p.week === r.week); if ((saved ? String(saved.expectedStems) : '') === v.replace(/[,\s]/g, '')) m2.delete(r.week); else m2.set(r.week, v); return m2; })} />)}
                {scheduleRows.length === 0 && <tr><td colSpan={15} className="px-3 py-6 text-center text-gray-400">No week matches.</td></tr>}
              </tbody>
              {scheduleRows.length === fc.rows.length && (
                <tfoot className="bg-gray-50 font-semibold text-gray-800 border-t-2 border-gray-200">
                  <tr>
                    <td className="px-3 py-2">Total / average</td>
                    {sheet && <td className="px-2 py-2 text-right">{n0(fc.rows.reduce((s, r) => s + (r.avgStems ?? 0), 0))}</td>}
                    {sheet && <td className="px-2 py-2" />}
                    <td className="px-2 py-2 text-right">{n0(t.baseStems)}</td>
                    <td className="px-2 py-2 text-right">{n0(t.stems)}</td>
                    <td className="px-2 py-2 text-right">{n0(t.baseHours)}</td>
                    <td className="px-2 py-2 text-right">{n0(t.hours)}</td>
                    <td className="px-2 py-2 text-right">{t.baseAvgManpower == null ? '–' : n1(t.baseAvgManpower)}</td>
                    <td className="px-2 py-2 text-right">{n1(t.avgManpower)}</td>
                    <td className="px-2 py-2 text-right">{n1(t.leavePersonWeeks)}</td>
                    <td className="px-2 py-2 text-right" colSpan={5}><span className="text-[11px] font-normal text-gray-500">{n0(t.contractorPersonWeeks)} contractor · {n0(t.sparePersonWeeks)} spare person-weeks</span></td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
          <p className="px-4 py-2 text-[10px] text-gray-400 border-t border-gray-100">Hours = employee hours worked (regular + overtime) + contractor hours. {base} manpower = employees who worked + the average contract workers per day. Headcount needed is rounded up to whole people. On leave = person-weeks of employees away on leave recorded in the app (3 days = 0.4; hover to see who). Crew available = core capacity − on leave. Contractor gap = headcount needed above the crew available. Spare = available employees not needed that week. Status: Peak Surge = {SURGE_CONTRACTORS}+ contractors, Contractors Needed = 1–{SURGE_CONTRACTORS - 1}, Core Sufficient = none. A <b>plan</b> badge marks weeks with HR&apos;s expected stems. Click a week for its profile.</p>
        </div>
      )}

      {/* ── Department mix ── */}
      {tab === 'departments' && m.kind !== 'none' && (
        <div className="space-y-4">
          {mix.length === 0 ? <div className="card p-8 text-center text-sm text-gray-500">The department mix needs TA 100 hours for at least 4 weeks of a year.</div> : <>
            <div className="rounded-lg bg-blue-50 border border-blue-200 text-blue-900 text-xs px-4 py-3 flex items-start gap-2">
              <Info size={14} className="shrink-0 mt-0.5" />
              <p>Each department&apos;s share of the <b>{data?.mix?.year}</b> average headcount (employees who worked each week, departments from the Employee Roster, {data?.mix?.weeks} weeks) is applied to the headcount needed each week. Department figures are not rounded, so they add up to the week&apos;s total.</p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
              {mix.map(d => (
                <div key={d.department} className="card p-4 space-y-1.5">
                  <p className="font-semibold text-gray-900">{d.department}</p>
                  <div className="flex items-end justify-between"><span className="text-2xl font-bold text-gray-900">{n1(d.avg)}</span><span className="text-sm font-semibold text-blue-700">{(d.share * 100).toFixed(1)}%</span></div>
                  <div className="h-1.5 rounded-full bg-gray-100 overflow-hidden"><div className="h-full bg-blue-600" style={{ width: `${d.share * 100}%` }} /></div>
                  <p className="text-[11px] text-gray-500">{data?.mix?.year} avg headcount · forecast peak {n1(d.peak)} · 52-wk avg {n1(d.weeklyAvg)}</p>
                </div>
              ))}
            </div>
            <div className="card overflow-hidden">
              <div className="px-4 py-3 border-b border-gray-100"><h3 className="font-bold text-gray-900">Weekly headcount by department</h3></div>
              <div className="overflow-x-auto max-h-[32rem] overflow-y-auto">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-[#0f3d2e] text-white uppercase text-[10px] tracking-wide"><tr>
                    <th className="px-3 py-2.5 text-left">Week</th>{mix.map(d => <th key={d.department} className="px-2 py-2.5 text-right">{d.department}</th>)}<th className="px-2 py-2.5 text-right bg-[#14513c]">Total</th>
                  </tr></thead>
                  <tbody className="divide-y divide-gray-100">
                    {fc.rows.map((r, i) => (
                      <tr key={r.week} onClick={() => setOpenWeek(r.week)} className="cursor-pointer hover:bg-emerald-50/40">
                        <td className="px-3 py-1.5 font-semibold whitespace-nowrap">Wk {r.week} <span className="text-[10px] font-normal text-gray-400">{md(r.start)}</span></td>
                        {mix.map(d => <td key={d.department} className="px-2 py-1.5 text-right">{d.weekly[i] == null ? dash : n1(d.weekly[i]!)}</td>)}
                        <td className="px-2 py-1.5 text-right font-bold bg-emerald-50/40">{r.manpower ?? dash}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-gray-50 font-semibold text-gray-800 border-t-2 border-gray-200">
                    <tr><td className="px-3 py-2">Peak</td>{mix.map(d => <td key={d.department} className="px-2 py-2 text-right">{n1(d.peak)}</td>)}<td className="px-2 py-2 text-right">{t.peak?.manpower ?? '–'}</td></tr>
                    <tr><td className="px-3 py-2">52-week avg</td>{mix.map(d => <td key={d.department} className="px-2 py-2 text-right">{n1(d.weeklyAvg)}</td>)}<td className="px-2 py-2 text-right">{n1(t.avgManpower)}</td></tr>
                  </tfoot>
                </table>
              </div>
            </div>
          </>}
        </div>
      )}

      {/* ── Model parameters & assumptions ── */}
      {tab === 'parameters' && (
        <div className="space-y-4">
          <div className="card overflow-hidden">
            <div className="px-4 py-3 bg-gray-50 border-b border-gray-100 font-semibold text-gray-800 flex items-center gap-2"><Settings2 size={15} /> Model drivers</div>
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-gray-500"><th className="px-4 py-2">Driver</th><th className="px-4 py-2 text-right">Value</th><th className="px-4 py-2">Source</th></tr></thead>
              <tbody className="divide-y divide-gray-50">
                <tr><td className="px-4 py-2">Forecast method</td><td className="px-4 py-2 text-right font-semibold">{sheet ? '3-year sheet method' : `${base} model`}</td><td className="px-4 py-2 text-xs text-gray-500">Adjustable</td></tr>
                {sheet && <tr><td className="px-4 py-2">Baseline blended stems / hr</td><td className="px-4 py-2 text-right font-semibold">{m.baselineRate ? n1(m.baselineRate) : '–'}</td>
                  <td className="px-4 py-2 text-xs text-gray-500">{draft.baselineRate ? 'Adjustable (your baseline)' : m.autoBaselineRate ? `Calculated: ${m.baselineYear} stems ÷ (employee + contractor hours)` : 'Needs a year with 4+ weeks of hours and stems'}</td></tr>}
                <tr><td className="px-4 py-2">Weekly hours per worker</td><td className="px-4 py-2 text-right font-semibold">{draft.hoursPerWorker} h{draft.useOvertime || draft.absence ? ` (${n1(fc.capacity)} h usable)` : ''}</td><td className="px-4 py-2 text-xs text-gray-500">Adjustable</td></tr>
                <tr><td className="px-4 py-2">Core staff capacity</td><td className="px-4 py-2 text-right font-semibold">{fc.coreCrew} workers</td>
                  <td className="px-4 py-2 text-xs text-gray-500">{draft.coreCrew != null ? 'Adjustable (your number)' : `Calculated: active employees on the Employee Roster${m.baselineYear ? ` (${n1(m.avgHeadcount)} worked per week in ${m.baselineYear})` : ''}`}</td></tr>
                <tr><td className="px-4 py-2">Projected growth rate</td><td className="px-4 py-2 text-right font-semibold">{(draft.growth * 100).toFixed(1)}%</td><td className="px-4 py-2 text-xs text-gray-500">Adjustable</td></tr>
                <tr><td className="px-4 py-2">{sheet ? 'Stems history used' : 'Model year'}</td><td className="px-4 py-2 text-right font-semibold">{sheet ? m.historyYears.join(', ') : base}</td><td className="px-4 py-2 text-xs text-gray-500">{sheet ? `Calculated: the 3 years before ${year}` : 'Adjustable'}</td></tr>
                <tr><td className="px-4 py-2">Employees on leave</td><td className="px-4 py-2 text-right font-semibold">{draft.leave === 'none' ? 'Not taken off' : draft.leave === 'all' ? 'Approved + pending' : 'Approved'}</td><td className="px-4 py-2 text-xs text-gray-500">Adjustable · from the leave recorded in the app</td></tr>
                <tr><td className="px-4 py-2">Peak Surge threshold</td><td className="px-4 py-2 text-right font-semibold">{SURGE_CONTRACTORS}+ contractors</td><td className="px-4 py-2 text-xs text-gray-500">Fixed</td></tr>
              </tbody>
            </table>
          </div>

          <div className="card p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <label className="text-xs font-semibold text-gray-600">Forecast method
                <select className="form-select mt-1" value={draft.method} onChange={e => set('method', e.target.value as ForecastSettings['method'])}>
                  <option value="sheet">3-year sheet method (average stems ÷ baseline stems/hr)</option>
                  <option value="model">{base} labour model (hours fitted to stems)</option>
                </select>
              </label>
              {sheet && (
                <label className="text-xs font-semibold text-gray-600">Baseline stems / labour hour
                  <input type="number" step="0.1" className="form-input mt-1" placeholder={m.autoBaselineRate ? `${n1(m.autoBaselineRate)} (calculated)` : 'calculated'} value={draft.baselineRate ?? ''} onChange={e => set('baselineRate', e.target.value === '' ? null : Math.max(0, parseFloat(e.target.value) || 0) || null)} />
                  <span className="block font-normal text-[10px] text-gray-400 mt-0.5">Blank = {m.autoBaselineRate ? `${n1(m.autoBaselineRate)}, ${m.baselineYear} stems ÷ employee + contractor hours` : 'calculated from the latest year'}</span>
                </label>
              )}
              <label className="text-xs font-semibold text-gray-600">{sheet ? 'Compare with year' : 'Model year'}
                <select className="form-select mt-1" value={draft.baseYear} onChange={e => set('baseYear', +e.target.value)}>{modelYears.map(y => <option key={y} value={y}>{y}</option>)}</select>
              </label>
              {!sheet && (
                <label className="text-xs font-semibold text-gray-600">Staffing standard
                  <select className="form-select mt-1" value={draft.model} onChange={e => set('model', e.target.value as ForecastSettings['model'])}>
                    <option value="efficient">Most efficient (best 25% of {base} weeks)</option>
                    <option value="typical">Typical ({base} average)</option>
                  </select>
                </label>
              )}
              <label className="text-xs font-semibold text-gray-600">Projected growth rate {sheet ? '' : `vs ${base} (weeks without a harvest plan)`}
                <div className="flex items-center gap-1 mt-1"><input type="number" step="0.5" className="form-input" value={+(draft.growth * 100).toFixed(2)} onChange={e => set('growth', (parseFloat(e.target.value) || 0) / 100)} /><span className="text-gray-500">%</span></div>
              </label>
              <label className="text-xs font-semibold text-gray-600">Productivity gain target
                <div className="flex items-center gap-1 mt-1"><input type="number" step="0.5" className="form-input" value={+(draft.productivityGain * 100).toFixed(2)} onChange={e => set('productivityGain', (parseFloat(e.target.value) || 0) / 100)} /><span className="text-gray-500">%</span></div>
              </label>
              <label className="text-xs font-semibold text-gray-600">Weekly hours per worker
                <input type="number" step="0.5" className="form-input mt-1" value={draft.hoursPerWorker} onChange={e => set('hoursPerWorker', parseFloat(e.target.value) || 40)} />
              </label>
              <label className="text-xs font-semibold text-gray-600">Unplanned absence allowance
                <div className="flex items-center gap-1 mt-1"><input type="number" step="0.5" min="0" className="form-input" value={+(draft.absence * 100).toFixed(2)} onChange={e => set('absence', Math.max(0, (parseFloat(e.target.value) || 0) / 100))} /><span className="text-gray-500">%</span></div>
                <span className="block font-normal text-[10px] text-gray-400 mt-0.5">Sick days and no-shows. Leave recorded in the app is taken off separately.</span>
              </label>
              <label className="text-xs font-semibold text-gray-600">Core staff capacity (employees)
                <input type="number" min="0" className="form-input mt-1" placeholder={`${defaultCrew} (active roster)`} value={draft.coreCrew ?? ''} onChange={e => set('coreCrew', e.target.value === '' ? null : Math.max(0, parseInt(e.target.value, 10) || 0))} />
                <span className="block font-normal text-[10px] text-gray-400 mt-0.5">Blank = {defaultCrew} active on the Employee Roster · {n1(m.avgHeadcount)} worked per week in {m.baselineYear ?? '–'} · {latestCrew} on the latest TA 100 week</span>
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
                <span>Add overtime up to the {(limits.otRatio * 100).toFixed(0)}% limit on top of the hours<span className="block font-normal text-[10px] text-gray-400">One person = {n1(fc.capacity)} h/week. Leave off if the hours per worker already include overtime.</span></span>
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {canEdit && <button className="btn-primary" disabled={busy || !settingsDirty} onClick={saveSettings}><Save size={14} /> Save parameters for {year}</button>}
              {settingsDirty && data && <button className="btn-secondary" disabled={busy} onClick={() => setDraft(data.settings)}><RotateCcw size={14} /> Undo changes</button>}
              <span className="text-[11px] text-gray-400">The forecast updates as you change a parameter; saving keeps them for everyone.</span>
            </div>
          </div>
        </div>
      )}

      {/* ── Week profile ── */}
      {openRow && m.kind !== 'none' && (
        <WeekModal r={openRow} fc={fc} base={base} sheet={sheet} years={m.historyYears} leave={leavePeople(openRow.week)} mix={mix} total={fc.rows.length}
          onClose={() => setOpenWeek(null)} onNav={d => setOpenWeek(w => { const x = (w ?? 1) + d; return x >= 1 && x <= fc.rows.length ? x : w; })} />
      )}
    </div>
  );
}

function WeekModal({ r, fc, base, sheet, years, leave, mix, total, onClose, onNav }: {
  r: ForecastRow; fc: ReturnType<typeof buildForecast>; base: number; sheet: boolean; years: number[]; leave: ForecastLeaveWeek['people']; mix: DeptMix[]; total: number;
  onClose: () => void; onNav: (delta: number) => void;
}) {
  const i = r.week - 1;
  const Box = ({ label, value, sub }: { label: string; value: React.ReactNode; sub?: React.ReactNode }) => (
    <div className="rounded-lg border border-gray-200 p-3"><p className="text-[11px] text-gray-500">{label}</p><p className="text-lg font-bold text-gray-900 leading-tight">{value}</p>{sub && <p className="text-[11px] text-gray-500">{sub}</p>}</div>
  );
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-start md:items-center justify-center p-3 overflow-y-auto print:hidden" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-3xl my-4" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-4 border-b border-gray-100 flex items-center gap-3">
          <button className="btn-secondary !py-1.5 !px-2" disabled={r.week <= 1} onClick={() => onNav(-1)} title="Previous week (←)"><ChevronLeft size={16} /></button>
          <div className="min-w-0 flex-1 text-center">
            <p className="font-bold text-gray-900 text-lg">Week {r.week} of {total} <span className="font-normal text-gray-500 text-sm">({md(r.start)} – {md(r.end)})</span></p>
            <div className="flex items-center justify-center gap-2 mt-0.5"><StatusBadge s={r.status} />{r.planned && <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-600 text-white">HARVEST PLAN</span>}</div>
          </div>
          <button className="btn-secondary !py-1.5 !px-2" disabled={r.week >= total} onClick={() => onNav(1)} title="Next week (→)"><ChevronRight size={16} /></button>
          <button className="btn-secondary !py-1.5 !px-2" onClick={onClose} title="Close (Esc)"><X size={16} /></button>
        </div>
        <div className="p-5 space-y-5">
          <div>
            <p className="text-xs font-semibold text-gray-700 mb-2">Stems history{sheet ? ' (the sheet columns)' : ''}</p>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
              {years.map((y, k) => <Box key={y} label={`${y} stems`} value={r.hist[k] == null ? '–' : n0(r.hist[k]!)} />)}
              <Box label="3-yr average" value={r.avgStems == null ? '–' : n0(r.avgStems)} sub={r.seasonalIndex == null ? undefined : `Seasonal index ${n2(r.seasonalIndex)}`} />
              <Box label="Linear trend" value={r.trendStems == null ? '–' : n0(r.trendStems)} sub="Shown for reference" />
              <Box label={`${base} stems`} value={r.baseStems == null ? '–' : n0(r.baseStems)} sub={r.baseHours == null ? undefined : `${n0(r.baseHours)} h · ${r.baseManpower == null ? '–' : n1(r.baseManpower)} people`} />
            </div>
          </div>
          <div>
            <p className="text-xs font-semibold text-gray-700 mb-2">Forecast</p>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
              <Box label="Projected stems" value={r.expectedStems == null ? '–' : n0(r.expectedStems)} sub={r.planned ? 'HR harvest plan' : sheet ? '3-yr average × growth' : `${base} × growth`} />
              <Box label="Labour hours needed" value={r.hours == null ? '–' : n0(r.hours)} sub={r.rate == null ? undefined : `${n1(r.rate)} stems/h`} />
              <Box label="Headcount needed" value={r.manpower ?? '–'} sub={r.manpowerExact == null ? undefined : `${n2(r.manpowerExact)} exact · ${n1(fc.capacity)} h each`} />
              <Box label="vs last year used" value={r.manpower != null && r.baseManpower != null ? `${r.manpower - r.baseManpower >= 0 ? '+' : ''}${n1(r.manpower - r.baseManpower)}` : '–'} sub={`people vs ${base}`} />
            </div>
          </div>
          <div>
            <p className="text-xs font-semibold text-gray-700 mb-2">Staffing</p>
            <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
              <Box label="Core capacity" value={fc.coreCrew} />
              <Box label="On leave" value={n1(r.onLeave)} sub="person-weeks" />
              <Box label="Crew available" value={n1(r.available)} />
              <Box label="Employees" value={r.employees ?? '–'} sub={r.spare ? `${r.spare} spare` : undefined} />
              <Box label="Contractor gap" value={r.contractors ?? '–'} />
            </div>
            {leave.length > 0 && (
              <div className="mt-2 rounded-lg bg-teal-50 border border-teal-200 px-3 py-2 text-xs text-teal-900">
                <p className="font-semibold flex items-center gap-1.5"><AlertTriangle size={12} /> On leave this week ({leave.length})</p>
                <ul className="mt-1 columns-1 md:columns-2">{leave.map((p, k) => <li key={k}>{p.name} <span className="text-teal-700">· {p.department} · {p.days} day{p.days === 1 ? '' : 's'}{p.category ? ` · ${p.category}` : ''}{p.status === 'PENDING' ? ' · pending' : ''}</span></li>)}</ul>
              </div>
            )}
          </div>
          {mix.length > 0 && r.manpower != null && (
            <div>
              <p className="text-xs font-semibold text-gray-700 mb-2">Department allocation</p>
              <div className="space-y-1.5">
                {mix.map(d => (
                  <div key={d.department} className="flex items-center gap-3 text-xs">
                    <span className="w-44 truncate text-gray-700">{d.department}</span>
                    <div className="flex-1 h-2 rounded-full bg-gray-100 overflow-hidden"><div className="h-full bg-blue-600" style={{ width: `${d.share * 100}%` }} /></div>
                    <span className="w-10 text-right text-gray-400">{(d.share * 100).toFixed(0)}%</span>
                    <span className="w-12 text-right font-semibold text-gray-900">{d.weekly[i] == null ? '–' : n1(d.weekly[i]!)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          <p className="text-[11px] text-gray-400">Use ← and → to move between weeks, Esc to close.</p>
        </div>
      </div>
    </div>
  );
}

function Row({ r, sheet, canEdit, edit, onEdit, isCurrent, leave, onOpen }: {
  r: ForecastRow; sheet: boolean; canEdit: boolean; edit: string | undefined; onEdit: (v: string) => void; isCurrent: boolean; leave: ForecastLeaveWeek['people']; onOpen: () => void;
}) {
  const diff = r.manpower != null && r.baseManpower != null ? r.manpower - r.baseManpower : null;
  return (
    <tr className={`${isCurrent ? 'bg-brand-50' : ''} ${r.status === 'Peak Surge' ? 'bg-red-50/40' : r.contractors ? 'bg-amber-50/30' : ''}`}>
      <td className="px-3 py-1.5 whitespace-nowrap cursor-pointer hover:underline" onClick={onOpen} title="Open the week profile"><span className="font-semibold text-gray-900">Wk {r.week}</span> <span className="text-[10px] text-gray-400">{md(r.start)}–{md(r.end)}</span></td>
      {sheet && <td className="px-2 py-1.5 text-right text-gray-600">{r.avgStems == null ? dash : n0(r.avgStems)}</td>}
      {sheet && <td className="px-2 py-1.5 text-right text-gray-500">{r.seasonalIndex == null ? dash : n2(r.seasonalIndex)}</td>}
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
      <td className="px-2 py-1.5"><StatusBadge s={r.status} /></td>
    </tr>
  );
}
