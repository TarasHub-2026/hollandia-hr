import { v4 as uuidv4 } from 'uuid';
import { db } from '../db/database';
import { notifyUserPush } from './push';
import { sendMail, mailEnabled, layout, firstName, fmtDate } from './mailer';

// Tells an employee about a decision on their leave: an in-app notice (with pop-up and badge), a phone alert
// if they turned alerts on, and an email if email is set up. Never throws and never blocks the HR action.

interface Deliver {
  employeeId: string; kind: string; title: string; base: string; note?: string;
  leaveRequestId?: string; rows: [string, string][];
}

function deliver(o: Deliver): void {
  try {
    const emp = db.prepare(`SELECT name, email, role FROM employees WHERE id = ?`).get(o.employeeId) as { name: string; email: string | null; role: string } | undefined;
    if (!emp || emp.role === 'ADMIN') return;
    const message = o.note ? `${o.base} Note from HR: ${o.note}` : o.base;
    const now = new Date();
    db.prepare(`DELETE FROM employee_notices WHERE created_at < ?`).run(new Date(now.getTime() - 60 * 86400000).toISOString());
    db.prepare(`INSERT INTO employee_notices (id, employee_id, kind, title, message, leave_request_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(uuidv4(), o.employeeId, o.kind, o.title, message, o.leaveRequestId ?? null, now.toISOString());
    notifyUserPush(o.employeeId, o.title, message);

    if (mailEnabled() && process.env.NOTIFY_EMPLOYEE !== 'false' && emp.email && /^\S+@\S+\.\S+$/.test(emp.email)) {
      const link = (process.env.APP_URL || 'https://tarashub-2026.github.io/hollandia-hr/').trim();
      const rows: [string, string][] = o.note ? [...o.rows, ['Note from HR', o.note]] : o.rows;
      const m = layout(o.title, rows, `Hi ${firstName(emp.name)}, ${o.base}`, 'Open the app', link);
      void sendMail({ to: emp.email, subject: o.title, ...m });
    }
  } catch (e) {
    console.warn('[notify] could not notify employee:', e instanceof Error ? e.message : e);
  }
}

const range = (s: string, e: string) => `${fmtDate(s)} to ${fmtDate(e)}`;

/** The main administrator approved or denied a vacation pay request. */
export function notifyVacationPayDecision(employeeId: string, approved: boolean, request: string, amount: number | null, payout: string | null, note: string, withdraw: boolean): void {
  const amt = amount !== null ? `$${amount.toFixed(2)}` : '';
  deliver({
    employeeId, kind: approved ? 'VACATION_PAY_APPROVED' : 'VACATION_PAY_DENIED', title: approved ? 'Vacation pay request approved' : 'Vacation pay request denied', note,
    base: approved
      ? `Your vacation pay request (${request}) was approved${amt ? ` for ${amt} before tax` : ''}${payout ? `. Pay out date: ${fmtDate(payout)}` : ''}.${withdraw ? ' Accounting will prepare your cheque and we will tell you here when it is ready for pick up.' : ''}`
      : `Your vacation pay request (${request}) was denied.`,
    rows: [['Request', request], ...(approved && amt ? [['Amount approved before tax', amt] as [string, string]] : []), ...(approved && payout ? [['Pay out date', fmtDate(payout)] as [string, string]] : []), ['Decision', approved ? 'Approved' : 'Denied']],
  });
}

/** Accounting entered the cheque for an approved vacation pay withdrawal. */
export function notifyVacationPayChequeReady(employeeId: string, amount: number, chequeNumber: string, again = false): void {
  const amt = `$${amount.toFixed(2)}`;
  deliver({
    employeeId, kind: 'VACATION_PAY', title: again ? 'Vacation pay cheque: reminder' : 'Vacation pay cheque ready for pick up',
    base: `Your vacation pay cheque for ${amt} (cheque no. ${chequeNumber}) is ready for pick up at the accounting office. After you collect it, open Vacation Pay in the app and confirm that you received it.`,
    rows: [['Amount', amt], ['Cheque number', chequeNumber]],
  });
}

/** Accounting and Payroll updated the details of an approved vacation pay request. */
export async function notifyVacationPayResponse(
  employeeId: string, request: string, amount: number | null, payout: string | null, notes: string, emailTo: string | null, sendEmail: boolean,
): Promise<'sent' | 'failed' | 'not_configured' | 'no_email' | 'skipped'> {
  const parts: string[] = [];
  if (amount !== null) parts.push(`Amount available for withdrawal before tax: $${amount.toFixed(2)}.`);
  if (payout) parts.push(`Pay out date: ${fmtDate(payout)}.`);
  if (notes) parts.push(`Notes from Accounting and Payroll: ${notes}`);
  const message = `Accounting and Payroll answered your vacation pay request (${request}). ${parts.join(' ')}`.trim();
  notifyEmployeeInApp(employeeId, 'VACATION_PAY', 'Your vacation pay request was answered', message);
  if (!sendEmail) return 'skipped';
  if (!mailEnabled()) return 'not_configured';
  if (!emailTo || !/^\S+@\S+\.\S+$/.test(emailTo)) return 'no_email';
  try {
    const emp = db.prepare(`SELECT name FROM employees WHERE id = ?`).get(employeeId) as { name: string } | undefined;
    const link = (process.env.APP_URL || 'https://tarashub-2026.github.io/hollandia-hr/').trim();
    const rows: [string, string][] = [['Your request', request]];
    if (amount !== null) rows.push(['Amount available for withdrawal before tax', `$${amount.toFixed(2)}`]);
    if (payout) rows.push(['Pay out date', fmtDate(payout)]);
    if (notes) rows.push(['Notes from Accounting and Payroll Office', notes]);
    const m = layout('Your vacation pay request', rows, `Hi ${firstName(emp?.name || 'there')}, Accounting and Payroll answered your vacation pay request.`, 'Open the app', link);
    return (await sendMail({ to: emailTo, subject: 'Answer to your vacation pay request', ...m })) ? 'sent' : 'failed';
  } catch { return 'failed'; }
}

/** HR approved, denied or cancelled a leave request. */
export function notifyLeaveDecision(employeeId: string, status: 'APPROVED' | 'DENIED' | 'CANCELLED', start: string, end: string, note: string, leaveRequestId: string): void {
  const word = status === 'APPROVED' ? 'approved' : status === 'DENIED' ? 'denied' : 'cancelled';
  deliver({
    employeeId, kind: status, title: `Leave ${word}`, leaveRequestId, note,
    base: `Your leave request for ${range(start, end)} was ${word}.`,
    rows: [['Leave dates', range(start, end)], ['Decision', word[0].toUpperCase() + word.slice(1)]],
  });
}

/** HR approved or denied an employee's request to change the dates of their leave. */
export function notifyDateChangeDecision(employeeId: string, approved: boolean, oldS: string, oldE: string, newS: string, newE: string, note: string, leaveRequestId: string): void {
  deliver({
    employeeId, kind: approved ? 'DATE_CHANGE_APPROVED' : 'DATE_CHANGE_DENIED', title: approved ? 'Date change approved' : 'Date change denied', leaveRequestId, note,
    base: approved
      ? `HR approved your date change. Your leave is now ${range(newS, newE)}.`
      : `HR denied your date change request (${range(newS, newE)}). Your leave stays ${range(oldS, oldE)}.`,
    rows: [['Requested dates', range(newS, newE)], ['Current leave dates', approved ? range(newS, newE) : range(oldS, oldE)], ['Decision', approved ? 'Approved' : 'Denied']],
  });
}

/** HR changed the dates of a leave directly. */
export function notifyDatesChangedByHr(employeeId: string, oldS: string, oldE: string, newS: string, newE: string, leaveRequestId: string): void {
  deliver({
    employeeId, kind: 'DATES_CHANGED', title: 'Leave dates changed', leaveRequestId,
    base: `HR changed your leave dates from ${range(oldS, oldE)} to ${range(newS, newE)}.`,
    rows: [['Previous dates', range(oldS, oldE)], ['New dates', range(newS, newE)]],
  });
}

/** Management approved or denied an employee loan application (the approved amount can be less than the amount asked for). */
export function notifyLoanDecision(employeeId: string, approved: boolean, amount: number, note: string, requested?: number): void {
  const amt = `$${amount.toFixed(2)}`;
  const less = approved && requested !== undefined && Math.abs(requested - amount) > 0.004;
  deliver({
    employeeId, kind: approved ? 'LOAN_APPROVED' : 'LOAN_DENIED', title: approved ? 'Loan approved' : 'Loan denied', note,
    base: approved
      ? `Your loan application was approved for ${amt}${less ? ` (you asked for $${requested!.toFixed(2)})` : ''}. It has been added to your loan record. Accounting will prepare your cheque and we will tell you here when it is ready for pick up.`
      : `Your loan application for ${amt} was denied.`,
    rows: approved
      ? [...(less ? [['Amount requested', `$${requested!.toFixed(2)}`] as [string, string]] : []), ['Amount approved', amt], ['Decision', 'Approved']]
      : [['Loan amount', amt], ['Decision', 'Denied']],
  });
}

/** Accounting has the loan cheque ready: the employee collects it from the accounting office. */
export function notifyLoanChequeReady(employeeId: string, amount: number, chequeNumber: string, again = false): void {
  const amt = `$${amount.toFixed(2)}`;
  deliver({
    employeeId, kind: 'LOAN_CHEQUE_READY', title: again ? 'Reminder: loan cheque ready for pick up' : 'Loan cheque ready for pick up',
    base: `Your loan cheque for ${amt} (cheque no. ${chequeNumber}) is ready for pick up at the accounting office. After you collect it, open Employee Loan in the app, sign, and enter the date you received it and the cheque reference number.`,
    rows: [['Loan amount', amt], ['Cheque number', chequeNumber], ['Pick up at', 'Accounting office']],
  });
}

/** An in-app notice (pop-up, badge, Updates from HR) and a phone alert for an employee. No email. Never throws. */
export function notifyEmployeeInApp(employeeId: string, kind: string, title: string, message: string): void {
  try {
    const now = new Date();
    db.prepare(`INSERT INTO employee_notices (id, employee_id, kind, title, message, leave_request_id, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)`)
      .run(uuidv4(), employeeId, kind, title, message, now.toISOString());
    notifyUserPush(employeeId, title, message);
  } catch (e) {
    console.warn('[notify] could not notify employee:', e instanceof Error ? e.message : e);
  }
}

const snippet = (s: string, n = 110) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
let mailChain: Promise<void> = Promise.resolve();

function queueEmails(emails: { to: string; subject: string; html: string; text: string }[]): void {
  if (!emails.length) return;
  mailChain = mailChain.then(async () => {
    for (const m of emails) {
      await sendMail(m);
      await sleep(600);
    }
  }).catch(e => {
    console.warn('[notify] background email queue error:', e instanceof Error ? e.message : e);
  });
}

/** Notifies employees of a new HR announcement: in-app notice, push alert, and email asking them to read and acknowledge it. Never throws. */
export function notifyAnnouncement(employeeIds: string[], poster: string, title: string, body: string, endsOn?: string | null): void {
  const canEmail = mailEnabled() && process.env.NOTIFY_EMPLOYEE !== 'false';
  const link = (process.env.APP_URL || 'https://tarashub-2026.github.io/hollandia-hr/').trim();
  const emails: { to: string; subject: string; html: string; text: string }[] = [];
  const lookup = db.prepare(`SELECT name, email, role FROM employees WHERE id = ?`);

  for (const id of employeeIds) {
    try {
      notifyEmployeeInApp(id, 'ANNOUNCEMENT', `Important announcement from ${poster}: ${title}`, snippet(body));
      if (!canEmail) continue;
      const emp = lookup.get(id) as { name: string; email: string | null; role: string } | undefined;
      if (!emp || emp.role === 'ADMIN' || !emp.email || !/^\S+@\S+\.\S+$/.test(emp.email)) continue;
      const rows: [string, string][] = [
        ['Announcement', title],
        ['From', poster],
        ['Message', snippet(body, 400)],
      ];
      if (endsOn) rows.push(['Posted until', fmtDate(endsOn)]);
      const m = layout(
        `Important announcement from ${poster}`,
        rows,
        `Hi ${firstName(emp.name)}, ${poster} posted an important announcement in the Hollandia HR app. Please open the app to read and acknowledge it.`,
        'Read and acknowledge in the app',
        link,
      );
      emails.push({ to: emp.email, subject: `Important announcement from ${poster}: ${title}`, ...m });
    } catch (e) {
      console.warn('[notify] could not notify employee of announcement:', e instanceof Error ? e.message : e);
    }
  }
  queueEmails(emails);
}

/** Notifies employee(s) of a new message or reply from HR: in-app notice, push alert, and email. Never throws. */
export function notifyHrMessage(employeeIds: string[], sender: string, subject: string, body: string, isReply = false): void {
  const canEmail = mailEnabled() && process.env.NOTIFY_EMPLOYEE !== 'false';
  const link = (process.env.APP_URL || 'https://tarashub-2026.github.io/hollandia-hr/').trim();
  const emails: { to: string; subject: string; html: string; text: string }[] = [];
  const lookup = db.prepare(`SELECT name, email, role FROM employees WHERE id = ?`);

  for (const id of employeeIds) {
    try {
      notifyEmployeeInApp(id, 'MESSAGE', `Message from ${sender}: ${subject}`, snippet(body));
      if (!canEmail) continue;
      const emp = lookup.get(id) as { name: string; email: string | null; role: string } | undefined;
      if (!emp || emp.role === 'ADMIN' || !emp.email || !/^\S+@\S+\.\S+$/.test(emp.email)) continue;
      const rows: [string, string][] = [
        ['Subject', subject],
        ['From', sender],
        ['Message', snippet(body, 400)],
      ];
      const m = layout(
        isReply ? `New reply from ${sender}` : `Important message from ${sender}`,
        rows,
        isReply
          ? `Hi ${firstName(emp.name)}, ${sender} replied to your conversation in the Hollandia HR app. Please open the app to read the message and respond if needed.`
          : `Hi ${firstName(emp.name)}, ${sender} sent you an important message in the Hollandia HR app. Please open the app to read it.`,
        'Read message in the app',
        link,
      );
      emails.push({ to: emp.email, subject: `Message from ${sender}: ${subject}`, ...m });
    } catch (e) {
      console.warn('[notify] could not notify employee of message:', e instanceof Error ? e.message : e);
    }
  }
  queueEmails(emails);
}
