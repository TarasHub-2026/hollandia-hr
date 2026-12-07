import type { LabourWeek, ForecastSettings } from '../api/labour';

/**
 * 52-week predictive manpower forecast, using a past year (2025 by default) as the model.
 *
 * 1. Labour model from the model year: for every week with hours and stems, total labour hours (employees + contractors)
 *    are fitted against the stems harvested:  hours = fixed crew hours + hours per stem × stems  (least squares).
 *    What volume does not explain but the season does (planting, maintenance, …) is kept as a seasonal adjustment:
 *    the model year's leftover hours around the same week (that week and the two weeks on each side).
 * 2. Most efficient: the "efficient" model takes the hours the best 25% of model-year weeks needed for their volume and
 *    season (the lower quartile of what is still left over), so the plan is what the farm has already shown it can do,
 *    not the average. A week can never be planned more efficient than the best week of the model year.
 * 3. Expected stems: HR's harvest plan for the week, or the model year's stems for the same week × (1 + growth).
 * 4. Manpower: hours needed ÷ hours one person can give in the week (standard hours, plus overtime up to the company
 *    overtime limit if chosen, less the unplanned absence allowance), rounded up. A core crew of employees covers the
 *    base load, less the employees on leave that week as recorded in the app (approved, or approved and pending leave
 *    requests); weeks above the crew that is available need contractors, weeks below it have spare capacity.
 */

export interface ForecastModel {
  kind: 'regression' | 'ratio' | 'none';
  points: number;              // model-year weeks with hours and stems
  fixedHours: number;          // hours needed whatever the volume (regression intercept, efficient mode applied)
  hoursPer1000: number;        // extra labour hours per 1,000 stems
  fit: number | null;          // R² of the volume fit (0–1)
  efficientGap: number;        // hours a week taken off the average to reach the best-quartile weeks (efficient mode)
  bestRate: number | null;     // best stems per labour hour of any model-year week (the cap)
  baseRate: number | null;     // model-year stems per labour hour overall
}

export interface ForecastRow {
  week: number; start: Date; end: Date;
  base: LabourWeek | null;
  baseStems: number | null; baseHours: number | null; baseManpower: number | null; baseRate: number | null;
  expectedStems: number | null; planned: boolean;
  hours: number | null; rate: number | null;
  manpowerExact: number | null; manpower: number | null;
  onLeave: number;             // person-weeks of the core crew on leave (recorded in the app)
  available: number;           // core crew less the employees on leave
  employees: number | null; contractors: number | null; spare: number | null;
}

export interface Forecast {
  model: ForecastModel; rows: ForecastRow[]; capacity: number; coreCrew: number;
  totals: {
    stems: number; hours: number; baseHours: number; baseStems: number; rate: number | null; baseRate: number | null;
    avgManpower: number; peak: ForecastRow | null; low: ForecastRow | null;
    contractorWeeks: number; contractorPersonWeeks: number; spareWeeks: number; sparePersonWeeks: number;
    leavePersonWeeks: number; leaveWeeks: number; leaveContractorWeeks: number;
    baseAvgManpower: number | null; comparedWeeks: number; baseComparedHours: number; comparedHours: number;
  };
}

// ── ISO weeks (TA 100 weeks run Monday to Sunday, e.g. week 49 of 2026 = 11/30/2026 – 12/06/2026) ──
export function isoWeekStart(year: number, week: number): Date {
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const monday = new Date(jan4.getTime() - ((jan4.getUTCDay() + 6) % 7) * 86400000);
  return new Date(monday.getTime() + (week - 1) * 7 * 86400000);
}
export const isoWeeksInYear = (year: number) => (isoWeekStart(year + 1, 1).getTime() - isoWeekStart(year, 1).getTime()) / (7 * 86400000);
export function isoWeekOf(d: Date): { year: number; week: number } {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 3 - ((t.getUTCDay() + 6) % 7));
  const year = t.getUTCFullYear();
  return { year, week: Math.floor((t.getTime() - isoWeekStart(year, 1).getTime()) / (7 * 86400000)) + 1 };
}

const quantile = (xs: number[], q: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b), pos = (s.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
};
const weekGap = (a: number, b: number) => { const d = Math.abs(a - b); return Math.min(d, 52 - d); };

export function stemsOf(w: LabourWeek | null | undefined, includeDumped: boolean): number | null {
  if (!w || w.produced == null) return null;
  return includeDumped ? w.produced : Math.max(0, w.produced - (w.dumped || 0));
}
const hoursOf = (w: LabourWeek) => w.worked + w.contractorHours;

export function buildForecast(opts: {
  weeks: LabourWeek[]; year: number; settings: ForecastSettings; plan: Map<number, number>;
  includeDumped: boolean; otLimit: number; defaultCrew: number;
  /** Person-weeks of employees on leave each week (recorded in the app), already filtered by the leave setting. */
  leave?: Map<number, number>;
}): Forecast {
  const { weeks, year, settings, plan, includeDumped, otLimit, defaultCrew, leave } = opts;
  const efficient = settings.model === 'efficient';
  const baseWeeks = weeks.filter(w => w.year === settings.baseYear);
  const baseByWeek = new Map(baseWeeks.map(w => [w.week, w]));
  const pts = baseWeeks
    .filter(w => w.hasHours && stemsOf(w, includeDumped) != null && hoursOf(w) > 0)
    .map(w => ({ week: w.week, x: stemsOf(w, includeDumped)!, y: hoursOf(w) }));

  // ── 1. Fit the labour model ──
  const n = pts.length;
  const mx = n ? pts.reduce((s, p) => s + p.x, 0) / n : 0, my = n ? pts.reduce((s, p) => s + p.y, 0) / n : 0;
  const sxx = pts.reduce((s, p) => s + (p.x - mx) ** 2, 0), sxy = pts.reduce((s, p) => s + (p.x - mx) * (p.y - my), 0);
  const syy = pts.reduce((s, p) => s + (p.y - my) ** 2, 0);
  let b = sxx > 0 ? sxy / sxx : 0;
  let a = my - b * mx;
  const kind: ForecastModel['kind'] = n < 4 ? 'none' : n >= 8 && b > 0 ? 'regression' : 'ratio';
  const rates = pts.filter(p => p.x > 0).map(p => p.x / p.y);
  const bestRate = rates.length ? Math.max(...rates) : null;
  const totalX = pts.reduce((s, p) => s + p.x, 0), totalY = pts.reduce((s, p) => s + p.y, 0);
  const baseRate = totalY > 0 && totalX > 0 ? totalX / totalY : null;
  if (kind === 'ratio') { a = 0; b = baseRate ? 1 / baseRate : 0; }

  // Seasonal adjustment: what volume does not explain, averaged over a 5-week window (the week and two on each side),
  // so a real seasonal pattern is kept but one unusually slow week is not copied into the plan.
  const resid = pts.map(p => ({ week: p.week, e: p.y - (a + b * p.x) }));
  const seasonal = (week: number) => {
    let s = 0, k = 0;
    for (const r of resid) if (weekGap(r.week, week) <= 2) { s += r.e; k++; }
    return k ? s / k : 0;
  };
  const leftover = resid.map(r => r.e - seasonal(r.week));
  const efficientGap = efficient && kind !== 'none' ? Math.min(0, quantile(leftover, 0.25)) : 0;
  const fit = kind === 'regression' && syy > 0 ? Math.max(0, 1 - resid.reduce((s, r) => s + r.e ** 2, 0) / syy) : null;

  const hoursFor = (week: number, stems: number) => {
    let h = a + b * stems + seasonal(week) + efficientGap;
    if (bestRate && stems > 0) h = Math.max(h, stems / bestRate);  // never more efficient than the best model-year week
    h = Math.max(0, h) / (1 + (settings.productivityGain || 0));
    return h;
  };

  // ── 4. Hours one person can give in a week ──
  const capacity = settings.hoursPerWorker * (settings.useOvertime ? 1 / (1 - otLimit) : 1) * (1 - settings.absence);
  const coreCrew = settings.coreCrew ?? defaultCrew;

  // ── 2–4. Week by week ──
  const nWeeks = isoWeeksInYear(year);
  const rows: ForecastRow[] = [];
  for (let week = 1; week <= nWeeks; week++) {
    const start = isoWeekStart(year, week), end = new Date(start.getTime() + 6 * 86400000);
    const base = baseByWeek.get(week) || (week === 53 ? baseByWeek.get(52) || null : null);
    const baseStems = stemsOf(base, includeDumped);
    const baseHours = base?.hasHours ? hoursOf(base) : null;
    const baseManpower = base?.hasHours ? base.headcount + (base.contractorWorkers || 0) : null;
    const planned = plan.has(week);
    const expectedStems = planned ? plan.get(week)! : baseStems == null ? null : Math.round(baseStems * (1 + settings.growth));
    const hours = kind === 'none' || expectedStems == null ? null : hoursFor(week, expectedStems);
    const manpowerExact = hours == null || capacity <= 0 ? null : hours / capacity;
    const manpower = manpowerExact == null ? null : Math.ceil(manpowerExact - 1e-9);
    // Employees on leave are not available that week; whoever is needed beyond the crew that is left is a contractor.
    const onLeave = Math.min(coreCrew, leave?.get(week) || 0);
    const available = Math.max(0, coreCrew - onLeave);
    const contractors = manpower == null ? null : Math.max(0, Math.ceil(manpower - available - 1e-9));
    const employees = manpower == null || contractors == null ? null : manpower - contractors;
    rows.push({
      week, start, end, base, baseStems, baseHours, baseManpower,
      baseRate: baseStems != null && baseHours ? baseStems / baseHours : null,
      expectedStems, planned, hours,
      rate: hours && expectedStems != null ? expectedStems / hours : null,
      manpowerExact, manpower, onLeave, available,
      employees, contractors,
      spare: employees == null ? null : Math.max(0, Math.floor(available - employees + 1e-9)),
    });
  }

  // ── Totals ──
  const done = rows.filter(r => r.manpower != null);
  const sum = (f: (r: ForecastRow) => number | null, l = done) => l.reduce((s, r) => s + (f(r) ?? 0), 0);
  const compared = done.filter(r => r.baseHours != null);
  const stems = sum(r => r.expectedStems), hours = sum(r => r.hours);
  const byManpower = [...done].sort((x, y) => (y.manpower! - x.manpower!) || x.week - y.week);
  return {
    model: { kind, points: n, fixedHours: a + efficientGap, hoursPer1000: b * 1000, fit, efficientGap, bestRate, baseRate },
    rows, capacity, coreCrew,
    totals: {
      stems, hours, rate: hours > 0 ? stems / hours : null,
      baseHours: sum(r => r.baseHours, rows), baseStems: sum(r => r.baseStems, rows), baseRate,
      avgManpower: done.length ? sum(r => r.manpowerExact) / done.length : 0,
      peak: byManpower[0] || null, low: byManpower[byManpower.length - 1] || null,
      contractorWeeks: done.filter(r => r.contractors! > 0).length, contractorPersonWeeks: sum(r => r.contractors),
      spareWeeks: done.filter(r => r.spare! > 0).length, sparePersonWeeks: sum(r => r.spare),
      leavePersonWeeks: rows.reduce((s, r) => s + r.onLeave, 0), leaveWeeks: rows.filter(r => r.onLeave > 0).length,
      // Weeks that need contractors only because of leave (the full core crew would have covered them).
      leaveContractorWeeks: done.filter(r => r.contractors! > 0 && r.manpower! <= coreCrew).length,
      baseAvgManpower: compared.length ? sum(r => r.baseManpower, compared) / compared.length : null,
      comparedWeeks: compared.length, baseComparedHours: sum(r => r.baseHours, compared), comparedHours: sum(r => r.hours, compared),
    },
  };
}
