import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ShieldCheck, UserX, Shuffle, CalendarOff, UserMinus, Link2, X, RefreshCw, CheckCircle2, Info } from 'lucide-react';
import { labourApi } from '../api/labour';
import type { RosterCheck, LabourWeek } from '../api/labour';

const n1 = (n: number) => n.toLocaleString('en-CA', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const errMsg = (e: unknown, d: string) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e instanceof Error ? e.message : d);
const tokens = (s: string) => new Set(s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z]+/).filter(t => t.length > 1));

/** The roster employee whose name shares the most words with the TA 100 name ("Ouano,Arge" ↔ "Arge Ouano"). */
function suggest(taName: string, roster: RosterCheck['roster']) {
  const t = tokens(taName); let best: RosterCheck['roster'][number] | null = null, score = 0;
  for (const r of roster) { const s = [...tokens(r.name)].filter(x => t.has(x)).length; if (s > score) { score = s; best = r; } }
  return score >= 2 || (score === 1 && t.size === 1) ? best : null;
}

const REASON: Record<string, { label: string; tone: string }> = {
  NO_HOURS: { label: 'Not on TA 100', tone: 'bg-red-50 text-red-700 border-red-200' },
  ZERO_HOURS: { label: 'On TA 100 with 0 hours', tone: 'bg-amber-50 text-amber-800 border-amber-200' },
  ON_LEAVE: { label: 'On approved leave', tone: 'bg-blue-50 text-blue-700 border-blue-200' },
  HIRED_LATER: { label: 'Hired after this week', tone: 'bg-gray-50 text-gray-600 border-gray-200' },
};

function Section({ icon, title, count, tone, children, sub }: { icon: React.ReactNode; title: string; count: number; tone: string; sub?: string; children: React.ReactNode }) {
  return (
    <div className="card overflow-hidden">
      <div className={`px-4 py-3 border-b border-gray-100 flex items-center gap-2 ${tone}`}>
        {icon}<h3 className="font-bold text-gray-900">{title}</h3>
        <span className="ml-auto text-xs font-bold px-2 py-0.5 rounded-full bg-white border border-gray-200">{count}</span>
      </div>
      {sub && <p className="px-4 pt-2 text-xs text-gray-500">{sub}</p>}
      <div className="overflow-x-auto">{children}</div>
    </div>
  );
}

export default function LabourRosterCheck({ weeks, canEdit, onChanged }: { weeks: LabourWeek[]; canEdit: boolean; onChanged: () => void }) {
  const hourWeeks = useMemo(() => weeks.filter(w => w.hasHours), [weeks]);
  const [sel, setSel] = useState(() => (hourWeeks[0] ? `${hourWeeks[0].year}-${hourWeeks[0].week}` : ''));
  const [data, setData] = useState<RosterCheck | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [pick, setPick] = useState<Record<string, string>>({});
  const [showOk, setShowOk] = useState(false);

  const load = useCallback(() => {
    const [y, w] = sel ? sel.split('-').map(Number) : [undefined, undefined];
    setLoading(true); setError('');
    labourApi.rosterCheck(y, w).then(d => {
      setData(d);
      // Pre-select the likely roster employee for each unmatched code.
      setPick(p => { const n = { ...p }; for (const u of d.unmatched) if (!n[u.code]) { const s = suggest(u.taName, d.roster); if (s) n[u.code] = s.id; } return n; });
    }).catch(e => setError(errMsg(e, 'Could not run the roster check'))).finally(() => setLoading(false));
  }, [sel]);
  useEffect(() => { load(); }, [load]);

  const match = async (code: string) => {
    const id = pick[code]; if (!id) return;
    try { await labourApi.matchCode(code, id); load(); onChanged(); } catch (e) { alert(errMsg(e, 'Could not save the match')); }
  };
  const unmatch = async (code: string) => {
    if (!confirm(`Remove the match for TA 100 code ${code}?`)) return;
    try { await labourApi.unmatchCode(code); load(); onChanged(); } catch (e) { alert(errMsg(e, 'Could not remove the match')); }
  };

  if (!hourWeeks.length) return <div className="card p-10 text-center text-sm text-gray-500">Upload the TA 100 hours to run the roster check.</div>;
  const wk = data?.week;
  const missingShown = wk ? (showOk ? wk.missing : wk.missing.filter(m => m.reason === 'NO_HOURS' || m.reason === 'ZERO_HOURS')) : [];
  const explained = wk ? wk.missing.length - wk.missing.filter(m => m.reason === 'NO_HOURS' || m.reason === 'ZERO_HOURS').length : 0;
  const conflicts = (data?.unmatched.length || 0) + (data?.deptConflicts.length || 0) + (wk ? wk.missing.length - explained + wk.inactivePaid.length : 0);

  return (
    <div className="space-y-5">
      <div className="rounded-lg bg-blue-50 border border-blue-200 text-blue-900 text-sm px-4 py-3 flex items-start gap-2">
        <Info size={16} className="shrink-0 mt-0.5" />
        <p>The <b>Employee Roster</b> is the valid source of each employee and their department. TA 100 codes are matched to the roster by employee number. Everywhere in Labour Efficiency (audit, departments, report) the <b>roster&apos;s name and department</b> are used; the TA 100 values only appear here so conflicts can be fixed at the source.</p>
      </div>

      <div className="card p-3 md:p-4 flex flex-wrap items-center gap-3">
        <label className="text-sm font-semibold text-gray-700">Week to check</label>
        <select className="form-select !w-auto" value={sel} onChange={e => setSel(e.target.value)}>
          {hourWeeks.map(w => <option key={`${w.year}-${w.week}`} value={`${w.year}-${w.week}`}>{w.year} · Week {w.week}{w.dateRange ? ` (${w.dateRange})` : ''}</option>)}
        </select>
        <button className="btn-secondary ml-auto" onClick={load}><RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Re-check</button>
      </div>
      {error && <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm">{error}</div>}

      {data && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            {[
              { label: 'TA 100 codes on the roster', value: `${data.matched} / ${data.codes}`, tone: data.matched === data.codes ? 'text-emerald-700' : 'text-amber-700' },
              { label: 'Codes not on the roster', value: data.unmatched.length, tone: data.unmatched.length ? 'text-red-600' : 'text-emerald-700' },
              { label: 'Department conflicts', value: data.deptConflicts.length, tone: data.deptConflicts.length ? 'text-amber-700' : 'text-emerald-700' },
              { label: `Active roster staff with no hours (wk ${wk?.week ?? '–'})`, value: wk ? wk.missing.length - explained : '–', tone: wk && wk.missing.length - explained ? 'text-red-600' : 'text-emerald-700' },
              { label: `Inactive staff paid (wk ${wk?.week ?? '–'})`, value: wk ? wk.inactivePaid.length : '–', tone: wk?.inactivePaid.length ? 'text-red-600' : 'text-emerald-700' },
            ].map(k => <div key={k.label} className="card p-3"><p className={`text-2xl font-bold ${k.tone}`}>{k.value}</p><p className="text-[11px] text-gray-500">{k.label}</p></div>)}
          </div>
          {conflicts === 0 && <p className="text-sm text-emerald-700 flex items-center gap-2"><CheckCircle2 size={16} /> No conflicts: the TA 100 hours agree with the Employee Roster.</p>}

          <Section icon={<UserX size={16} className="text-red-600" />} title="TA 100 codes not on the roster" count={data.unmatched.length} tone="bg-red-50/60"
            sub="These people were paid on TA 100 but no roster employee has that employee number. Match them to the right roster employee (a likely match is pre-selected from the name), or add them to the Employee Roster.">
            {data.unmatched.length === 0 ? <p className="px-4 py-4 text-sm text-gray-400">None.</p> : (
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-gray-500"><th className="px-4 py-2">TA 100 code</th><th className="px-4 py-2">TA 100 name</th><th className="px-4 py-2">TA 100 department</th><th className="px-4 py-2 text-right">Weeks</th><th className="px-4 py-2 text-right">Hours</th><th className="px-4 py-2">Last seen</th><th className="px-4 py-2">Match to roster employee</th></tr></thead>
                <tbody className="divide-y divide-gray-50">
                  {data.unmatched.map(u => (
                    <tr key={u.code}>
                      <td className="px-4 py-2 font-mono">{u.code}</td><td className="px-4 py-2 font-medium">{u.taName}</td><td className="px-4 py-2 text-gray-600">{u.taDepartment}</td>
                      <td className="px-4 py-2 text-right">{u.weeks}</td><td className="px-4 py-2 text-right">{n1(u.hours)}</td><td className="px-4 py-2 text-gray-500 whitespace-nowrap">{u.last.year} wk {u.last.week}</td>
                      <td className="px-4 py-2">
                        {canEdit ? (
                          <div className="flex gap-1">
                            <select className="form-select !py-1 text-xs min-w-[14rem]" value={pick[u.code] || ''} onChange={e => setPick({ ...pick, [u.code]: e.target.value })}>
                              <option value="">Choose an employee…</option>
                              {data.roster.map(r => <option key={r.id} value={r.id}>{r.name}{r.number ? ` (#${r.number})` : ''} — {r.department}{r.active ? '' : ' (inactive)'}</option>)}
                            </select>
                            <button className="btn-primary !py-1 !px-2 text-xs" disabled={!pick[u.code]} onClick={() => match(u.code)}><Link2 size={12} /> Match</button>
                          </div>
                        ) : <span className="text-xs text-gray-400">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Section>

          <Section icon={<Shuffle size={16} className="text-amber-600" />} title="Department conflicts" count={data.deptConflicts.length} tone="bg-amber-50/60"
            sub="TA 100 puts these employees in a different department than the roster. The roster department is used in every Labour Efficiency figure. If the roster is out of date, update the employee in the Employee Roster; otherwise correct the department in TA 100.">
            {data.deptConflicts.length === 0 ? <p className="px-4 py-4 text-sm text-gray-400">None.</p> : (
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-gray-500"><th className="px-4 py-2">Employee (roster)</th><th className="px-4 py-2">Code</th><th className="px-4 py-2">Roster department (used)</th><th className="px-4 py-2">TA 100 department</th><th className="px-4 py-2">Last seen</th></tr></thead>
                <tbody className="divide-y divide-gray-50">
                  {data.deptConflicts.map(c => (
                    <tr key={c.code}>
                      <td className="px-4 py-2"><p className="font-medium">{c.name}</p>{c.taName && c.taName !== c.name && <p className="text-[11px] text-gray-400">TA 100: {c.taName}</p>}</td>
                      <td className="px-4 py-2 font-mono">{c.code}{c.manual && <span className="ml-1 text-[10px] text-blue-600">(matched by hand)</span>}</td>
                      <td className="px-4 py-2"><span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-semibold">{c.rosterDepartment}</span></td>
                      <td className="px-4 py-2"><span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-xs">{c.taDepartment}</span>
                        {c.taDepartments.length > 1 && <span className="ml-1 text-[10px] text-gray-400">(also {c.taDepartments.filter(d => d !== c.taDepartment).join(', ')})</span>}</td>
                      <td className="px-4 py-2 text-gray-500 whitespace-nowrap">{c.last.year} wk {c.last.week}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Section>

          {wk && (
            <Section icon={<CalendarOff size={16} className="text-red-600" />} title={`Active roster staff with no TA 100 hours — ${wk.year} week ${wk.week}`} count={wk.missing.length - explained} tone="bg-red-50/60"
              sub={`${wk.taEmployees} people on TA 100 this week (${wk.onRoster} on the roster${wk.unmatched ? `, ${wk.unmatched} not` : ''}). Employees on approved leave or hired after the week are explained and hidden unless you show them.`}>
              <div className="px-4 pt-2"><label className="text-xs text-gray-600 flex items-center gap-1.5"><input type="checkbox" checked={showOk} onChange={e => setShowOk(e.target.checked)} /> Also show the {explained} explained (on leave / hired later)</label></div>
              {missingShown.length === 0 ? <p className="px-4 py-4 text-sm text-gray-400">None.</p> : (
                <table className="w-full text-sm">
                  <thead><tr className="text-left text-xs text-gray-500"><th className="px-4 py-2">Employee</th><th className="px-4 py-2">Emp #</th><th className="px-4 py-2">Department</th><th className="px-4 py-2">Finding</th></tr></thead>
                  <tbody className="divide-y divide-gray-50">
                    {missingShown.map(m => (
                      <tr key={m.employeeId}>
                        <td className="px-4 py-2 font-medium">{m.name}</td><td className="px-4 py-2 font-mono">{m.number || '—'}</td><td className="px-4 py-2 text-gray-600">{m.department}</td>
                        <td className="px-4 py-2"><span className={`px-2 py-0.5 rounded-full border text-xs font-semibold ${REASON[m.reason].tone}`}>{REASON[m.reason].label}</span>
                          {m.leave && <span className="ml-2 text-[11px] text-gray-500">{m.leave.category ? `${m.leave.category}, ` : ''}{m.leave.start} → {m.leave.end}</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <p className="px-4 py-2 text-[11px] text-gray-400">If someone has left, mark them inactive in the Employee Roster. If they worked, check that TA 100 uses their roster employee number.</p>
            </Section>
          )}

          {wk && (
            <Section icon={<UserMinus size={16} className="text-red-600" />} title={`Inactive roster employees paid — ${wk.year} week ${wk.week}`} count={wk.inactivePaid.length} tone="bg-red-50/60"
              sub="These employees are marked inactive in the Employee Roster but have hours on TA 100. Reactivate them in the roster if they are still working.">
              {wk.inactivePaid.length === 0 ? <p className="px-4 py-4 text-sm text-gray-400">None.</p> : (
                <table className="w-full text-sm">
                  <thead><tr className="text-left text-xs text-gray-500"><th className="px-4 py-2">Employee</th><th className="px-4 py-2">Emp #</th><th className="px-4 py-2">Department</th><th className="px-4 py-2 text-right">Hours</th></tr></thead>
                  <tbody className="divide-y divide-gray-50">{wk.inactivePaid.map(m => <tr key={m.employeeId}><td className="px-4 py-2 font-medium">{m.name}</td><td className="px-4 py-2 font-mono">{m.number}</td><td className="px-4 py-2">{m.department}</td><td className="px-4 py-2 text-right">{n1(m.hours)}</td></tr>)}</tbody>
                </table>
              )}
            </Section>
          )}

          {data.manual.length > 0 && (
            <Section icon={<ShieldCheck size={16} className="text-blue-600" />} title="Codes matched by hand" count={data.manual.length} tone="bg-blue-50/60">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-gray-500"><th className="px-4 py-2">TA 100 code</th><th className="px-4 py-2">TA 100 name</th><th className="px-4 py-2">Roster employee</th><th className="px-4 py-2"></th></tr></thead>
                <tbody className="divide-y divide-gray-50">
                  {data.manual.map(m => (
                    <tr key={m.code}><td className="px-4 py-2 font-mono">{m.code}</td><td className="px-4 py-2">{m.taName}</td><td className="px-4 py-2 font-medium">{m.name}</td>
                      <td className="px-4 py-2 text-right">{canEdit && <button className="text-xs text-gray-400 hover:text-red-600 inline-flex items-center gap-1" onClick={() => unmatch(m.code)}><X size={12} /> Remove match</button>}</td></tr>
                  ))}
                </tbody>
              </table>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
