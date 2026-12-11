import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Upload, RefreshCw, Trash2, ChevronDown, AlertTriangle, CheckCircle2, Flower2, Clock, Users, HardHat, TrendingUp, TrendingDown,
  StickyNote, X, Info,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { labourApi, parseHours, parseContractors, parseStems } from '../api/labour';
import type { LabourWeek, LabourWeekDetail, LabourLimits, HoursRow, ContractorRow, StemsRow, Parsed, RiskLevel } from '../api/labour';
import LabourReport from './LabourReport';
import LabourRosterCheck from './LabourRosterCheck';
import LabourForecast from './LabourForecast';
import LabourDeptSwitches from './LabourDeptSwitches';

const n0 = (n: number) => n.toLocaleString('en-CA', { maximumFractionDigits: 0 });
const n1 = (n: number) => n.toLocaleString('en-CA', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const n2 = (n: number) => n.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
const errMsg = (e: unknown, d: string) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e instanceof Error ? e.message : d);
const weekLabel = (w: { year: number; week: number; dateRange?: string | null }) => `${w.year} · Week ${w.week}${w.dateRange ? ` (${w.dateRange.replace(' - ', ' – ')})` : ''}`;
const DUMPED_KEY = 'hollandia_labour_include_dumped';

/** Stems used for efficiency: the total stems (which include the dumped stems), or the total minus the dumped stems when "Excluded" is selected. */
const stemsCounted = (w: LabourWeek, includeDumped: boolean) => (w.produced == null ? null : includeDumped ? w.produced : Math.max(0, w.produced - (w.dumped || 0)));
const perHour = (stems: number | null, hours: number) => (stems != null && hours > 0 ? stems / hours : null);
function efficiency(w: LabourWeek | null, includeDumped: boolean) {
  if (!w) return { stems: null, emp: null, blended: null };
  const stems = stemsCounted(w, includeDumped);
  // Without the TA 100 hours for the week, stems per hour would only count contractors, so it is left blank.
  if (!w.hasHours) return { stems, emp: null, blended: null };
  return { stems, emp: perHour(stems, w.worked), blended: perHour(stems, w.worked + w.contractorHours) };
}

function Change({ now, before, label }: { now: number | null; before: number | null; label: string }) {
  if (now == null || before == null || before === 0) return <span className="text-[11px] text-gray-400">{label}: –</span>;
  const c = (now - before) / before;
  const up = c >= 0;
  return (
    <span className={`text-[11px] font-semibold inline-flex items-center gap-0.5 ${up ? 'text-emerald-700' : 'text-red-600'}`}>
      {up ? <TrendingUp size={12} /> : <TrendingDown size={12} />}{up ? '+' : ''}{(c * 100).toFixed(1)}% <span className="font-normal text-gray-500">{label}</span>
    </span>
  );
}

const LevelBadge = ({ level }: { level: RiskLevel }) => level === 'red'
  ? <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700 border border-red-200">Red</span>
  : level === 'amber'
    ? <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200">Amber</span>
    : <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">OK</span>;

// ── Upload ─────────────────────────────────────────────────────────────────

type Kind = 'hours' | 'contractors' | 'stems' | 'dumped';
const KINDS: { id: Kind; title: string; hint: string }[] = [
  { id: 'hours', title: 'TA 100 hours', hint: 'Columns: Employee Code, Employee Name, Regular Hours, Overtime Hours, Unpaid Hours, Date Range, Week #, Department, Year (the TA 100 Time Records tab).' },
  { id: 'contractors', title: 'Contractor hours', hint: 'Columns: Date, Year, Week #, Number of Hours, Number of Contract Workers, Total Hours, Contractors, Department (the Contractors tab).' },
  { id: 'stems', title: 'Total stems (incl. dumped)', hint: 'The total stems for the week, which include the dumped stems. Type one week below, or upload the Production In Stems tab (only the first block, the total stems, is read), or columns Year, Week #, Total Stems.' },
  { id: 'dumped', title: 'Dumped stems', hint: 'The dumped stems for the week. Type one week below, or upload the Production In Stems tab (only the second block, the dumped stems, is read), or columns Year, Week #, Dumped Stems. When "Excluded" is selected they are taken off the total stems.' },
];
const isStemKind = (k: Kind) => k === 'stems' || k === 'dumped';

function UploadPanel({ weeks, onSaved }: { weeks: LabourWeek[]; onSaved: (focus?: { year: number; week: number }) => void }) {
  const [kind, setKind] = useState<Kind>('hours');
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const latest = weeks[0];
  const [one, setOne] = useState({ year: String(latest?.year || new Date().getFullYear()), week: String(latest?.week || ''), value: '' });

  const parsed: Parsed<HoursRow | ContractorRow | StemsRow> | null = useMemo(() => {
    if (!text.trim()) return null;
    return kind === 'hours' ? parseHours(text) : kind === 'contractors' ? parseContractors(text) : parseStems(text, kind === 'stems' ? 'total' : 'dumped');
  }, [text, kind]);

  // What the upload holds, week by week, and which weeks are already in the app (they will be replaced).
  const preview = useMemo(() => {
    if (!parsed || parsed.error) return [];
    const m = new Map<string, { year: number; week: number; rows: number; a: number; b: number; dup: number; seen: Set<string> }>();
    for (const r of parsed.rows) {
      const k = `${r.year}-${r.week}`;
      const p = m.get(k) || { year: r.year, week: r.week, rows: 0, a: 0, b: 0, dup: 0, seen: new Set<string>() };
      p.rows++;
      if (kind === 'hours') { const h = r as HoursRow; const c = h.code.replace(/^0+(?=\d)/, ''); if (p.seen.has(c)) p.dup++; else { p.seen.add(c); p.a += h.regular + h.overtime; p.b += h.overtime; } }
      else if (kind === 'contractors') { p.a += (r as ContractorRow).totalHours; }
      else if (kind === 'stems') { p.a = (r as StemsRow).produced ?? 0; }
      else { p.a = (r as StemsRow).dumped ?? 0; }
      m.set(k, p);
    }
    return [...m.values()].sort((x, y) => y.year - x.year || y.week - x.week).map(p => {
      const have = weeks.find(w => w.year === p.year && w.week === p.week);
      const exists = !!have && (kind === 'hours' ? have.hasHours : kind === 'contractors' ? have.hasContractors : kind === 'stems' ? have.hasStems : have.hasDumped);
      // Dumped stems more than the total stems already saved for that week are almost certainly a mistake.
      const tooMany = kind === 'dumped' && !!have?.hasStems && p.a > (have.produced || 0);
      return { ...p, exists, tooMany };
    });
  }, [parsed, weeks, kind]);

  const reset = () => { setText(''); setFileName(''); };
  const save = async () => {
    if (!parsed || parsed.error || !parsed.rows.length) return;
    const replacing = preview.filter(p => p.exists).length;
    if (replacing && !confirm(`${replacing} week(s) in this upload already have ${KINDS.find(k => k.id === kind)!.title.toLowerCase()}. Replace them?`)) return;
    setBusy(true); setMsg(null);
    try {
      if (kind === 'hours') {
        const r = await labourApi.uploadHours(parsed.rows as HoursRow[]);
        setMsg({ ok: true, text: `Saved ${r.rows} employee rows for ${r.weeks.length} week(s).${r.duplicates ? ` ${r.duplicates} repeated row(s) were counted once.` : ''}${r.replaced ? ` ${r.replaced} week(s) replaced.` : ''}` });
      } else if (kind === 'contractors') {
        const r = await labourApi.uploadContractors(parsed.rows as ContractorRow[]);
        setMsg({ ok: true, text: `Saved contractor hours for ${r.weeks.length} week(s).` });
      } else {
        const r = await labourApi.saveStems(parsed.rows as StemsRow[]);
        setMsg({ ok: true, text: `Saved ${kind === 'stems' ? 'total stems' : 'dumped stems'} for ${r.saved} week(s).` });
      }
      const top = preview[0];
      reset(); onSaved(top ? { year: top.year, week: top.week } : undefined);
    } catch (e) { setMsg({ ok: false, text: errMsg(e, 'Could not save') }); }
    finally { setBusy(false); }
  };
  const saveOne = async (e: React.FormEvent) => {
    e.preventDefault();
    const year = parseInt(one.year, 10), week = parseInt(one.week, 10);
    const value = Math.round(parseFloat(one.value.replace(/,/g, '')));
    if (!year || !week || week < 1 || week > 53) { setMsg({ ok: false, text: 'Enter the year and a week number from 1 to 53.' }); return; }
    if (!Number.isFinite(value) || value < 0) { setMsg({ ok: false, text: `Enter the ${kind === 'stems' ? 'total stems' : 'dumped stems'}.` }); return; }
    const have = weeks.find(w => w.year === year && w.week === week);
    if (kind === 'dumped' && have?.hasStems && value > (have.produced || 0)) { setMsg({ ok: false, text: `Dumped stems cannot be more than the total stems for that week (${n0(have.produced || 0)}).` }); return; }
    if (kind === 'stems' && have?.hasDumped && value < (have.dumped || 0)) { setMsg({ ok: false, text: `The total stems include the dumped stems, so they cannot be less than the ${n0(have.dumped || 0)} dumped stems saved for that week.` }); return; }
    const already = kind === 'stems' ? have?.hasStems && have.produced : have?.hasDumped && have.dumped;
    if (already != null && already !== false && !confirm(`Week ${week} of ${year} already has ${n0(Number(already))} ${kind === 'stems' ? 'total' : 'dumped'} stems. Replace them?`)) return;
    setBusy(true); setMsg(null);
    try {
      await labourApi.saveStems([kind === 'stems' ? { year, week, produced: value } : { year, week, dumped: value }]);
      setMsg({ ok: true, text: `Saved ${kind === 'stems' ? 'total' : 'dumped'} stems for ${year} week ${week}.` });
      setOne(o => ({ ...o, value: '' })); onSaved({ year, week });
    } catch (er) { setMsg({ ok: false, text: errMsg(er, 'Could not save') }); }
    finally { setBusy(false); }
  };

  return (
    <div className="card p-4 md:p-5 space-y-4">
      <div className="flex flex-wrap gap-2">
        {KINDS.map(k => (
          <button key={k.id} type="button" onClick={() => { setKind(k.id); reset(); setMsg(null); setOne(o => ({ ...o, value: '' })); }}
            className={`px-3 py-1.5 rounded-lg text-sm font-semibold border ${kind === k.id ? 'bg-brand-600 text-white border-brand-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}`}>{k.title}</button>
        ))}
      </div>
      <p className="text-xs text-gray-500">{KINDS.find(k => k.id === kind)!.hint} Uploading a week again <strong>replaces</strong> that week.</p>

      {isStemKind(kind) && (
        <form onSubmit={saveOne} className="grid grid-cols-2 md:grid-cols-4 gap-2 items-end rounded-lg bg-gray-50 border border-gray-200 p-3">
          <label className="text-xs font-semibold text-gray-600">Year<input className="form-input mt-1" inputMode="numeric" value={one.year} onChange={e => setOne({ ...one, year: e.target.value })} /></label>
          <label className="text-xs font-semibold text-gray-600">Week #<input className="form-input mt-1" inputMode="numeric" value={one.week} onChange={e => setOne({ ...one, week: e.target.value })} /></label>
          <label className="text-xs font-semibold text-gray-600">{kind === 'stems' ? 'Total stems (incl. dumped)' : 'Dumped stems'}
            <input className="form-input mt-1" inputMode="numeric" value={one.value} onChange={e => setOne({ ...one, value: e.target.value })} placeholder={kind === 'stems' ? 'e.g. 665,145' : 'e.g. 62,115'} /></label>
          <button className="btn-primary justify-center" disabled={busy}>Save week</button>
        </form>
      )}

      <div className="grid md:grid-cols-[auto_1fr] gap-3 items-start">
        <label className="btn-secondary cursor-pointer justify-center">
          <Upload size={15} /> {fileName ? 'Choose another file' : 'Choose CSV file'}
          <input type="file" accept=".csv,.tsv,.txt,text/csv" className="hidden" onChange={async e => { const f = e.target.files?.[0]; if (f) { setFileName(f.name); setText(await f.text()); setMsg(null); } e.target.value = ''; }} />
        </label>
        <textarea className="form-input font-mono text-xs h-24" placeholder="…or select the cells in Google Sheets (including the heading row), copy, and paste them here."
          value={fileName ? `File: ${fileName}` : text} readOnly={!!fileName} onChange={e => { setText(e.target.value); setMsg(null); }} />
      </div>
      <p className="text-[11px] text-gray-400">In Google Sheets: open the tab, then File → Download → Comma-separated values (.csv). Or copy and paste the cells.</p>

      {parsed?.error && <p className="text-sm text-red-600">{parsed.error}</p>}
      {preview.length > 0 && (
        <div className="space-y-2">
          <div className="max-h-56 overflow-y-auto rounded-lg border border-gray-200">
            <table className="w-full text-xs">
              <thead className="bg-gray-50 sticky top-0"><tr className="text-left text-gray-600">
                <th className="px-3 py-2">Week</th>
                {kind === 'hours' && <><th className="px-3 py-2 text-right">Employees</th><th className="px-3 py-2 text-right">Hours worked</th><th className="px-3 py-2 text-right">Overtime</th></>}
                {kind === 'contractors' && <><th className="px-3 py-2 text-right">Days</th><th className="px-3 py-2 text-right">Contractor hours</th></>}
                {kind === 'stems' && <th className="px-3 py-2 text-right">Total stems (incl. dumped)</th>}
                {kind === 'dumped' && <th className="px-3 py-2 text-right">Dumped stems</th>}
                <th className="px-3 py-2"></th>
              </tr></thead>
              <tbody className="divide-y divide-gray-100">
                {preview.map(p => (
                  <tr key={`${p.year}-${p.week}`}>
                    <td className="px-3 py-1.5 font-medium">{p.year} · Wk {p.week}</td>
                    {kind === 'hours' && <><td className="px-3 py-1.5 text-right">{p.seen.size}{p.dup > 0 && <span className="ml-1 text-amber-700" title="Repeated rows are counted once">(+{p.dup} repeated)</span>}</td><td className="px-3 py-1.5 text-right">{n2(p.a)}</td><td className="px-3 py-1.5 text-right">{n2(p.b)}</td></>}
                    {kind === 'contractors' && <><td className="px-3 py-1.5 text-right">{p.rows}</td><td className="px-3 py-1.5 text-right">{n2(p.a)}</td></>}
                    {isStemKind(kind) && <td className="px-3 py-1.5 text-right">{n0(p.a)}</td>}
                    <td className="px-3 py-1.5 text-right">
                      {p.tooMany && <span className="text-red-600 font-semibold mr-2">More than the total stems</span>}
                      {p.exists && <span className="text-amber-700 font-semibold">Will replace</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button className="btn-primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : `Save ${preview.length} week${preview.length === 1 ? '' : 's'}`}</button>
            <button className="btn-secondary" onClick={reset} disabled={busy}>Clear</button>
            {parsed && parsed.ignored > 0 && <span className="text-xs text-gray-500">{parsed.ignored} row(s) without a week were skipped (totals, blank rows).</span>}
          </div>
        </div>
      )}
      {msg && <p className={`text-sm ${msg.ok ? 'text-emerald-700' : 'text-red-600'}`}>{msg.text}</p>}
    </div>
  );
}

// ── The week ───────────────────────────────────────────────────────────────

function Stat({ icon, label, value, sub, tone }: { icon: React.ReactNode; label: string; value: string; sub?: React.ReactNode; tone: string }) {
  return (
    <div className="card p-4 flex items-start gap-3">
      <div className={`p-2.5 rounded-xl shrink-0 ${tone}`}>{icon}</div>
      <div className="min-w-0">
        <p className="text-xs text-gray-500">{label}</p>
        <p className="text-xl md:text-2xl font-bold text-gray-900 leading-tight">{value}</p>
        {sub && <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5">{sub}</div>}
      </div>
    </div>
  );
}

function WeekView({ detail, limits, includeDumped, canEdit, onChanged, onDeleted }: {
  detail: LabourWeekDetail; limits: LabourLimits; includeDumped: boolean; canEdit: boolean; onChanged: () => void; onDeleted: () => void;
}) {
  const s = detail.summary!;
  const [showAll, setShowAll] = useState(false);
  const [noteFor, setNoteFor] = useState<string | null>(null);
  const [noteText, setNoteText] = useState('');
  const e = efficiency(s, includeDumped), p = efficiency(detail.previous, includeDumped), ly = efficiency(detail.lastYear, includeDumped);
  const flagged = detail.employees.filter(x => x.level !== 'ok');
  const shown = showAll ? detail.employees : flagged;
  const notesBy = (code: string) => detail.notes.filter(n => n.code === code);
  const totalHours = s.worked + s.contractorHours;
  const missing = [!s.hasHours && 'TA 100 hours', !s.hasContractors && 'contractor hours', !s.hasStems && 'total stems', !s.hasDumped && 'dumped stems'].filter(Boolean) as string[];

  const addNote = async (code: string) => {
    if (!noteText.trim()) return;
    try { await labourApi.addNote(s.year, s.week, code, noteText.trim()); setNoteFor(null); setNoteText(''); onChanged(); }
    catch (er) { alert(errMsg(er, 'Could not save the note')); }
  };
  const removeWeek = async () => {
    if (!confirm(`Remove all data for ${s.year} week ${s.week} (hours, contractor hours, stems and notes)? You can upload it again.`)) return;
    try { await labourApi.deleteWeek(s.year, s.week, 'all'); onDeleted(); } catch (er) { alert(errMsg(er, 'Could not remove the week')); }
  };

  return (
    <div className="space-y-5">
      {missing.length > 0 && (
        <div className="rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-sm px-4 py-2.5 flex items-start gap-2">
          <Info size={15} className="shrink-0 mt-0.5" /> Not uploaded yet for this week: <strong>{missing.join(', ')}</strong>. Figures that need them show a dash.
        </div>
      )}

      {/* Labour efficiency */}
      <div>
        <h3 className="font-bold text-gray-900 text-lg mb-2 flex items-center gap-2"><Flower2 size={18} className="text-emerald-600" /> Labour efficiency</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          <Stat icon={<TrendingUp size={18} />} tone="bg-emerald-50 text-emerald-700" label="Stems per labour hour (employees)" value={e.emp == null ? '–' : n1(e.emp)}
            sub={<><Change now={e.emp} before={p.emp} label="vs last week" /><Change now={e.emp} before={ly.emp} label="vs last year" /></>} />
          <Stat icon={<HardHat size={18} />} tone="bg-blue-50 text-blue-700" label="Stems per labour hour (with contractors)" value={e.blended == null ? '–' : n1(e.blended)}
            sub={<><Change now={e.blended} before={p.blended} label="vs last week" /><Change now={e.blended} before={ly.blended} label="vs last year" /></>} />
          <Stat icon={<Flower2 size={18} />} tone="bg-pink-50 text-pink-700" label={includeDumped ? 'Stems counted (total, incl. dumped)' : 'Stems counted (total − dumped)'} value={e.stems == null ? '–' : n0(e.stems)}
            sub={s.produced != null ? <span className="text-[11px] text-gray-500">{n0(s.produced)} total · {s.hasDumped ? `${n0(s.dumped || 0)} dumped (${s.produced ? pct((s.dumped || 0) / s.produced) : '0%'})` : 'dumped stems not uploaded'}</span> : undefined} />
          <Stat icon={<Clock size={18} />} tone="bg-violet-50 text-violet-700" label="Labour hours" value={n1(totalHours)}
            sub={<span className="text-[11px] text-gray-500">{n1(s.worked)} employees ({s.headcount} people) · {n1(s.contractorHours)} contractors{totalHours ? ` (${pct(s.contractorHours / totalHours)})` : ''}</span>} />
        </div>
      </div>

      {/* Overtime & fatigue audit */}
      <div className="space-y-3">
        <h3 className="font-bold text-gray-900 text-lg flex items-center gap-2"><AlertTriangle size={18} className="text-amber-600" /> Overtime &amp; fatigue audit</h3>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className={`card p-4 border-l-4 ${s.otRatio > limits.otRatio ? 'border-l-red-500' : 'border-l-emerald-500'}`}>
            <p className="text-xs text-gray-500">Company overtime ratio</p>
            <p className="text-2xl font-bold">{pct(s.otRatio)}</p>
            <p className="text-[11px] text-gray-500">{n1(s.overtime)} OT h of {n1(s.worked)} h worked · limit {pct(limits.otRatio)} {s.otRatio > limits.otRatio ? <b className="text-red-600">— over the limit</b> : <b className="text-emerald-700">— within the limit</b>}</p>
          </div>
          <div className="card p-4 border-l-4 border-l-red-500">
            <p className="text-xs text-gray-500">Red: {limits.workedRedHours}+ hours worked</p>
            <p className="text-2xl font-bold text-red-600">{s.red}</p>
            <p className="text-[11px] text-gray-500">employee{s.red === 1 ? '' : 's'} at risk of fatigue</p>
          </div>
          <div className="card p-4 border-l-4 border-l-amber-400">
            <p className="text-xs text-gray-500">Amber: {limits.otAmberHours}+ overtime hours</p>
            <p className="text-2xl font-bold text-amber-700">{s.amber}</p>
            <p className="text-[11px] text-gray-500">employee{s.amber === 1 ? '' : 's'} with excessive overtime</p>
          </div>
        </div>

        {detail.departments.length > 0 && (
          <div className="card overflow-x-auto">
            <div className="px-4 py-2.5 bg-gray-50 border-b border-gray-100 text-sm font-semibold text-gray-700">Overtime by department <span className="font-normal text-gray-500">(limit {pct(limits.otRatio)})</span></div>
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-gray-500"><th className="px-4 py-2">Department</th><th className="px-4 py-2 text-right">People</th><th className="px-4 py-2 text-right">Regular</th><th className="px-4 py-2 text-right">Overtime</th><th className="px-4 py-2 text-right">Worked</th><th className="px-4 py-2 text-right">OT %</th></tr></thead>
              <tbody className="divide-y divide-gray-50">
                {detail.departments.map(d => (
                  <tr key={d.department} className={d.overLimit ? 'bg-red-50/50' : ''}>
                    <td className="px-4 py-2 font-medium">{d.department}</td><td className="px-4 py-2 text-right">{d.headcount}</td><td className="px-4 py-2 text-right">{n2(d.regular)}</td>
                    <td className="px-4 py-2 text-right">{n2(d.overtime)}</td><td className="px-4 py-2 text-right">{n2(d.worked)}</td>
                    <td className={`px-4 py-2 text-right font-semibold ${d.overLimit ? 'text-red-600' : 'text-emerald-700'}`}>{pct(d.otRatio)}{d.overLimit ? ' ⚠' : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {detail.employees.length > 0 && (
          <div className="card overflow-x-auto">
            <div className="px-4 py-2.5 bg-gray-50 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold text-gray-700">{showAll ? `All employees (${detail.employees.length})` : `Employees at risk (${flagged.length})`}</span>
              <button className="text-xs text-brand-700 hover:underline" onClick={() => setShowAll(v => !v)}>{showAll ? 'Show only employees at risk' : 'Show all employees'}</button>
            </div>
            {shown.length === 0 ? <p className="px-4 py-6 text-sm text-center text-emerald-700 flex items-center justify-center gap-2"><CheckCircle2 size={16} /> No employee reached {limits.otAmberHours} overtime hours or {limits.workedRedHours} hours worked this week.</p> : (
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-gray-500"><th className="px-4 py-2">Risk</th><th className="px-4 py-2">Employee</th><th className="px-4 py-2">Department</th><th className="px-4 py-2 text-right">Regular</th><th className="px-4 py-2 text-right">Overtime</th><th className="px-4 py-2 text-right">Worked</th><th className="px-4 py-2">Notes</th></tr></thead>
                <tbody className="divide-y divide-gray-50">
                  {shown.map(x => (
                    <tr key={x.code} className="align-top">
                      <td className="px-4 py-2"><LevelBadge level={x.level} /></td>
                      <td className="px-4 py-2"><p className="font-medium text-gray-900">{x.name || '—'}</p><p className="text-[11px] text-gray-400">#{x.code}</p></td>
                      <td className="px-4 py-2 text-gray-600">{x.department}</td>
                      <td className="px-4 py-2 text-right">{n2(x.regular)}</td>
                      <td className={`px-4 py-2 text-right ${x.overtime >= limits.otAmberHours ? 'font-bold text-amber-700' : ''}`}>{n2(x.overtime)}</td>
                      <td className={`px-4 py-2 text-right ${x.worked >= limits.workedRedHours ? 'font-bold text-red-600' : ''}`}>{n2(x.worked)}</td>
                      <td className="px-4 py-2 min-w-[14rem]">
                        {notesBy(x.code).map(nt => (
                          <p key={nt.id} className="text-xs text-gray-700 flex items-start gap-1 group"><StickyNote size={11} className="shrink-0 mt-0.5 text-gray-400" />
                            <span>{nt.note} <span className="text-gray-400">— {nt.createdBy}</span></span>
                            {canEdit && <button className="opacity-0 group-hover:opacity-100 text-gray-400 hover:text-red-600" title="Delete note" onClick={async () => { if (confirm('Delete this note?')) { await labourApi.deleteNote(nt.id).catch(() => {}); onChanged(); } }}><X size={11} /></button>}
                          </p>
                        ))}
                        {canEdit && (noteFor === x.code ? (
                          <div className="flex gap-1 mt-1">
                            <input autoFocus className="form-input !py-1 text-xs" placeholder="e.g. Shift rebalanced" value={noteText} onChange={ev => setNoteText(ev.target.value)} onKeyDown={ev => { if (ev.key === 'Enter') addNote(x.code); if (ev.key === 'Escape') setNoteFor(null); }} />
                            <button className="btn-primary !py-1 !px-2 text-xs" onClick={() => addNote(x.code)}>Save</button>
                          </div>
                        ) : <button className="text-xs text-brand-700 hover:underline" onClick={() => { setNoteFor(x.code); setNoteText(''); }}>+ Add note</button>)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>

      {detail.contractors.length > 0 && (
        <div className="card overflow-x-auto">
          <div className="px-4 py-2.5 bg-gray-50 border-b border-gray-100 text-sm font-semibold text-gray-700 flex items-center gap-2"><Users size={15} /> Contractors this week</div>
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-gray-500"><th className="px-4 py-2">Agency</th><th className="px-4 py-2">Department</th><th className="px-4 py-2 text-right">Days</th><th className="px-4 py-2 text-right">Most workers in a day</th><th className="px-4 py-2 text-right">Hours</th></tr></thead>
            <tbody className="divide-y divide-gray-50">{detail.contractors.map(c => <tr key={c.agency + c.department}><td className="px-4 py-2 font-medium">{c.agency}</td><td className="px-4 py-2">{c.department}</td><td className="px-4 py-2 text-right">{c.days}</td><td className="px-4 py-2 text-right">{n0(c.maxWorkers)}</td><td className="px-4 py-2 text-right">{n2(c.hours)}</td></tr>)}</tbody>
          </table>
        </div>
      )}

      {canEdit && <div className="text-right"><button className="text-xs text-gray-400 hover:text-red-600 inline-flex items-center gap-1" onClick={removeWeek}><Trash2 size={12} /> Remove this week&apos;s data</button></div>}
    </div>
  );
}

// ── Page ───────────────────────────────────────────────────────────────────

export default function LabourPage() {
  const { can } = useAuth();
  const canEdit = can('labour', 'edit');
  const [weeks, setWeeks] = useState<LabourWeek[]>([]);
  const [limits, setLimits] = useState<LabourLimits>({ otRatio: 0.05, otAmberHours: 8, workedRedHours: 60 });
  const [sel, setSel] = useState<string>('');
  const [detail, setDetail] = useState<LabourWeekDetail | null>(null);
  // Bumped after every reload of the weeks, so the open week is fetched again (an upload can change it).
  const [version, setVersion] = useState(0);
  const [view, setView] = useState<'weekly' | 'report' | 'forecast' | 'roster' | 'switches'>('weekly');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [uploadOpen, setUploadOpen] = useState(false);
  const [includeDumped, setIncludeDumped] = useState(() => localStorage.getItem(DUMPED_KEY) !== 'false');
  useEffect(() => { localStorage.setItem(DUMPED_KEY, String(includeDumped)); }, [includeDumped]);

  const loadWeeks = useCallback(async (focus?: { year: number; week: number }) => {
    setLoading(true); setError('');
    try {
      const r = await labourApi.weeks();
      setWeeks(r.weeks); setLimits(r.limits); setVersion(v => v + 1);
      setSel(cur => focus ? `${focus.year}-${focus.week}` : cur && r.weeks.some(w => `${w.year}-${w.week}` === cur) ? cur : r.weeks[0] ? `${r.weeks[0].year}-${r.weeks[0].week}` : '');
      if (!r.weeks.length) setUploadOpen(true);
    } catch (e) { setError(errMsg(e, 'Could not load the labour data')); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { loadWeeks(); }, [loadWeeks]);

  const loadDetail = useCallback(() => {
    if (!sel) { setDetail(null); return; }
    const [y, w] = sel.split('-').map(Number);
    labourApi.week(y, w).then(setDetail).catch(e => setError(errMsg(e, 'Could not load the week')));
  }, [sel, version]);
  useEffect(() => { loadDetail(); }, [loadDetail]);

  return (
    <div className="p-4 md:p-8 max-w-6xl mx-auto space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl md:text-4xl font-bold text-gray-900 flex items-center gap-2"><Clock size={26} /> Labour Efficiency</h1>
          <p className="text-gray-500 text-sm mt-1">Stems per labour hour, and employees at risk of excessive overtime or fatigue, week by week.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="btn-secondary" onClick={() => loadWeeks()}><RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh</button>
          {canEdit && <button className={uploadOpen ? 'btn-secondary' : 'btn-primary'} onClick={() => setUploadOpen(o => !o)}><Upload size={15} /> {uploadOpen ? 'Close upload' : 'Upload weekly data'}</button>}
        </div>
      </div>

      {uploadOpen && canEdit && <UploadPanel weeks={weeks} onSaved={f => loadWeeks(f)} />}
      {error && <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm">{error}</div>}

      <div className="flex flex-wrap rounded-xl overflow-hidden border border-gray-200 w-fit text-sm font-semibold print:hidden">
        <button className={`px-4 py-2 ${view === 'weekly' ? 'bg-brand-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`} onClick={() => setView('weekly')}>Weekly audit</button>
        <button className={`px-4 py-2 ${view === 'report' ? 'bg-brand-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`} onClick={() => setView('report')}>Year-over-year report</button>
        <button className={`px-4 py-2 ${view === 'forecast' ? 'bg-brand-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`} onClick={() => setView('forecast')}>Manpower forecast</button>
        <button className={`px-4 py-2 ${view === 'roster' ? 'bg-brand-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`} onClick={() => setView('roster')}>Roster check</button>
        <button className={`px-4 py-2 ${view === 'switches' ? 'bg-brand-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`} onClick={() => setView('switches')}>Dept switches &amp; QR</button>
      </div>

      {view === 'switches' ? (
        <LabourDeptSwitches canEdit={canEdit} />
      ) : !loading && weeks.length === 0 ? (
        <div className="card p-10 text-center text-sm text-gray-500">No weeks uploaded yet. {canEdit ? 'Upload the TA 100 hours, the contractor hours and the stems above to get started.' : 'An administrator with Labour access can upload the weekly data.'}</div>
      ) : (
        <>
          {view === 'roster' ? <LabourRosterCheck weeks={weeks} canEdit={canEdit} onChanged={() => loadWeeks()} /> : <>
          <div className="card p-3 md:p-4 flex flex-wrap items-center gap-3 print:hidden">
            {view === 'weekly' && <>
              <label className="text-sm font-semibold text-gray-700">Week</label>
              <select className="form-select !w-auto max-w-full" value={sel} onChange={e => setSel(e.target.value)}>
                {weeks.map(w => <option key={`${w.year}-${w.week}`} value={`${w.year}-${w.week}`}>{weekLabel(w)}{w.red || w.amber ? ` — ${w.red} red, ${w.amber} amber` : ''}</option>)}
              </select>
            </>}
            <div className="ml-auto flex items-center gap-2 text-sm">
              <span className="text-gray-600">Dumped stems:</span>
              <div className="flex rounded-lg overflow-hidden border border-gray-200">
                <button className={`px-3 py-1.5 ${includeDumped ? 'bg-brand-600 text-white' : 'bg-white text-gray-600'}`} onClick={() => setIncludeDumped(true)} title="Stems per hour uses the total stems, which include the dumped stems">Included</button>
                <button className={`px-3 py-1.5 ${!includeDumped ? 'bg-brand-600 text-white' : 'bg-white text-gray-600'}`} onClick={() => setIncludeDumped(false)} title="Stems per hour uses the total stems minus the dumped stems">Excluded</button>
              </div>
            </div>
          </div>

          {view === 'report' ? <LabourReport weeks={weeks} includeDumped={includeDumped} /> : view === 'forecast' ? <LabourForecast weeks={weeks} limits={limits} includeDumped={includeDumped} canEdit={canEdit} /> : <>
          {detail?.summary && <WeekView key={sel} detail={detail} limits={limits} includeDumped={includeDumped} canEdit={canEdit} onChanged={loadDetail} onDeleted={() => loadWeeks()} />}

          <WeeklyTable weeks={weeks} limits={limits} includeDumped={includeDumped} selected={sel} onPick={k => { setSel(k); window.scrollTo({ top: 0, behavior: 'smooth' }); }} />
          <p className="text-[11px] text-gray-400">Hours worked = regular + overtime hours (unpaid hours are not counted). Total stems include the dumped stems; with "Excluded" selected, the uploaded dumped stems are taken off the total. Stems per labour hour (with contractors) adds the contractor hours. Red: {limits.workedRedHours} or more hours worked in the week. Amber: {limits.otAmberHours} or more overtime hours. Departments are flagged above {pct(limits.otRatio)} overtime. Names and departments come from the Employee Roster.</p>
          </>}
          </>}
        </>
      )}
    </div>
  );
}

function WeeklyTable({ weeks, limits, includeDumped, selected, onPick }: { weeks: LabourWeek[]; limits: LabourLimits; includeDumped: boolean; selected: string; onPick: (k: string) => void }) {
  const [open, setOpen] = useState(true);
  return (
    <div className="card overflow-hidden">
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} className="w-full px-4 py-3 flex items-center gap-2 text-left bg-gray-50 border-b border-gray-100">
        <ChevronDown size={15} className={`text-gray-500 transition-transform ${open ? '' : '-rotate-90'}`} />
        <span className="font-semibold text-gray-800">Week by week</span><span className="text-xs text-gray-500">({weeks.length} weeks · click a week to open it)</span>
      </button>
      {open && <div className="overflow-x-auto max-h-[28rem] overflow-y-auto">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-white shadow-sm"><tr className="text-left text-xs text-gray-500">
            <th className="px-3 py-2">Week</th><th className="px-3 py-2 text-right">People</th><th className="px-3 py-2 text-right">Hours worked</th><th className="px-3 py-2 text-right">Contractor h</th>
            <th className="px-3 py-2 text-right">{includeDumped ? 'Total stems' : 'Stems (total − dumped)'}</th><th className="px-3 py-2 text-right">Dumped</th><th className="px-3 py-2 text-right">Stems/h</th><th className="px-3 py-2 text-right">Stems/h incl. contr.</th>
            <th className="px-3 py-2 text-right">OT %</th><th className="px-3 py-2 text-right">Red</th><th className="px-3 py-2 text-right">Amber</th>
          </tr></thead>
          <tbody className="divide-y divide-gray-50">
            {weeks.map(w => {
              const k = `${w.year}-${w.week}`, e = efficiency(w, includeDumped);
              return (
                <tr key={k} onClick={() => onPick(k)} className={`cursor-pointer hover:bg-brand-50/40 ${selected === k ? 'bg-brand-50' : ''}`}>
                  <td className="px-3 py-1.5 font-medium whitespace-nowrap">{w.year} · Wk {w.week}</td>
                  <td className="px-3 py-1.5 text-right">{w.hasHours ? w.headcount : '–'}</td>
                  <td className="px-3 py-1.5 text-right">{w.hasHours ? n1(w.worked) : '–'}</td>
                  <td className="px-3 py-1.5 text-right">{w.hasContractors ? n1(w.contractorHours) : '–'}</td>
                  <td className="px-3 py-1.5 text-right">{e.stems == null ? '–' : n0(e.stems)}</td>
                  <td className="px-3 py-1.5 text-right text-gray-500">{w.dumped == null ? '–' : n0(w.dumped)}</td>
                  <td className="px-3 py-1.5 text-right font-semibold">{e.emp == null ? '–' : n1(e.emp)}</td>
                  <td className="px-3 py-1.5 text-right">{e.blended == null ? '–' : n1(e.blended)}</td>
                  <td className={`px-3 py-1.5 text-right ${w.hasHours && w.otRatio > limits.otRatio ? 'text-red-600 font-semibold' : ''}`}>{w.hasHours ? pct(w.otRatio) : '–'}</td>
                  <td className="px-3 py-1.5 text-right">{w.red ? <span className="font-bold text-red-600">{w.red}</span> : '–'}</td>
                  <td className="px-3 py-1.5 text-right">{w.amber ? <span className="font-bold text-amber-700">{w.amber}</span> : '–'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>}
    </div>
  );
}
