import React, { useEffect, useMemo, useState } from 'react';
import { Gauge, AlertTriangle, Flower2, Clock, HardHat, TrendingUp } from 'lucide-react';
import { labourApi } from '../api/labour';
import type { LabourWeek, LabourLimits } from '../api/labour';

/**
 * Policy Rules › Labour Efficiency: the rules the Labour Efficiency tracker applies, and the stems-per-hour
 * benchmarks worked out from the weeks uploaded so far (so they stay current as weeks are added).
 */

const n1 = (n: number) => n.toLocaleString('en-CA', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const n0 = (n: number) => n.toLocaleString('en-CA', { maximumFractionDigits: 0 });
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;

interface Bench {
  year: number; weeks: number; emp: number | null; empNet: number | null; blended: number | null;
  best: { week: number; rate: number } | null; low: { week: number; rate: number } | null;
  otRatio: number; contractorShare: number; dumpedShare: number | null; avgHeadcount: number; avgStems: number | null;
}

function benchmark(year: number, list: LabourWeek[]): Bench {
  const ws = list.filter(w => w.year === year && w.hasHours);
  const withStems = ws.filter(w => w.produced != null);
  const sum = (f: (w: LabourWeek) => number, l = ws) => l.reduce((s, w) => s + f(w), 0);
  const worked = sum(w => w.worked, withStems), contr = sum(w => w.contractorHours, withStems), stems = sum(w => w.produced || 0, withStems), dumped = sum(w => w.dumped || 0, withStems);
  const rates = withStems.filter(w => w.worked > 0).map(w => ({ week: w.week, rate: (w.produced || 0) / w.worked })).sort((a, b) => b.rate - a.rate);
  return {
    year, weeks: ws.length,
    emp: worked ? stems / worked : null, empNet: worked ? (stems - dumped) / worked : null, blended: worked + contr ? stems / (worked + contr) : null,
    best: rates[0] || null, low: rates[rates.length - 1] || null,
    otRatio: sum(w => w.worked) ? sum(w => w.overtime) / sum(w => w.worked) : 0,
    contractorShare: sum(w => w.worked + w.contractorHours) ? sum(w => w.contractorHours) / sum(w => w.worked + w.contractorHours) : 0,
    dumpedShare: withStems.some(w => w.hasDumped) && stems ? dumped / stems : null,
    avgHeadcount: ws.length ? sum(w => w.headcount) / ws.length : 0,
    avgStems: withStems.length ? stems / withStems.length : null,
  };
}

function Rule({ icon, title, children, tone }: { icon: React.ReactNode; title: string; children: React.ReactNode; tone: string }) {
  return (
    <div className={`rounded-lg border p-3 ${tone}`}>
      <p className="text-sm font-semibold flex items-center gap-1.5 mb-1">{icon}{title}</p>
      <div className="text-xs leading-relaxed">{children}</div>
    </div>
  );
}

export default function LabourBenchmarks() {
  const [weeks, setWeeks] = useState<LabourWeek[] | null>(null);
  const [limits, setLimits] = useState<LabourLimits>({ otRatio: 0.05, otAmberHours: 8, workedRedHours: 60 });
  const [error, setError] = useState('');
  useEffect(() => { labourApi.weeks().then(r => { setWeeks(r.weeks); setLimits(r.limits); }).catch(() => setError('The benchmarks could not be loaded.')); }, []);

  const years = useMemo(() => [...new Set((weeks || []).filter(w => w.hasHours).map(w => w.year))].sort((a, b) => b - a).slice(0, 2), [weeks]);
  const benches = useMemo(() => years.map(y => benchmark(y, weeks || [])), [years, weeks]);
  // Like-for-like: only the weeks that have hours and stems in both years.
  const compare = useMemo(() => {
    if (years.length < 2 || !weeks) return null;
    const [cur, prev] = years;
    const has = (y: number, wk: number) => weeks.find(w => w.year === y && w.week === wk && w.hasHours && w.produced != null);
    const wks = weeks.filter(w => w.year === cur && has(cur, w.week) && has(prev, w.week)).map(w => w.week).sort((a, b) => a - b);
    if (!wks.length) return null;
    const rate = (y: number) => { const l = wks.map(k => has(y, k)!); const h = l.reduce((s, w) => s + w.worked + w.contractorHours, 0); return h ? l.reduce((s, w) => s + (w.produced || 0), 0) / h : 0; };
    const rc = rate(cur), rp = rate(prev);
    return { cur, prev, from: wks[0], to: wks[wks.length - 1], count: wks.length, rc, rp, change: rp ? (rc - rp) / rp : 0 };
  }, [years, weeks]);

  return (
    <div className="space-y-6">
      <div className="card overflow-hidden">
        <div className="px-5 py-4 border-b border-gray-100 flex items-center gap-2"><Gauge size={16} className="text-brand-600" /><h2 className="font-semibold text-gray-800 text-lg">§1 — How Labour Efficiency Is Measured</h2></div>
        <div className="px-5 py-4 grid grid-cols-1 md:grid-cols-2 gap-3">
          <Rule icon={<Flower2 size={14} />} title="Stems per labour hour" tone="bg-emerald-50 border-emerald-200 text-emerald-900">
            Stems produced in the week ÷ labour hours. <b>Total stems include the dumped stems</b>; with &ldquo;Dumped: Excluded&rdquo; the dumped stems are taken off first.
          </Rule>
          <Rule icon={<Clock size={14} />} title="Labour hours" tone="bg-blue-50 border-blue-200 text-blue-900">
            Employee hours worked = <b>regular + overtime</b> from TA 100 (unpaid hours are not counted). &ldquo;With contractors&rdquo; adds the contractor hours (Dhillon, H&amp;M).
          </Rule>
          <Rule icon={<HardHat size={14} />} title="Contractor impact" tone="bg-amber-50 border-amber-200 text-amber-900">
            Efficiency with contractor hours minus efficiency with employee hours only. A larger drop means contractors add hours without adding stems in proportion.
          </Rule>
          <Rule icon={<TrendingUp size={14} />} title="Benchmark for a week" tone="bg-violet-50 border-violet-200 text-violet-900">
            Each week is compared with <b>the same week last year</b> (Eff YoY %). Below last year shows red in the report; the year averages below are the overall benchmark.
          </Rule>
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="px-5 py-4 border-b border-gray-100 flex items-center gap-2"><AlertTriangle size={16} className="text-brand-600" /><h2 className="font-semibold text-gray-800 text-lg">§2 — Overtime &amp; Fatigue Limits</h2></div>
        <div className="px-5 py-4 space-y-2">
          {[
            { label: 'Overtime ratio (company and each department)', value: `Above ${pct(limits.otRatio)} of hours worked`, tone: 'bg-red-100 text-red-800' },
            { label: 'Employee: excessive overtime', value: `${limits.otAmberHours}+ overtime hours in a week = Amber`, tone: 'bg-amber-100 text-amber-800' },
            { label: 'Employee: risk of fatigue', value: `${limits.workedRedHours}+ hours worked in a week = Red`, tone: 'bg-red-100 text-red-800' },
          ].map(r => (
            <div key={r.label} className="flex flex-wrap items-center justify-between gap-2 py-2 border-b border-gray-50 last:border-0">
              <span className="text-sm text-gray-700">{r.label}</span><span className={`text-xs font-semibold px-2.5 py-0.5 rounded-full ${r.tone}`}>{r.value}</span>
            </div>
          ))}
          <p className="text-xs text-gray-500 pt-1">Flagged employees are reviewed by HR and a note is recorded (for example &ldquo;Shift rebalanced&rdquo;). Names and departments come from the Employee Roster.</p>
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="px-5 py-4 border-b border-gray-100 flex items-center gap-2"><TrendingUp size={16} className="text-brand-600" /><h2 className="font-semibold text-gray-800 text-lg">§3 — Efficiency Benchmarks</h2></div>
        <div className="px-5 py-4 space-y-4">
          {error && <p className="text-sm text-red-600">{error}</p>}
          {!weeks && !error && <p className="text-sm text-gray-400">Loading…</p>}
          {weeks && benches.length === 0 && <p className="text-sm text-gray-500">No weeks uploaded yet. The benchmarks appear once TA 100 hours and stems are uploaded in Labour Efficiency.</p>}
          {compare && (
            <div className={`rounded-lg border p-3 text-sm ${compare.change >= 0 ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-amber-50 border-amber-200 text-amber-900'}`}>
              <b>Like-for-like, weeks {compare.from}–{compare.to} ({compare.count} weeks):</b> {compare.cur} {n1(compare.rc)} stems/hr vs {compare.prev} {n1(compare.rp)} stems/hr with contractors (<b>{compare.change >= 0 ? '+' : ''}{(compare.change * 100).toFixed(1)}%</b>).
            </div>
          )}
          {benches.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-gray-500 border-b border-gray-100">
                  <th className="py-2 pr-3">Benchmark</th>{benches.map(b => <th key={b.year} className="py-2 px-3 text-right">{b.year} <span className="font-normal">({b.weeks} wks)</span></th>)}
                </tr></thead>
                <tbody className="divide-y divide-gray-50">
                  {[
                    { k: 'Stems per labour hour — employees', f: (b: Bench) => (b.emp == null ? '–' : n1(b.emp)), bold: true },
                    { k: 'Stems per labour hour — employees, dumped excluded', f: (b: Bench) => (b.empNet == null || b.dumpedShare == null ? '–' : n1(b.empNet)) },
                    { k: 'Stems per labour hour — with contractors', f: (b: Bench) => (b.blended == null ? '–' : n1(b.blended)), bold: true },
                    { k: 'Best week (employees)', f: (b: Bench) => (b.best ? `${n1(b.best.rate)} (wk ${b.best.week})` : '–') },
                    { k: 'Lowest week (employees)', f: (b: Bench) => (b.low ? `${n1(b.low.rate)} (wk ${b.low.week})` : '–') },
                    { k: 'Average stems per week', f: (b: Bench) => (b.avgStems == null ? '–' : n0(b.avgStems)) },
                    { k: 'Average employees working per week', f: (b: Bench) => n1(b.avgHeadcount) },
                    { k: 'Overtime ratio', f: (b: Bench) => pct(b.otRatio), warn: (b: Bench) => b.otRatio > limits.otRatio },
                    { k: 'Contractor share of labour hours', f: (b: Bench) => pct(b.contractorShare) },
                    { k: 'Dumped stems (share of total)', f: (b: Bench) => (b.dumpedShare == null ? '–' : pct(b.dumpedShare)) },
                  ].map(r => (
                    <tr key={r.k}>
                      <td className="py-2 pr-3 text-gray-700">{r.k}</td>
                      {benches.map(b => <td key={b.year} className={`py-2 px-3 text-right ${r.bold ? 'font-bold text-gray-900' : ''} ${r.warn?.(b) ? 'text-red-600 font-semibold' : ''}`}>{r.f(b)}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-xs text-gray-500">Worked out from the weeks uploaded in Labour Efficiency, using total stems (dumped included) unless stated; they update as weeks are added. A year&apos;s figures only count weeks with TA 100 hours.</p>
        </div>
      </div>
    </div>
  );
}
