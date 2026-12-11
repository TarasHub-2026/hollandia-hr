import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { runMigrations } from './db/migrations';
import employeesRouter    from './routes/employees';
import leaveRequestsRouter from './routes/leaveRequests';
import authRouter          from './routes/auth';
import auditRouter         from './routes/audit';
import exportRouter        from './routes/export';
import pushRouter          from './routes/push';
import paidSickRouter      from './routes/paidSick';
import loansRouter         from './routes/loans';
import vacationPayRouter   from './routes/vacationPay';
import labourRouter        from './routes/labour';
import documentsRouter     from './routes/documents';
import commsRouter         from './routes/comms';
import { secureStoredPins } from './middleware/security';
import { enforceAdminPermissions } from './services/adminPermissions';
import { startLeaveStartReminders } from './services/leaveStartReminders';
import { startGreetings } from './services/greetings';
import { startDocumentReminders } from './services/documentReminders';

const app  = express();
const PORT = process.env.PORT || 3001;

// ── Middleware ────────────────────────────────────────────────────────────────
const allowedOrigins = (process.env.CORS_ORIGIN || '*')
  .split(',')
  .map(o => o.trim().toLowerCase());

app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (curl, Postman, Railway health checks)
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes('*') || allowedOrigins.includes(origin.toLowerCase())) {
      return callback(null, true);
    }
    return callback(new Error(`CORS: origin ${origin} not allowed`));
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Kiosk-Token'],
}));
app.set('trust proxy', 1);
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  next();
});
// Loan applications carry a proof photo/PDF as base64, so they get a larger body limit (parsed before the global one).
app.use('/api/loans', express.json({ limit: '8mb' }));
app.use('/api/labour', express.json({ limit: '8mb' })); // a full year of TA 100 rows in one upload
app.use(express.json({ limit: '1mb' }));

// ── Routes ────────────────────────────────────────────────────────────────────
app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'hollandia-hr-api',
    timestamp: new Date().toISOString(),
  });
});

// Administrators with restricted access are checked here, before any route runs.
app.use('/api', enforceAdminPermissions);

app.use('/api/employees',          employeesRouter);
app.use('/api/leave-requests',     leaveRequestsRouter);
app.use('/api/auth',               authRouter);
app.use('/api/audit',              auditRouter);
app.use('/api/export',             exportRouter);
app.use('/api/push',               pushRouter);
app.use('/api/paid-sick',          paidSickRouter);
app.use('/api/loans',              loansRouter);
app.use('/api/vacation-pay',       vacationPayRouter);
app.use('/api/comms',              commsRouter);
app.use('/api/labour',             labourRouter);
app.use('/api/documents',          documentsRouter);

// ── 404 handler ───────────────────────────────────────────────────────────────
app.use((_req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

// ── Start ─────────────────────────────────────────────────────────────────────
runMigrations();
secureStoredPins();
app.listen(PORT, () => {
  console.log(`[Hollandia HR API] Running on port ${PORT}`);
});
startLeaveStartReminders();
startGreetings();
startDocumentReminders();
