import React, { useEffect, useMemo, useState } from 'react';
import { Clock, Search, Flower2, Zap, Building2, Users, Printer, AlertTriangle } from 'lucide-react';
import { labourApi } from '../api/labour';
import type { LabourWeek, LabourWeekDetail } from '../api/labour';

/**
 * Year-over-year Labour Efficiency report: the weekly labour and stems table (with or without contractors),
 * stems and hours charts, the efficiency trajectory and the department staffing for a chosen week.
 */

const n0 = (n: number) => n.toLocaleString('en-CA', { maximumFractionDigits: 0 });
const n1 = (n: number) => n.toLocaleString('en-CA', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const n2 = (n: number) => n.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const yoy = (cur: number | null, prev: number | null) => (cur == null || prev == null || prev === 0 ? null : (cur - prev) / prev);

function YoY({ v, invert = false }: { v: number | null; invert?: boolean }) {
  if (v == null) return <span className="text-gray-300">–</span>;
  const good = invert ? v <= 0 : v >= 0;
  return <span className={`inline-block px-1.5 py-0.5 rounded border text-[11px] font-semibold ${good ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-red-50 text-red-600 border-red-200'}`}>{v >= 0 ? '+' : ''}{(v * 100).toFixed(1)}%</span>;
}

type Mode = 'combined' | 'regular';
interface Row {
  week: number; cur: LabourWeek; prev: LabourWeek | null;
  hrs: number; prevHrs: number | null; contr: number;
  hc: number; prevHc: number | null;
  stems: number | null; prevStems: number | null;
  rate: number | null; prevRate: number | null;
  regRate: number | null; blendedRate: number | null;
}

export default function LabourReport({ weeks, includeDumped }: { weeks: LabourWeek[]; includeDumped: boolean }) {
  const years = useMemo(() => [...new Set(weeks.filter(w => w.hasHours).map(w => w.year))].sort((a, b) => b - a), [weeks]);
  const [year, setYear] = useState<number>(() => years[0] ?? new Date().getFullYear());
  const [mode, setMode] = useState<Mode>('combined');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<number | null>(null);
  useEffect(() => { if (years.length && !years.includes(year)) setYear(years[0]); }, [years]); // eslint-disable-line react-hooks/exhaustive-deps

  const stemsOf = (w: LabourWeek | null | undefined) => (!w || w.produced == null ? null : includeDumped ? w.produced : Math.max(0, w.produced - (w.dumped || 0)));
  const hrsOf = (w: LabourWeek, m: Mode) => w.worked + (m === 'combined' ? w.contractorHours : 0);
  const hcOf = (w: LabourWeek, m: Mode) => w.headcount + (m === 'combined' ? (w.contractorWorkers || 0) : 0);
  const rateOf = (w: LabourWeek | null | undefined, m: Mode) => { if (!w || !w.hasHours) return null; const s = stemsOf(w), h = hrsOf(w, m); return s != null && h > 0 ? s / h : null; };

  const allRows: Row[] = useMemo(() => weeks.filter(w => w.year === year && w.hasHours).sort((a, b) => a.week - b.week).map(cur => {
    const prev = weeks.find(w => w.year === year - 1 && w.week === cur.week && w.hasHours) || null;
    return {
      week: cur.week, cur, prev,
      hrs: hrsOf(cur, mode), prevHrs: prev ? hrsOf(prev, mode) : null, contr: cur.contractorHours,
      hc: hcOf(cur, mode), prevHc: prev ? hcOf(prev, mode) : null,
      stems: stemsOf(cur), prevStems: stemsOf(weeks.find(w => w.year === year - 1 && w.week === cur.week)),
      rate: rateOf(cur, mode), prevRate: rateOf(prev, mode),
      regRate: rateOf(cur, 'regular'), blendedRate: rateOf(cur, 'combined'),
    };
  }), [weeks, year, mode, includeDumped]); // eslint-disable-line react-hooks/exhaustive-deps
  // A year-over-year report only compares weeks that have hours in both years (for example, 2026 weeks 1 and 2 have no 2025 hours).
  const [showUnmatched, setShowUnmatched] = useState(false);
  const unmatched = allRows.filter(r => !r.prev).length;
  const rows = showUnmatched ? allRows : allRows.filter(r => r.prev);

  const shown = rows.filter(r => !q.trim() || `week ${r.week}`.includes(q.trim().toLowerCase()) || String(r.week) === q.trim());
  useEffect(() => { if (rows.length && (sel == null || !rows.some(r => r.week === sel))) setSel(rows[rows.length - 1].week); }, [rows]); // eslint-disable-line react-hooks/exhaustive-deps
  const selRow = rows.find(r => r.week === sel) || null;

  const tot = (f: (r: Row) => number | null) => rows.reduce((s, r) => s + (f(r) ?? 0), 0);
  const both = rows.filter(r => r.prev);
  const totRate = (cur: boolean) => {
    const list = cur ? rows : both;
    const s = list.reduce((a, r) => a + ((cur ? r.stems : r.prevStems) ?? 0), 0), h = list.reduce((a, r) => a + ((cur ? r.hrs : r.prevHrs) ?? 0), 0);
    return h > 0 ? s / h : null;
  };
  const label = mode === 'combined' ? 'Combined' : 'Regular';

  if (!years.length) return <div className="card p-10 text-center text-sm text-gray-500">Upload the TA 100 hours to see the report.</div>;

  return (
    <div className="space-y-5 labour-report">
      <div className="flex flex-wrap items-center gap-3 print:hidden">
        <label className="text-sm font-semibold text-gray-700">Year</label>
        <select className="form-select !w-auto" value={year} onChange={e => setYear(+e.target.value)}>{years.map(y => <option key={y} value={y}>{y} vs {y - 1}</option>)}</select>
        {unmatched > 0 && (
          <label className="text-xs text-gray-600 flex items-center gap-1.5">
            <input type="checkbox" checked={showUnmatched} onChange={e => setShowUnmatched(e.target.checked)} />
            Show {unmatched} week{unmatched === 1 ? '' : 's'} with no {year - 1} hours to compare
          </label>
        )}
        <button className="btn-secondary ml-auto" onClick={() => window.print()}><Printer size={14} /> Print report</button>
      </div>

      {/* Weekly Labor & Stems table */}
      <div className="card overflow-hidden">
        <div className="px-4 py-3 flex flex-wrap items-center gap-3 border-b border-gray-100">
          <div className="min-w-0">
            <h3 className="font-bold text-gray-900 text-lg flex items-center gap-2"><Clock size={18} /> Weekly Labour &amp; Stems Table {mode === 'combined' ? '(Contractor Integrated)' : '(Regular Employees Only)'}</h3>
            <p className="text-xs text-gray-500">Regular employees{mode === 'combined' ? ', contractor hours,' : ''} combined labour hours and labour efficiency (stems per labour hour), {year} vs {year - 1}.</p>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2 print:hidden">
            <div className="flex rounded-lg overflow-hidden border border-gray-200 text-xs font-semibold">
              <button className={`px-3 py-1.5 ${mode === 'combined' ? 'bg-[#0f3d2e] text-white' : 'bg-white text-gray-600'}`} onClick={() => setMode('combined')}>Combined (With Contractors)</button>
              <button className={`px-3 py-1.5 ${mode === 'regular' ? 'bg-[#0f3d2e] text-white' : 'bg-white text-gray-600'}`} onClick={() => setMode('regular')}>Regular Employees Only</button>
            </div>
            <div className="relative"><Search size={13} className="absolute left-2.5 top-2.5 text-gray-400" /><input className="form-input !py-1.5 pl-8 w-36 text-xs" placeholder="Filter week…" value={q} onChange={e => setQ(e.target.value)} /></div>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-[#0f3d2e] text-white uppercase text-[10px] tracking-wide">
              <tr>
                <th className="px-3 py-2.5 text-left">Week #</th>
                <th className="px-2 py-2.5">Risk alerts</th>
                <th className="px-2 py-2.5 text-right">{year - 1} {label} hrs</th>
                <th className="px-2 py-2.5 text-right bg-[#14513c]">{year} {label} hrs</th>
                <th className="px-2 py-2.5 text-right bg-[#5c4a1d]">&apos;{String(year).slice(2)} cont. hrs</th>
                <th className="px-2 py-2.5 text-center">Hours YoY %</th>
                <th className="px-2 py-2.5 text-right">{year - 1} {label} HC</th>
                <th className="px-2 py-2.5 text-right bg-[#14513c]">{year} {label} HC</th>
                <th className="px-2 py-2.5 text-right">{year - 1} stems</th>
                <th className="px-2 py-2.5 text-right bg-[#14513c]">{year} stems</th>
                <th className="px-2 py-2.5 text-center">Stems YoY %</th>
                <th className="px-2 py-2.5 text-right">{year - 1} stems/hr</th>
                <th className="px-2 py-2.5 text-right bg-[#14513c]">{year} stems/hr</th>
                <th className="px-2 py-2.5 text-center">Eff YoY %</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {shown.map(r => (
                <tr key={r.week} onClick={() => setSel(r.week)} className={`cursor-pointer hover:bg-emerald-50/40 ${sel === r.week ? 'bg-emerald-50' : ''}`}>
                  <td className="px-3 py-2 font-semibold text-gray-900 whitespace-nowrap"><span className={`inline-block w-1.5 h-1.5 rounded-full mr-2 ${sel === r.week ? 'bg-emerald-600' : 'bg-gray-300'}`} />Week {r.week}</td>
                  <td className="px-2 py-2 text-center whitespace-nowrap">
                    {r.cur.red > 0 && <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-red-200 bg-red-50 text-red-600 font-semibold mr-1" title={`${r.cur.red} employee(s) with 60+ hours worked`}><AlertTriangle size={10} />{r.cur.red}</span>}
                    {r.cur.amber > 0 && <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-amber-200 bg-amber-50 text-amber-700 font-semibold" title={`${r.cur.amber} employee(s) with 8+ overtime hours`}><AlertTriangle size={10} />{r.cur.amber}</span>}
                    {!r.cur.red && !r.cur.amber && <span className="text-gray-300">–</span>}
                  </td>
                  <td className="px-2 py-2 text-right text-gray-500">{r.prevHrs == null ? '–' : n2(r.prevHrs)}</td>
                  <td className="px-2 py-2 text-right font-semibold bg-emerald-50/40">{n2(r.hrs)}</td>
                  <td className="px-2 py-2 text-right text-amber-800 bg-amber-50/50">{r.contr ? `+${n1(r.contr)}` : '–'}</td>
                  <td className="px-2 py-2 text-center"><YoY v={yoy(r.hrs, r.prevHrs)} invert /></td>
                  <td className="px-2 py-2 text-right text-gray-500">{r.prevHc == null ? '–' : n1(r.prevHc)}</td>
                  <td className="px-2 py-2 text-right font-semibold bg-emerald-50/40">{n1(r.hc)}</td>
                  <td className="px-2 py-2 text-right text-gray-500">{r.prevStems == null ? '–' : n0(r.prevStems)}</td>
                  <td className="px-2 py-2 text-right font-semibold text-emerald-800 bg-emerald-50/40">{r.stems == null ? '–' : n0(r.stems)}</td>
                  <td className="px-2 py-2 text-center"><YoY v={yoy(r.stems, r.prevStems)} /></td>
                  <td className="px-2 py-2 text-right text-gray-500">{r.prevRate == null ? '–' : n1(r.prevRate)}</td>
                  <td className="px-2 py-2 text-right font-bold bg-emerald-50/40">{r.rate == null ? '–' : n1(r.rate)}</td>
                  <td className="px-2 py-2 text-center"><YoY v={yoy(r.rate, r.prevRate)} /></td>
                </tr>
              ))}
              {shown.length === 0 && <tr><td colSpan={14} className="px-3 py-6 text-center text-gray-400">No week matches.</td></tr>}
            </tbody>
            {rows.length > 1 && !q && (
              <tfoot className="bg-gray-50 font-semibold text-gray-800 border-t-2 border-gray-200">
                <tr>
                  <td className="px-3 py-2">Total ({rows.length} wks)</td>
                  <td className="px-2 py-2 text-center text-[11px] text-gray-500">{tot(r => r.cur.red)} red · {tot(r => r.cur.amber)} amber</td>
                  <td className="px-2 py-2 text-right">{both.length ? n2(tot(r => r.prevHrs)) : '–'}</td>
                  <td className="px-2 py-2 text-right">{n2(tot(r => r.hrs))}</td>
                  <td className="px-2 py-2 text-right">+{n1(tot(r => r.contr))}</td>
                  <td className="px-2 py-2 text-center"><YoY v={yoy(both.reduce((s, r) => s + r.hrs, 0), both.reduce((s, r) => s + (r.prevHrs ?? 0), 0))} invert /></td>
                  <td className="px-2 py-2 text-right">{both.length ? n1(tot(r => r.prevHc) / both.length) : '–'}</td>
                  <td className="px-2 py-2 text-right">{n1(tot(r => r.hc) / rows.length)}</td>
                  <td className="px-2 py-2 text-right">{n0(tot(r => r.prevStems))}</td>
                  <td className="px-2 py-2 text-right">{n0(tot(r => r.stems))}</td>
                  <td className="px-2 py-2 text-center"><YoY v={yoy(tot(r => r.stems), tot(r => r.prevStems))} /></td>
                  <td className="px-2 py-2 text-right">{totRate(false) == null ? '–' : n1(totRate(false)!)}</td>
                  <td className="px-2 py-2 text-right">{totRate(true) == null ? '–' : n1(totRate(true)!)}</td>
                  <td className="px-2 py-2 text-center"><YoY v={yoy(totRate(true), totRate(false))} /></td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
        <p className="px-4 py-2 text-[10px] text-gray-400 border-t border-gray-100">HC = headcount (employees who worked{mode === 'combined' ? ', plus the average number of contract workers per day' : ''}). Hours = regular + overtime{mode === 'combined' ? ' + contractor hours' : ''}. Stems {includeDumped ? 'include' : 'exclude'} the dumped stems. Average HC in the total row. Click a week to see its departments below.</p>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        <BarCard title={`Weekly Stems Produced (${year - 1} vs. ${year})`} icon={<Flower2 size={16} className="text-emerald-600" />} sub="Stems per week, same week last year beside it"
          legend={[['bg-gray-300', String(year - 1)], ['bg-emerald-600', String(year)]]} rows={rows} sel={sel} onSel={setSel}
          bars={r => [[{ v: r.prevStems ?? 0, c: 'bg-gray-300' }], [{ v: r.stems ?? 0, c: 'bg-emerald-600' }]]}
          footer={selRow && <>Selected week output: <b>Week {selRow.week}</b><span className="ml-auto font-semibold text-emerald-700">{selRow.stems == null ? '–' : `${n0(selRow.stems)} stems`}{yoy(selRow.stems, selRow.prevStems) != null && ` (${(yoy(selRow.stems, selRow.prevStems)! * 100).toFixed(1)}% YoY)`}</span></>} fmt={n0} />
        <BarCard title={`Weekly Labour Hours (${year - 1} vs. ${year})`} icon={<Clock size={16} className="text-blue-600" />} sub="Employee hours worked plus contractor hours"
          legend={[['bg-gray-300', `'${String(year - 1).slice(2)} Regular`], ['bg-gray-500', `'${String(year - 1).slice(2)} Contractor`], ['bg-blue-600', `'${String(year).slice(2)} Regular`], ['bg-amber-500', `'${String(year).slice(2)} Contractor`]]}
          rows={rows} sel={sel} onSel={setSel}
          bars={r => [[{ v: r.prev?.worked ?? 0, c: 'bg-gray-300' }, { v: r.prev?.contractorHours ?? 0, c: 'bg-gray-500' }], [{ v: r.cur.worked, c: 'bg-blue-600' }, { v: r.cur.contractorHours, c: 'bg-amber-500' }]]}
          footer={selRow && <>Selected week combined hours: <b>Week {selRow.week}</b><span className="ml-auto font-semibold text-blue-700">{n1(selRow.cur.worked + selRow.cur.contractorHours)} total hrs</span><span className="px-2 py-0.5 rounded border border-amber-200 bg-amber-50 text-amber-800 text-[11px]">+{n1(selRow.cur.contractorHours)} contractor hrs</span></>} fmt={n0} />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[2fr_1fr] gap-5 items-start">
        <Trajectory rows={rows} year={year} mode={mode} setMode={setMode} sel={sel} onSel={setSel} />
        {selRow && <DepartmentRoster year={year} week={selRow.week} />}
      </div>

      {selRow && <DepartmentStaffing year={year} week={selRow.week} />}
    </div>
  );
}

// ── Bar chart (one pair of bars per week, each bar can be stacked) ─────────

function BarCard({ title, icon, sub, legend, rows, sel, onSel, bars, footer, fmt }: {
  title: string; icon: React.ReactNode; sub: string; legend: [string, string][]; rows: Row[]; sel: number | null; onSel: (w: number) => void;
  bars: (r: Row) => { v: number; c: string }[][]; footer: React.ReactNode; fmt: (n: number) => string;
}) {
  const max = Math.max(1, ...rows.flatMap(r => bars(r).map(st => st.reduce((s, x) => s + x.v, 0))));
  return (
    <div className="card p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div><h3 className="font-bold text-gray-900 flex items-center gap-2">{icon} {title}</h3><p className="text-[11px] text-gray-500">{sub}</p></div>
        <div className="flex flex-wrap gap-3 text-[11px] text-gray-600">{legend.map(([c, l]) => <span key={l} className="flex items-center gap-1"><span className={`w-2.5 h-2.5 rounded-sm ${c}`} />{l}</span>)}</div>
      </div>
      <div className="flex items-end gap-1.5 h-48 border-b border-gray-200 pt-2">
        {rows.map(r => (
          <button key={r.week} type="button" onClick={() => onSel(r.week)} title={`Week ${r.week}`}
            className={`flex-1 min-w-0 h-full flex flex-col justify-end items-center rounded-md px-0.5 ${sel === r.week ? 'ring-2 ring-emerald-500 bg-emerald-50/50' : 'hover:bg-gray-50'}`}>
            <div className="w-full flex items-end justify-center gap-0.5 h-full">
              {bars(r).map((stack, i) => {
                const total = stack.reduce((s, x) => s + x.v, 0);
                return (
                  <div key={i} className="flex-1 max-w-[18px] flex flex-col-reverse" style={{ height: `${(total / max) * 100}%` }} title={fmt(total)}>
                    {stack.map((x, j) => <div key={j} className={`${x.c} ${j === stack.length - 1 ? 'rounded-t-sm' : ''}`} style={{ height: total ? `${(x.v / total) * 100}%` : 0 }} />)}
                  </div>
                );
              })}
            </div>
          </button>
        ))}
      </div>
      <div className="flex gap-1.5">{rows.map(r => <span key={r.week} className="flex-1 text-center text-[10px] text-gray-500">W{r.week}</span>)}</div>
      {footer && <div className="rounded-lg bg-gray-50 border border-gray-100 px-3 py-2 text-xs text-gray-700 flex flex-wrap items-center gap-2">{footer}</div>}
    </div>
  );
}

// ── Efficiency trajectory ──────────────────────────────────────────────────

function Trajectory({ rows, year, mode, setMode, sel, onSel }: { rows: Row[]; year: number; mode: Mode; setMode: (m: Mode) => void; sel: number | null; onSel: (w: number) => void }) {
  const max = Math.max(1, ...rows.map(r => Math.max(r.rate ?? 0, r.prevRate ?? 0)));
  return (
    <div className="card p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-bold text-gray-900 flex items-center gap-2"><Zap size={16} className="text-amber-500" /> Labour Efficiency Trajectory (Stems per Labour Hour)
            {mode === 'combined' && <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200">Contractors included</span>}</h3>
          <p className="text-[11px] text-gray-500">{mode === 'combined' ? 'Efficiency counting employee hours plus contractor hours.' : 'Efficiency counting employee hours only.'}</p>
        </div>
        <div className="flex rounded-lg overflow-hidden border border-gray-200 text-xs font-semibold print:hidden">
          <button className={`px-3 py-1 ${mode === 'combined' ? 'bg-amber-600 text-white' : 'bg-white text-gray-600'}`} onClick={() => setMode('combined')}>With Contractors</button>
          <button className={`px-3 py-1 ${mode === 'regular' ? 'bg-amber-600 text-white' : 'bg-white text-gray-600'}`} onClick={() => setMode('regular')}>Regular Only</button>
        </div>
      </div>
      <div className="space-y-2">
        {rows.map(r => {
          const v = yoy(r.rate, r.prevRate);
          const impact = r.regRate != null && r.blendedRate != null ? r.blendedRate - r.regRate : null;
          return (
            <button key={r.week} type="button" onClick={() => onSel(r.week)} className={`w-full text-left rounded-lg border p-3 space-y-1.5 ${sel === r.week ? 'border-amber-400 bg-amber-50/40 ring-1 ring-amber-300' : 'border-gray-200 hover:bg-gray-50'}`}>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold text-gray-900">Week {r.week}</span>
                {r.contr > 0 && <span className="text-[10px] px-1.5 py-0.5 rounded border border-amber-200 bg-amber-50 text-amber-800">+{n1(r.contr)} contractor hrs</span>}
                <span className="ml-auto text-gray-600">{year - 1}: {r.prevRate == null ? '–' : n1(r.prevRate)}/hr</span>
                <span className="font-semibold text-gray-900">{year}: {r.rate == null ? '–' : n1(r.rate)}/hr</span>
                <YoY v={v} />
              </div>
              <div className="h-2.5 rounded-full bg-gray-100 overflow-hidden relative">
                <div className={`h-full rounded-full ${v != null && v < 0 ? 'bg-amber-500' : 'bg-blue-600'}`} style={{ width: `${((r.rate ?? 0) / max) * 100}%` }} />
                {r.prevRate != null && <div className="absolute top-0 h-full w-0.5 bg-gray-500" style={{ left: `${(r.prevRate / max) * 100}%` }} title={`${year - 1}: ${n1(r.prevRate)}/hr`} />}
              </div>
              <div className="flex flex-wrap justify-between text-[11px]">
                <span className="text-gray-500">Regular employees only: <b className="text-gray-700">{r.regRate == null ? '–' : `${n1(r.regRate)}/hr`}</b></span>
                {impact != null && impact !== 0 && <span className="text-amber-800">Contractor impact: {n1(impact)}/hr</span>}
              </div>
            </button>
          );
        })}
      </div>
      <p className="text-[10px] text-gray-400">The grey line on each bar marks the same week last year. Contractor impact = efficiency with contractor hours minus efficiency with employee hours only.</p>
    </div>
  );
}

// ── Department roster and staffing for the selected week ───────────────────

const DEPT_DOT = ['bg-emerald-500', 'bg-rose-500', 'bg-orange-500', 'bg-blue-600', 'bg-cyan-600', 'bg-violet-600', 'bg-teal-600', 'bg-lime-600', 'bg-pink-500'];
interface DeptCmp { department: string; cur: number; prev: number; curHrs: number; prevHrs: number; names: string[] }

function useDeptCompare(year: number, week: number) {
  const [data, setData] = useState<{ cur: LabourWeekDetail | null; prev: LabourWeekDetail | null } | null>(null);
  useEffect(() => {
    let stop = false; setData(null);
    Promise.all([labourApi.week(year, week).catch(() => null), labourApi.week(year - 1, week).catch(() => null)])
      .then(([cur, prev]) => { if (!stop) setData({ cur, prev }); });
    return () => { stop = true; };
  }, [year, week]);
  const depts: DeptCmp[] = useMemo(() => {
    if (!data) return [];
    const m = new Map<string, DeptCmp>();
    const get = (d: string) => { let x = m.get(d); if (!x) { x = { department: d, cur: 0, prev: 0, curHrs: 0, prevHrs: 0, names: [] }; m.set(d, x); } return x; };
    for (const d of data.cur?.departments || []) { const x = get(d.department); x.cur = d.headcount; x.curHrs = d.worked; }
    for (const d of data.prev?.departments || []) { const x = get(d.department); x.prev = d.headcount; x.prevHrs = d.worked; }
    for (const e of data.cur?.employees || []) if (e.worked > 0) get(e.department || 'Unassigned').names.push(e.name);
    return [...m.values()].sort((a, b) => a.department.localeCompare(b.department));
  }, [data]);
  return { loading: !data, depts };
}

function DepartmentRoster({ year, week }: { year: number; week: number }) {
  const { loading, depts } = useDeptCompare(year, week);
  const total = depts.reduce((s, d) => s + d.cur, 0);
  return (
    <div className="card p-4 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div><h3 className="font-bold text-gray-900 flex items-center gap-2"><Users size={16} className="text-violet-600" /> Department Roster</h3><p className="text-[11px] text-gray-500">Employees who worked, per department, for <b>Week {week}</b></p></div>
        <span className="text-xs font-semibold px-2 py-1 rounded-lg bg-blue-50 text-blue-700 border border-blue-200">{total} total active</span>
      </div>
      {loading ? <p className="text-sm text-gray-400">Loading…</p> : depts.map((d, i) => {
        const diff = d.cur - d.prev;
        return (
          <div key={d.department} className="rounded-lg border border-gray-200 px-3 py-2 flex items-center gap-3">
            <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${DEPT_DOT[i % DEPT_DOT.length]}`} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-gray-900">{d.department}</p>
              {d.cur > 0 && d.cur <= 3 && <p className="text-[11px] text-rose-700 truncate">{d.names.join(' & ')}</p>}
              <p className="text-[11px] text-gray-500">{year - 1}: {d.prev} worker{d.prev === 1 ? '' : 's'}</p>
            </div>
            <span className="font-bold text-gray-900">{d.cur}</span>
            <span className={`text-[11px] font-semibold px-1.5 py-0.5 rounded-full border ${diff > 0 ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : diff < 0 ? 'bg-red-50 text-red-600 border-red-200' : 'bg-gray-50 text-gray-500 border-gray-200'}`}>{diff > 0 ? '+' : ''}{diff}</span>
          </div>
        );
      })}
    </div>
  );
}

function DepartmentStaffing({ year, week }: { year: number; week: number }) {
  const { loading, depts } = useDeptCompare(year, week);
  return (
    <div className="card p-4 space-y-3">
      <div><h3 className="font-bold text-gray-900 flex items-center gap-2"><Building2 size={16} className="text-blue-700" /> Department Staffing Details for Week {week}</h3>
        <p className="text-[11px] text-gray-500">Side-by-side comparison of employees deployed in each area, {year - 1} vs {year} (hours = regular + overtime).</p></div>
      {loading ? <p className="text-sm text-gray-400">Loading…</p> : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {depts.map((d, i) => {
            const diff = d.cur - d.prev, hv = yoy(d.curHrs, d.prevHrs);
            return (
              <div key={d.department} className="rounded-xl border border-gray-200 p-3 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold text-gray-900 flex items-center gap-2"><span className={`w-2.5 h-2.5 rounded-full ${DEPT_DOT[i % DEPT_DOT.length]}`} />{d.department}</p>
                    {d.cur > 0 && d.cur <= 3 && <p className="text-[11px] text-rose-700 truncate">{d.names.join(' & ')}</p>}
                  </div>
                  <div className="text-right space-y-1 shrink-0">
                    <span className={`block text-[11px] font-semibold px-2 py-0.5 rounded-full border ${diff > 0 ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : diff < 0 ? 'bg-red-50 text-red-600 border-red-200' : 'bg-gray-50 text-gray-500 border-gray-200'}`}>{diff > 0 ? '+' : ''}{diff} worker{Math.abs(diff) === 1 ? '' : 's'}</span>
                    <span className="block text-[11px] px-2 py-0.5 rounded-full border border-amber-200 bg-amber-50 text-amber-800">{d.curHrs - d.prevHrs >= 0 ? '+' : ''}{n1(d.curHrs - d.prevHrs)} hrs{hv != null ? ` (${hv >= 0 ? '+' : ''}${(hv * 100).toFixed(1)}%)` : ''}</span>
                  </div>
                </div>
                <div className="flex items-center justify-between text-xs border-t border-gray-100 pt-2">
                  <div><p className="text-[10px] uppercase text-gray-400 font-semibold">{year - 1} deployed</p><p className="font-semibold text-gray-800">{d.prev} workers</p><p className="text-gray-500">({n1(d.prevHrs)} hrs)</p></div>
                  <span className="text-gray-300">→</span>
                  <div className="text-right"><p className="text-[10px] uppercase text-gray-400 font-semibold">{year} deployed</p><p className="font-semibold text-blue-800">{d.cur} workers</p><p className="text-blue-700">({n1(d.curHrs)} hrs)</p></div>
                </div>
                <div className="flex justify-between text-[11px] text-gray-500 border-t border-gray-100 pt-2">
                  <span>Avg workload:</span><span className="font-semibold text-gray-700">{d.cur ? `${n1(d.curHrs / d.cur)} hrs/wk per worker` : '–'}{d.prev ? ` (was ${n1(d.prevHrs / d.prev)})` : ''}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
