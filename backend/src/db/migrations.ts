import crypto from 'crypto';
import { db } from './database';

export function runMigrations(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS employees (
      id                TEXT PRIMARY KEY,
      name              TEXT NOT NULL,
      department        TEXT NOT NULL CHECK(department IN (
                          'GREENHOUSE','WAREHOUSE','OFFICE','PACKING_WATER_BUCKET','LOGISTICS','SHIPPING','MAINTENANCE','INTEGRATED_PEST_MANAGEMENT'
                        )),
      hire_date         TEXT NOT NULL,
      loan_original     REAL NOT NULL DEFAULT 0,
      loan_remaining    REAL NOT NULL DEFAULT 0,
      created_at        TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS leave_requests (
      id                 TEXT PRIMARY KEY,
      employee_id        TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      start_date         TEXT NOT NULL,
      end_date           TEXT NOT NULL,
      purpose            TEXT NOT NULL DEFAULT '',
      passport_expiry    TEXT,
      work_permit_expiry TEXT,
      contract_expiry    TEXT,
      submitted_at       TEXT NOT NULL DEFAULT (datetime('now')),
      status             TEXT NOT NULL DEFAULT 'PENDING'
                           CHECK(status IN ('PENDING','APPROVED','DENIED','CANCELLED')),
      denial_reasons     TEXT NOT NULL DEFAULT '[]',
      warnings           TEXT NOT NULL DEFAULT '[]',
      adjusted_end_date  TEXT,
      queue_position     INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_lr_employee   ON leave_requests(employee_id);
    CREATE INDEX IF NOT EXISTS idx_lr_status     ON leave_requests(status);
    CREATE INDEX IF NOT EXISTS idx_lr_dates      ON leave_requests(start_date, end_date);
    CREATE INDEX IF NOT EXISTS idx_lr_submitted  ON leave_requests(submitted_at);

    CREATE TABLE IF NOT EXISTS sync_log (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      synced_at    TEXT NOT NULL DEFAULT (datetime('now')),
      entries_found   INTEGER NOT NULL DEFAULT 0,
      entries_synced  INTEGER NOT NULL DEFAULT 0,
      entries_skipped INTEGER NOT NULL DEFAULT 0,
      errors       TEXT NOT NULL DEFAULT '[]'
    );
  `);

  // Existing databases: widen the department CHECK to allow SHIPPING and MAINTENANCE.
  // SQLite cannot alter a CHECK in place, so rebuild the table (SQLite's documented 12-step procedure).
  try {
    const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='employees'`).get() as { sql: string } | undefined;
    if (row && !row.sql.includes('MAINTENANCE')) {
      const newSql = row.sql
        .replace(/^CREATE TABLE\s+(IF NOT EXISTS\s+)?["`]?employees["`]?/i, 'CREATE TABLE employees_new')
        .replace(`'LOGISTICS'`, `'LOGISTICS','SHIPPING','MAINTENANCE'`);
      if (!newSql.includes('MAINTENANCE')) throw new Error('could not locate department CHECK list');
      const idx = db.prepare(`SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='employees' AND sql IS NOT NULL`).all() as { sql: string }[];
      db.pragma('foreign_keys = OFF');
      try {
        db.transaction(() => {
          db.exec(`DROP TABLE IF EXISTS employees_new`);
          db.exec(newSql);
          db.exec(`INSERT INTO employees_new SELECT * FROM employees`);
          db.exec(`DROP TABLE employees`);
          db.exec(`ALTER TABLE employees_new RENAME TO employees`);
          idx.forEach(i => db.exec(i.sql));
          const bad = db.pragma('foreign_key_check') as unknown[];
          if (bad.length) throw new Error(`foreign key check failed (${bad.length})`);
        })();
        console.log('[DB] Widened employees.department CHECK (added SHIPPING, MAINTENANCE).');
      } finally {
        db.pragma('foreign_keys = ON');
      }
    }
  } catch (e) {
    console.error('[DB] Department CHECK migration failed; nothing was changed:', e);
  }

  // Existing databases: allow the Integrated Pest Management department (same rebuild as above).
  try {
    const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='employees'`).get() as { sql: string } | undefined;
    if (row && !row.sql.includes('INTEGRATED_PEST_MANAGEMENT')) {
      const newSql = row.sql
        .replace(/^CREATE TABLE\s+(IF NOT EXISTS\s+)?["`]?employees["`]?/i, 'CREATE TABLE employees_new')
        .replace(`'MAINTENANCE'`, `'MAINTENANCE','INTEGRATED_PEST_MANAGEMENT'`);
      if (!newSql.includes('INTEGRATED_PEST_MANAGEMENT')) throw new Error('could not locate department CHECK list');
      const idx = db.prepare(`SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='employees' AND sql IS NOT NULL`).all() as { sql: string }[];
      db.pragma('foreign_keys = OFF');
      try {
        db.transaction(() => {
          db.exec(`DROP TABLE IF EXISTS employees_new`);
          db.exec(newSql);
          db.exec(`INSERT INTO employees_new SELECT * FROM employees`);
          db.exec(`DROP TABLE employees`);
          db.exec(`ALTER TABLE employees_new RENAME TO employees`);
          idx.forEach(i => db.exec(i.sql));
          const bad = db.pragma('foreign_key_check') as unknown[];
          if (bad.length) throw new Error(`foreign key check failed (${bad.length})`);
        })();
        console.log('[DB] Widened employees.department CHECK (added INTEGRATED_PEST_MANAGEMENT).');
      } finally {
        db.pragma('foreign_keys = ON');
      }
    }
  } catch (e) {
    console.error('[DB] Integrated Pest Management department migration failed; nothing was changed:', e);
  }

  // Idempotent: add cognito_entry_number and is_flagged columns if they don't exist yet
  const cols = db.prepare(`PRAGMA table_info(leave_requests)`).all() as { name: string }[];
  if (!cols.find(c => c.name === 'cognito_entry_number')) {
    db.exec(`ALTER TABLE leave_requests ADD COLUMN cognito_entry_number INTEGER`);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_lr_cognito ON leave_requests(cognito_entry_number) WHERE cognito_entry_number IS NOT NULL`);
    console.log('[DB] Added cognito_entry_number column.');
  }
  if (!cols.find(c => c.name === 'is_flagged')) {
    db.exec(`ALTER TABLE leave_requests ADD COLUMN is_flagged INTEGER DEFAULT 0`);
    console.log('[DB] Added is_flagged column to leave_requests.');
  }

  // Idempotent: HR decision note / who decided / when
  for (const [name, def] of [['decision_note', 'TEXT'], ['decided_at', 'TEXT'], ['decided_by', 'TEXT']] as const) {
    if (!cols.find(c => c.name === name)) {
      db.exec(`ALTER TABLE leave_requests ADD COLUMN ${name} ${def}`);
      console.log(`[DB] Added ${name} column to leave_requests.`);
    }
  }

  // Idempotent: add pin, role, email columns to employees table
  const empCols = db.prepare(`PRAGMA table_info(employees)`).all() as { name: string }[];
  if (!empCols.find(c => c.name === 'pin')) {
    db.exec(`ALTER TABLE employees ADD COLUMN pin TEXT DEFAULT '1234'`);
    console.log('[DB] Added pin column to employees with default 1234.');
  }
  if (!empCols.find(c => c.name === 'role')) {
    db.exec(`ALTER TABLE employees ADD COLUMN role TEXT DEFAULT 'EMPLOYEE'`);
    console.log('[DB] Added role column to employees with default EMPLOYEE.');
  }
  if (!empCols.find(c => c.name === 'email')) {
    db.exec(`ALTER TABLE employees ADD COLUMN email TEXT`);
    console.log('[DB] Added email column to employees.');
  }
  // Profile columns for employee self-registration
  const profileCols: [string, string][] = [
    ['first_name', 'TEXT'],
    ['last_name', 'TEXT'],
    ['employee_number', 'TEXT'], ['username', 'TEXT'],
    ['immigration_status', 'TEXT'],
    ['passport_expiry', 'TEXT'],
    ['work_permit_expiry', 'TEXT'],
    ['nationality', 'TEXT'], ['passport_number', 'TEXT'], ['lmia_number', 'TEXT'], ['lmia_expiry', 'TEXT'],
    ['contract_expiry', 'TEXT'],
    ['cowan_cert_number', 'TEXT'], ['cowan_cert_expiry', 'TEXT'], ['visa_expiry', 'TEXT'],
    ['dept_pending', 'INTEGER DEFAULT 0'],
    ['must_change_pin', 'INTEGER DEFAULT 0'], ['temp_pin_expires', 'TEXT'],
  ];
  for (const [col, type] of profileCols) {
    if (!empCols.find(c => c.name === col)) {
      db.exec(`ALTER TABLE employees ADD COLUMN ${col} ${type}`);
      console.log(`[DB] Added ${col} column to employees.`);
    }
  }

  // Roster columns: active (can sign in) and registered (employee has created their profile)
  const rosterCols = db.prepare(`PRAGMA table_info(employees)`).all() as { name: string }[];
  if (!rosterCols.find(c => c.name === 'active')) {
    db.exec(`ALTER TABLE employees ADD COLUMN active INTEGER DEFAULT 1`);
    console.log('[DB] Added active column to employees.');
  }
  if (!rosterCols.find(c => c.name === 'registered')) {
    db.exec(`ALTER TABLE employees ADD COLUMN registered INTEGER DEFAULT 0`);
    // Everyone who already has a profile (employee number) or is the admin counts as registered.
    db.exec(`UPDATE employees SET registered = 1 WHERE employee_number IS NOT NULL OR role = 'ADMIN'`);
    console.log('[DB] Added registered column to employees and backfilled.');
  }

  // Per-administrator access: NULL means full access; otherwise a JSON set of levels per area (see services/adminPermissions.ts).
  if (!rosterCols.find(c => c.name === 'admin_permissions')) {
    db.exec(`ALTER TABLE employees ADD COLUMN admin_permissions TEXT`);
    console.log('[DB] Added admin_permissions column to employees.');
  }

  // Existing databases: allow the CANCELLED status. SQLite cannot alter a CHECK in place, so rebuild the table.
  try {
    const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='leave_requests'`).get() as { sql: string } | undefined;
    if (row && !row.sql.includes('CANCELLED')) {
      const newSql = row.sql
        .replace(/^CREATE TABLE\s+(IF NOT EXISTS\s+)?["`]?leave_requests["`]?/i, 'CREATE TABLE leave_requests_new')
        .replace(`'DENIED')`, `'DENIED','CANCELLED')`);
      if (!newSql.includes('CANCELLED')) throw new Error('could not locate status CHECK list');
      const idx = db.prepare(`SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='leave_requests' AND sql IS NOT NULL`).all() as { sql: string }[];
      db.pragma('foreign_keys = OFF');
      try {
        db.transaction(() => {
          db.exec(`DROP TABLE IF EXISTS leave_requests_new`);
          db.exec(newSql);
          db.exec(`INSERT INTO leave_requests_new SELECT * FROM leave_requests`);
          db.exec(`DROP TABLE leave_requests`);
          db.exec(`ALTER TABLE leave_requests_new RENAME TO leave_requests`);
          idx.forEach(i => db.exec(i.sql));
          const bad = db.pragma('foreign_key_check') as unknown[];
          if (bad.length) throw new Error(`foreign key check failed (${bad.length})`);
        })();
        console.log('[DB] Widened leave_requests.status CHECK (added CANCELLED).');
      } finally {
        db.pragma('foreign_keys = ON');
      }
    }
  } catch (e) {
    console.error('[DB] Status CHECK migration failed; nothing was changed:', e);
  }

  // Devices (phones/computers) that receive push alerts for new leave applications
  db.exec(`CREATE TABLE IF NOT EXISTS push_subscriptions (
    endpoint   TEXT PRIMARY KEY,
    admin_id   TEXT NOT NULL,
    p256dh     TEXT NOT NULL,
    auth       TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`);

  // Employee requests to change the dates of their leave (HR approves or denies)
  db.exec(`CREATE TABLE IF NOT EXISTS leave_date_changes (
    id               TEXT PRIMARY KEY,
    leave_request_id TEXT NOT NULL REFERENCES leave_requests(id) ON DELETE CASCADE,
    employee_id      TEXT NOT NULL,
    old_start        TEXT NOT NULL,
    old_end          TEXT NOT NULL,
    new_start        TEXT NOT NULL,
    new_end          TEXT NOT NULL,
    reason           TEXT,
    status           TEXT NOT NULL DEFAULT 'PENDING',
    created_at       TEXT NOT NULL,
    decided_at       TEXT,
    decided_by       TEXT,
    decision_note    TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_ldc_leave ON leave_date_changes(leave_request_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_ldc_status ON leave_date_changes(status)`);

  // People who asked for administrator access; an existing administrator approves or denies
  db.exec(`CREATE TABLE IF NOT EXISTS admin_requests (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    email         TEXT NOT NULL,
    username      TEXT NOT NULL,
    pin           TEXT NOT NULL,
    reason        TEXT,
    status        TEXT NOT NULL DEFAULT 'PENDING',
    created_at    TEXT NOT NULL,
    decided_at    TEXT,
    decided_by    TEXT,
    decision_note TEXT
  )`);

  // In-app notices for employees (leave approved/denied/cancelled, date changes)
  db.exec(`CREATE TABLE IF NOT EXISTS employee_notices (
    id               TEXT PRIMARY KEY,
    employee_id      TEXT NOT NULL,
    kind             TEXT NOT NULL,
    title            TEXT NOT NULL,
    message          TEXT NOT NULL,
    leave_request_id TEXT,
    created_at       TEXT NOT NULL,
    read_at          TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_en_employee ON employee_notices(employee_id, created_at)`);

  // One-time "forgot PIN" email links (only a hash of the token is stored)
  db.exec(`CREATE TABLE IF NOT EXISTS pin_resets (
    token_hash  TEXT PRIMARY KEY,
    employee_id TEXT NOT NULL,
    expires_at  TEXT NOT NULL,
    created_at  TEXT NOT NULL
  )`);

  // One-time: leave that was uploaded from a leave list is annual vacation entitlement. The leave type lives in the
  // purpose as a leading "[Type]", so rewrite it on rows that came from an import (they carry an Entry # or the import note).
  db.exec(`CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  if (!db.prepare(`SELECT 1 FROM app_settings WHERE key = 'imports_annual_v1'`).get()) {
    try {
      const imported = db.prepare(`SELECT id, purpose FROM leave_requests WHERE cognito_entry_number IS NOT NULL OR decision_note LIKE '%mported from existing leave list%'`).all() as { id: string; purpose: string | null }[];
      const upd = db.prepare(`UPDATE leave_requests SET purpose = ? WHERE id = ?`);
      db.transaction(() => {
        for (const r of imported) {
          const note = (r.purpose || '').replace(/^\[[^\]]*\]\s*/, '').trim();
          upd.run(`[Annual Vacation Entitlement] ${note}`.trim(), r.id);
        }
        db.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('imports_annual_v1', 'done')`).run();
      })();
      console.log(`[DB] Marked ${imported.length} imported leave record(s) as Annual Vacation Entitlement.`);
    } catch (e) {
      console.error('[DB] Annual entitlement migration failed; nothing was changed:', e);
    }
  }

  // Paid sick leave tracking: days of paid sick leave on a request (NULL when the request is not paid sick leave).
  const lrCols = db.prepare(`PRAGMA table_info(leave_requests)`).all() as { name: string }[];
  if (!lrCols.find(c => c.name === 'paid_sick_days')) {
    db.exec(`ALTER TABLE leave_requests ADD COLUMN paid_sick_days INTEGER`);
    console.log('[DB] Added paid_sick_days column to leave_requests.');
  }
  // One-time: requests already filed as paid sick leave carry their days in the purpose ("Paid sick days: N").
  if (!db.prepare(`SELECT 1 FROM app_settings WHERE key = 'paid_sick_days_v1'`).get()) {
    try {
      const existing = db.prepare(`SELECT id, purpose FROM leave_requests WHERE paid_sick_days IS NULL AND purpose LIKE '%Paid Sick Leave%' AND purpose LIKE '%Paid sick days:%'`).all() as { id: string; purpose: string }[];
      const upd = db.prepare(`UPDATE leave_requests SET paid_sick_days = ? WHERE id = ?`);
      let n = 0;
      db.transaction(() => {
        for (const r of existing) {
          const m = /Paid sick days:\s*(\d+)/i.exec(r.purpose);
          if (m && parseInt(m[1], 10) > 0) { upd.run(parseInt(m[1], 10), r.id); n++; }
        }
        db.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('paid_sick_days_v1', 'done')`).run();
      })();
      console.log(`[DB] Recorded paid sick days on ${n} existing leave request(s).`);
    } catch (e) {
      console.error('[DB] Paid sick days backfill failed; nothing was changed:', e);
    }
  }

  // Employee loan applications (HR approves or denies; an approved loan is added to the employee's loan record).
  // The proof of medical emergency is kept in its own table, inside the same database file, so backups include it.
  db.exec(`CREATE TABLE IF NOT EXISTS loan_applications (
    id                 TEXT PRIMARY KEY,
    employee_id        TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    amount             REAL NOT NULL,
    purpose            TEXT NOT NULL,
    estimated_interest REAL NOT NULL,
    payments           INTEGER NOT NULL,
    biweekly           REAL NOT NULL,
    interest_rate      REAL NOT NULL,
    status             TEXT NOT NULL DEFAULT 'PENDING',
    submitted_at       TEXT NOT NULL,
    submitted_by       TEXT,
    has_proof          INTEGER NOT NULL DEFAULT 0,
    decided_at         TEXT,
    decided_by         TEXT,
    decision_note      TEXT,
    signature_type     TEXT,
    signature          TEXT,
    signature_name     TEXT,
    loan_applied       INTEGER NOT NULL DEFAULT 0
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_loan_employee ON loan_applications(employee_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_loan_status ON loan_applications(status)`);
  // When the application was last changed by the employee (equals submitted_at until it is edited).
  const loanCols = db.prepare(`PRAGMA table_info(loan_applications)`).all() as { name: string }[];
  if (!loanCols.find(c => c.name === 'updated_at')) {
    db.exec(`ALTER TABLE loan_applications ADD COLUMN updated_at TEXT`);
    db.exec(`UPDATE loan_applications SET updated_at = submitted_at WHERE updated_at IS NULL`);
    console.log('[DB] Added updated_at column to loan_applications.');
  }
  db.exec(`CREATE TABLE IF NOT EXISTS loan_proofs (
    loan_id  TEXT PRIMARY KEY REFERENCES loan_applications(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    mime     TEXT NOT NULL,
    data     BLOB NOT NULL
  )`);

  // Loan workflow after an application is received: HR/Accounting comment, the amount management approves (the original
  // request is kept in requested_amount), the cheque Accounting prepares, and the employee's signature and receipt of it.
  {
    const cols = new Set((db.prepare(`PRAGMA table_info(loan_applications)`).all() as { name: string }[]).map(c => c.name));
    const add: [string, string][] = [
      ['review_comment', 'TEXT'], ['review_by', 'TEXT'], ['review_at', 'TEXT'],
      ['requested_amount', 'REAL'],
      ['cheque_number', 'TEXT'], ['cheque_date', 'TEXT'], ['cheque_note', 'TEXT'], ['cheque_ready_at', 'TEXT'], ['cheque_ready_by', 'TEXT'],
      ['employee_signature_type', 'TEXT'], ['employee_signature', 'TEXT'], ['employee_signed_at', 'TEXT'],
      ['cheque_received_on', 'TEXT'], ['cheque_reference', 'TEXT'], ['receipt_by_hr', 'INTEGER NOT NULL DEFAULT 0'], ['receipt_recorded_by', 'TEXT'],
    ];
    for (const [n, t] of add) if (!cols.has(n)) db.exec(`ALTER TABLE loan_applications ADD COLUMN ${n} ${t}`);
  }
  // Loan repayments actually deducted by payroll (payroll runs in another app, so HR posts them here by hand or from a CSV).
  // Each row also records how much of it reduced the principal, so the employee's loan record (50% leave rule) stays in step.
  db.exec(`CREATE TABLE IF NOT EXISTS loan_payments (
    id          TEXT PRIMARY KEY,
    loan_id     TEXT NOT NULL REFERENCES loan_applications(id) ON DELETE CASCADE,
    employee_id TEXT NOT NULL,
    paid_on     TEXT NOT NULL,
    amount      REAL NOT NULL,
    principal   REAL NOT NULL,
    interest    REAL NOT NULL,
    source      TEXT NOT NULL DEFAULT 'MANUAL',
    note        TEXT,
    created_at  TEXT NOT NULL,
    created_by  TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_loan_payments_loan ON loan_payments(loan_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_loan_payments_emp ON loan_payments(employee_id, paid_on)`);
  // Important announcements (to every employee) and private two-way messages (HR and one employee per thread).
  db.exec(`CREATE TABLE IF NOT EXISTS announcements (
    id         TEXT PRIMARY KEY,
    title      TEXT NOT NULL,
    body       TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    created_by TEXT,
    ends_on    TEXT,
    removed    INTEGER NOT NULL DEFAULT 0
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS announcement_reads (
    announcement_id TEXT NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
    employee_id     TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    read_at         TEXT NOT NULL,
    PRIMARY KEY (announcement_id, employee_id)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS message_threads (
    id              TEXT PRIMARY KEY,
    employee_id     TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    subject         TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    created_by      TEXT,
    last_message_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_thread_employee ON message_threads(employee_id)`);
  db.exec(`CREATE TABLE IF NOT EXISTS messages (
    id          TEXT PRIMARY KEY,
    thread_id   TEXT NOT NULL REFERENCES message_threads(id) ON DELETE CASCADE,
    sender_role TEXT NOT NULL,
    sender_id   TEXT NOT NULL,
    body        TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    read_at     TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_msg_thread ON messages(thread_id, created_at)`);

  // HR-only announcements (audience = 'HR') and the log of leave start reminders already sent to HR.
  const annCols = db.prepare(`PRAGMA table_info(announcements)`).all() as { name: string }[];
  if (!annCols.find(c => c.name === 'audience')) {
    db.exec(`ALTER TABLE announcements ADD COLUMN audience TEXT NOT NULL DEFAULT 'ALL'`);
    console.log('[DB] Added audience column to announcements.');
  }
  db.exec(`CREATE TABLE IF NOT EXISTS leave_start_reminders (
    leave_request_id TEXT NOT NULL,
    stage            TEXT NOT NULL,
    start_date       TEXT NOT NULL,
    sent_at          TEXT NOT NULL,
    PRIMARY KEY (leave_request_id, stage, start_date)
  )`);

  // Paid sick days HR records by hand (taken outside the app) or gives back, counted by the year of the date.
  db.exec(`CREATE TABLE IF NOT EXISTS paid_sick_adjustments (
    id              TEXT PRIMARY KEY,
    employee_id     TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    year            INTEGER NOT NULL,
    taken_on        TEXT NOT NULL,
    days            INTEGER NOT NULL,
    note            TEXT,
    created_at      TEXT NOT NULL,
    created_by      TEXT,
    created_by_name TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_paid_sick_adj ON paid_sick_adjustments(employee_id, year)`);

  // Labour Time Efficiency: weekly TA 100 hours, contractor hours and stems, keyed by year and week number.
  db.exec(`CREATE TABLE IF NOT EXISTS labour_hours (
    year          INTEGER NOT NULL,
    week          INTEGER NOT NULL,
    employee_code TEXT NOT NULL,
    employee_name TEXT,
    department    TEXT,
    regular       REAL NOT NULL DEFAULT 0,
    overtime      REAL NOT NULL DEFAULT 0,
    unpaid        REAL NOT NULL DEFAULT 0,
    date_range    TEXT,
    PRIMARY KEY (year, week, employee_code)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS labour_contractors (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    year        INTEGER NOT NULL,
    week        INTEGER NOT NULL,
    work_date   TEXT,
    agency      TEXT,
    department  TEXT,
    workers     REAL NOT NULL DEFAULT 0,
    total_hours REAL NOT NULL DEFAULT 0
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_labour_contractors ON labour_contractors(year, week)`);
  db.exec(`CREATE TABLE IF NOT EXISTS labour_stems (
    year       INTEGER NOT NULL,
    week       INTEGER NOT NULL,
    produced   INTEGER NOT NULL DEFAULT 0,
    dumped     INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT,
    PRIMARY KEY (year, week)
  )`);
  // Total stems (which include the dumped stems) and dumped stems are uploaded separately; these record which ones were.
  const stemCols = (db.prepare(`PRAGMA table_info(labour_stems)`).all() as { name: string }[]).map(c => c.name);
  if (!stemCols.includes('produced_set')) db.exec(`ALTER TABLE labour_stems ADD COLUMN produced_set INTEGER NOT NULL DEFAULT 1`);
  if (!stemCols.includes('dumped_set')) db.exec(`ALTER TABLE labour_stems ADD COLUMN dumped_set INTEGER NOT NULL DEFAULT 1`);
  db.exec(`CREATE TABLE IF NOT EXISTS labour_notes (
    id              TEXT PRIMARY KEY,
    year            INTEGER NOT NULL,
    week            INTEGER NOT NULL,
    employee_code   TEXT NOT NULL,
    note            TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    created_by_name TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_labour_notes ON labour_notes(year, week)`);
  // TA 100 employee codes HR matched by hand to an employee on the roster (when the code is not the roster's employee number).
  db.exec(`CREATE TABLE IF NOT EXISTS labour_code_map (
    code            TEXT PRIMARY KEY,
    employee_id     TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    created_at      TEXT NOT NULL,
    created_by_name TEXT
  )`);
  // Manpower forecast: the stems HR expects to harvest each week of a coming year (weeks left out use the model year × growth).
  db.exec(`CREATE TABLE IF NOT EXISTS labour_forecast (
    year            INTEGER NOT NULL,
    week            INTEGER NOT NULL,
    expected_stems  INTEGER NOT NULL,
    updated_at      TEXT NOT NULL,
    updated_by_name TEXT,
    PRIMARY KEY (year, week)
  )`);
  // A week (dates 11/30/2026 – 12/06/2026) was uploaded by mistake as 2027 week 49, a week that has not happened yet.
  // Everything saved for 2027 week 49 is removed completely: TA 100 hours, contractor hours, stems and notes.
  // The clean-up stops before late November 2027 so a real 2027 week 49 upload is never touched.
  if (new Date() < new Date('2027-11-29T00:00:00Z')) {
    const removed = db.transaction(() => ['labour_hours', 'labour_contractors', 'labour_stems', 'labour_notes']
      .map(t => `${t}: ${db.prepare(`DELETE FROM ${t} WHERE year = 2027 AND week = 49`).run().changes}`))();
    if (removed.some(r => !r.endsWith(': 0'))) console.log(`[DB] Removed all data uploaded by mistake for 2027 week 49 (${removed.join(', ')}).`);
  }

  // Birthday and work anniversary greetings already sent (one per person, kind and year).
  db.exec(`CREATE TABLE IF NOT EXISTS greetings_sent (
    employee_id TEXT NOT NULL,
    kind        TEXT NOT NULL,
    year        INTEGER NOT NULL,
    sent_at     TEXT NOT NULL,
    PRIMARY KEY (employee_id, kind, year)
  )`);

  // Vacation pay requests (retain, withdraw or end the retention of vacation pay) and the answer from Accounting and Payroll.
  db.exec(`CREATE TABLE IF NOT EXISTS vacation_pay_requests (
    id                TEXT PRIMARY KEY,
    employee_id       TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    employee_name     TEXT NOT NULL,
    email             TEXT,
    request_date      TEXT NOT NULL,
    retain            INTEGER NOT NULL DEFAULT 0,
    withdraw          INTEGER NOT NULL DEFAULT 0,
    terminate         INTEGER NOT NULL DEFAULT 0,
    signature_type    TEXT,
    signature         TEXT,
    status            TEXT NOT NULL DEFAULT 'PENDING',
    submitted_at      TEXT NOT NULL,
    amount_available  REAL,
    accounting_notes  TEXT,
    payout_date       TEXT,
    responded_at      TEXT,
    responded_by      TEXT,
    responded_by_name TEXT,
    emailed_at        TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_vacpay_employee ON vacation_pay_requests(employee_id, submitted_at)`);
  // The approval procedure (like the loan application, without interest): internal comment, management decision with
  // signature, cheque from Accounting, and the employee's signed receipt. Added to the table in place.
  const vpCols = new Set((db.prepare(`PRAGMA table_info(vacation_pay_requests)`).all() as { name: string }[]).map(c => c.name));
  const vpAdd: [string, string][] = [
    ['review_comment', 'TEXT'], ['review_by', 'TEXT'], ['review_at', 'TEXT'],
    ['decision_note', 'TEXT'], ['decided_at', 'TEXT'], ['decided_by', 'TEXT'], ['decided_by_name', 'TEXT'],
    ['mgmt_signature_type', 'TEXT'], ['mgmt_signature', 'TEXT'], ['approved_amount', 'REAL'],
    ['cheque_number', 'TEXT'], ['cheque_date', 'TEXT'], ['cheque_note', 'TEXT'], ['cheque_ready_at', 'TEXT'], ['cheque_ready_by', 'TEXT'],
    ['employee_signature_type', 'TEXT'], ['employee_signature', 'TEXT'], ['employee_signed_at', 'TEXT'],
    ['cheque_received_on', 'TEXT'], ['cheque_reference', 'TEXT'], ['receipt_by_hr', 'INTEGER NOT NULL DEFAULT 0'], ['receipt_recorded_by', 'TEXT'],
    // Withdrawal section of the form: how much the employee asks for, and whether that is before or after CPP, EI and tax.
    ['withdraw_amount', 'REAL'], ['withdraw_basis', 'TEXT'],
  ];
  for (const [col, type] of vpAdd) if (!vpCols.has(col)) db.exec(`ALTER TABLE vacation_pay_requests ADD COLUMN ${col} ${type}`);
  // Requests that were simply "answered" before approval existed count as approved.
  db.exec(`UPDATE vacation_pay_requests SET status = 'APPROVED', decided_at = COALESCE(decided_at, responded_at), decided_by_name = COALESCE(decided_by_name, responded_by_name), approved_amount = COALESCE(approved_amount, amount_available) WHERE status = 'RESPONDED'`);

  // Profile picture (a small JPEG data URL) taken with the camera or uploaded by the employee.
  const photoCols = db.prepare(`PRAGMA table_info(employees)`).all() as { name: string }[];
  if (!photoCols.find(c => c.name === 'date_of_birth')) {
    db.exec(`ALTER TABLE employees ADD COLUMN date_of_birth TEXT`);
    console.log('[DB] Added date_of_birth column to employees.');
  }
  if (!photoCols.find(c => c.name === 'photo')) {
    db.exec(`ALTER TABLE employees ADD COLUMN photo TEXT`);
    console.log('[DB] Added photo column to employees.');
  }

  // Document Expiry Monitor: additional documents per employee (SIN, driver's licence, forklift/pesticide/first-aid certs, etc.),
  // renewal status tracking for core and custom documents, and deduplicated reminder logs (weekly HR digest + employee reminders).
  db.exec(`CREATE TABLE IF NOT EXISTS employee_documents (
    id          TEXT PRIMARY KEY,
    employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    doc_type    TEXT NOT NULL,
    doc_number  TEXT,
    expiry_date TEXT,
    notes       TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_emp_docs_emp ON employee_documents(employee_id)`);
  db.exec(`CREATE TABLE IF NOT EXISTS document_renewals (
    employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    doc_key     TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'VALID',
    reference   TEXT,
    notes       TEXT,
    updated_at  TEXT NOT NULL,
    updated_by  TEXT,
    PRIMARY KEY (employee_id, doc_key)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS document_reminders_sent (
    id          TEXT PRIMARY KEY,
    kind        TEXT NOT NULL,
    employee_id TEXT,
    doc_key     TEXT,
    expiry_date TEXT,
    stage       TEXT NOT NULL,
    sent_at     TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_doc_rem_lookup ON document_reminders_sent(kind, employee_id, doc_key, expiry_date, stage)`);

  // Labour Efficiency: employee department switch log (when an employee switches from one department to another via QR code or app).
  db.exec(`CREATE TABLE IF NOT EXISTS labour_dept_switches (
    id              TEXT PRIMARY KEY,
    employee_id     TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    from_department TEXT NOT NULL,
    to_department   TEXT NOT NULL,
    switched_at     TEXT NOT NULL,
    ended_at        TEXT,
    work_date       TEXT NOT NULL,
    year            INTEGER NOT NULL,
    week            INTEGER NOT NULL,
    source          TEXT NOT NULL DEFAULT 'MANUAL',
    note            TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_dept_switches_emp ON labour_dept_switches(employee_id, work_date DESC)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_dept_switches_week ON labour_dept_switches(year, week)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_dept_switches_date ON labour_dept_switches(work_date DESC)`);

  // Employee Badge QR token (used for ~2-second hands-free scanning at department kiosks).
  const badgeCols = db.prepare(`PRAGMA table_info(employees)`).all() as { name: string }[];
  if (!badgeCols.find(c => c.name === 'badge_token')) {
    db.exec(`ALTER TABLE employees ADD COLUMN badge_token TEXT`);
    console.log('[DB] Added badge_token column to employees.');
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_employees_badge_token ON employees(badge_token) WHERE badge_token IS NOT NULL`);
  const missingBadges = db.prepare(`SELECT id FROM employees WHERE role != 'ADMIN' AND (badge_token IS NULL OR badge_token = '')`).all() as { id: string }[];
  if (missingBadges.length) {
    const upd = db.prepare(`UPDATE employees SET badge_token = ? WHERE id = ?`);
    db.transaction(() => {
      for (const e of missingBadges) upd.run(crypto.randomBytes(12).toString('base64url'), e.id);
    })();
    console.log(`[DB] Generated badge QR tokens for ${missingBadges.length} employee(s).`);
  }

  // Seed default HR Administrator account if none exists
  const adminUser = db.prepare(`SELECT * FROM employees WHERE role = 'ADMIN'`).get();
  if (!adminUser) {
    db.prepare(`
      INSERT INTO employees (id, name, department, hire_date, loan_original, loan_remaining, pin, role, created_at, updated_at)
      VALUES ('admin-001', 'HR Administrator', 'OFFICE', '2020-01-01', 0, 0, '8888', 'ADMIN', datetime('now'), datetime('now'))
    `).run();
    console.log('[DB] Created default HR Administrator account (PIN: 8888).');
  }

  console.log('[DB] Migrations complete.');
}
