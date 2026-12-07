/**
 * Leave recorded in the app, week by week, for the manpower forecast (kept free of the database so it can be tested).
 * Weeks are ISO weeks, Monday to Sunday, like the TA 100 weeks. "Person-weeks" counts the share of the week each person
 * is away (a full week = 1, three days = 3/7). A person is never counted for more than the 7 days of a week, even with
 * two leave requests that overlap; approved days are counted first, then pending days.
 */

export type LeaveStatus = 'APPROVED' | 'PENDING';
export interface LeaveRow { id: string; status: LeaveStatus; s: string; e: string; purpose: string | null }
export interface LeavePerson { name: string; department: string; status: LeaveStatus; days: number; category: string | null }
export interface LeaveWeek { week: number; approved: number; pending: number; people: LeavePerson[] }

const DAY = 86400000;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** First Monday of ISO week 1 of the year, and the number of ISO weeks in it (52 or 53). */
export function isoYear(year: number) {
  const monday = (y: number) => { const jan4 = Date.UTC(y, 0, 4); return jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * DAY; };
  const week1 = monday(year), next = monday(year + 1);
  return { week1, weeks: Math.round((next - week1) / (7 * DAY)), first: new Date(week1).toISOString().slice(0, 10), last: new Date(next - DAY).toISOString().slice(0, 10) };
}

export function leaveWeeks(year: number, employees: Map<string, { name: string; department: string }>, leaves: LeaveRow[]): LeaveWeek[] {
  const { week1, weeks } = isoYear(year);
  // Days away per week and employee, by status.
  const days = Array.from({ length: weeks }, () => new Map<string, { a: number; p: number; people: LeavePerson[] }>());
  for (const l of leaves) {
    const emp = employees.get(l.id); if (!emp) continue;
    const ls = Date.parse(`${l.s}T00:00:00Z`), le = Date.parse(`${l.e}T00:00:00Z`);
    if (!Number.isFinite(ls) || !Number.isFinite(le) || le < ls) continue;
    const first = Math.max(0, Math.floor((ls - week1) / (7 * DAY))), last = Math.min(weeks - 1, Math.floor((le - week1) / (7 * DAY)));
    for (let w = first; w <= last; w++) {
      const ws = week1 + w * 7 * DAY, we = ws + 6 * DAY;
      const d = Math.round((Math.min(le, we) - Math.max(ls, ws)) / DAY) + 1;
      if (d <= 0) continue;
      const x = days[w].get(l.id) || { a: 0, p: 0, people: [] };
      if (l.status === 'APPROVED') x.a += d; else x.p += d;
      x.people.push({ name: emp.name, department: emp.department, status: l.status, days: Math.min(7, d), category: (l.purpose || '').match(/^\[([^\]]+)\]/)?.[1] || null });
      days[w].set(l.id, x);
    }
  }
  return days.map((m, i) => {
    let approved = 0, pending = 0; const people: LeavePerson[] = [];
    for (const x of m.values()) {
      const a = Math.min(7, x.a), p = Math.min(7 - a, x.p);
      approved += a / 7; pending += p / 7; people.push(...x.people);
    }
    return { week: i + 1, approved: r2(approved), pending: r2(pending), people: people.sort((x, y) => x.name.localeCompare(y.name)) };
  });
}
