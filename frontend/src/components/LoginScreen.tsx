import React, { useState } from 'react';
import { Flower2, Lock, User, ShieldCheck, AlertCircle, ArrowRight, KeyRound, QrCode } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { DEPARTMENT_LABELS } from '../types';
import type { Department } from '../types';
import ProfileForm from './ProfileForm';
import AdminSignupForm from './AdminSignupForm';
import { ForgotPinPanel, ResetPinPanel } from './PinRecovery';
import AppFooter from './AppFooter';

export default function LoginScreen({ qrDepartment }: { qrDepartment?: Department | null } = {}) {
  const { login, register } = useAuth();
  const [mode, setMode] = useState<'employee' | 'admin' | 'signup'>('employee');
  const [signupRole, setSignupRole] = useState<'employee' | 'admin'>('employee');
  const resetToken = new URLSearchParams(window.location.search).get('reset') || '';
  const [panel, setPanel] = useState<'forgot' | 'reset' | null>(resetToken ? 'reset' : null);
  const closePanel = () => { if (resetToken) window.history.replaceState({}, '', window.location.pathname + window.location.hash); setPanel(null); };

  // Form state
  const [customIdent, setCustomIdent]     = useState('');
  const [pin, setPin]                     = useState('');
  const [error, setError]                 = useState('');
  const [submitting, setSubmitting]       = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);

    const identifier = mode === 'admin' 
      ? (customIdent.trim() || 'admin')
      : customIdent.trim();

    if (!identifier) {
      setError('Please select or enter your name/ID');
      setSubmitting(false);
      return;
    }

    if (!pin) {
      setError('Please enter your 4-digit PIN');
      setSubmitting(false);
      return;
    }

    try {
      await login(identifier, pin);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Login failed. Check your credentials.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-brand-900 via-brand-800 to-emerald-950 flex flex-col justify-center py-12 sm:px-6 lg:px-8 relative">
      <div className="sm:mx-auto sm:w-full sm:max-w-md text-center px-4">
        <div className="inline-flex p-3 bg-white/10 backdrop-blur rounded-2xl border border-white/20 mb-4 shadow-xl">
          <Flower2 size={40} className="text-brand-300" />
        </div>
        <h1 className="text-3xl font-extrabold text-white tracking-tight">Hollandia Greenhouses</h1>
        <p className="mt-1.5 text-sm text-brand-200">HR Management Portal</p>
      </div>

      <div className={"mt-8 sm:mx-auto sm:w-full px-4 " + (mode === 'signup' ? 'sm:max-w-2xl' : 'sm:max-w-md')}>
        <div className="bg-white py-8 px-6 shadow-2xl rounded-2xl sm:px-10 border border-gray-100">
          {panel === 'forgot' && <ForgotPinPanel onBack={closePanel} />}
          {panel === 'reset' && <ResetPinPanel token={resetToken} onDone={closePanel} />}
          {!panel && <>
          {qrDepartment && (
            <div className="mb-4 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs flex items-center gap-2.5">
              <QrCode size={18} className="text-emerald-700 shrink-0" />
              <span>Sign in to record your department switch to <strong>{DEPARTMENT_LABELS[qrDepartment]}</strong>.</span>
            </div>
          )}
          {/* Mode Switcher Tabs */}
          <div className="flex bg-gray-100 p-1 rounded-xl mb-6 text-sm font-semibold">
            <button
              type="button"
              className={`flex-1 py-2 rounded-lg flex items-center justify-center gap-2 transition-all ${
                mode === 'employee' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-800'
              }`}
              onClick={() => {
                setMode('employee');
                setError('');
                setPin('');
              }}
            >
              <User size={16} /> Employee Portal
            </button>
            <button
              type="button"
              className={`flex-1 py-2 rounded-lg flex items-center justify-center gap-2 transition-all ${
                mode === 'admin' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-800'
              }`}
              onClick={() => {
                setMode('admin');
                setError('');
                setPin('');
                setCustomIdent('admin');
              }}
            >
              <ShieldCheck size={16} /> HR Admin
            </button>
            <button type="button" className={`flex-1 py-2 rounded-lg flex items-center justify-center gap-2 transition-all ${mode === 'signup' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-800'}`} onClick={() => { setMode('signup'); setError(''); setPin(''); }}>Create Profile</button>
          </div>

          {error && (
            <div className="mb-5 p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs flex items-start gap-2.5">
              <AlertCircle size={16} className="shrink-0 mt-0.5 text-red-500" />
              <div>
                <p className="font-semibold">Authentication Error</p>
                <p className="mt-0.5">{error}</p>
              </div>
            </div>
          )}

          {mode === 'signup' && (
            <div className="flex gap-2 mb-5" role="radiogroup" aria-label="Profile type">
              {([['employee', 'Employee'], ['admin', 'HR Administrator (needs approval)']] as const).map(([v, label]) => (
                <button key={v} type="button" role="radio" aria-checked={signupRole === v} onClick={() => { setSignupRole(v); setError(''); }}
                  className={`flex-1 px-3 py-2 rounded-lg text-xs font-semibold border transition-colors ${signupRole === v ? 'bg-brand-600 text-white border-brand-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}`}>{label}</button>
              ))}
            </div>
          )}
          {mode === 'signup' && signupRole === 'admin' && <AdminSignupForm />}
          {mode === 'signup' && signupRole === 'employee' && <ProfileForm withPin submitLabel="Create Profile" onSubmit={async (data, p) => { await register({ ...data, pin: p }); }} />}
          <form onSubmit={handleSubmit} className="space-y-5" style={mode === 'signup' ? { display: 'none' } : undefined}>
            {mode === 'employee' ? (
              <div>
                <label className="form-label text-xs uppercase tracking-wider text-gray-500 font-bold">Username</label>
                <input type="text" className="form-input text-sm mt-1" placeholder="Your username, employee number or email" autoComplete="username" value={customIdent} onChange={e => setCustomIdent(e.target.value)} required />
                <p className="mt-1.5 text-[11px] text-gray-400">New here? Use the Create Profile tab to choose your username.</p>
              </div>
            ) : (
              <div>
                <label className="form-label text-xs uppercase tracking-wider text-gray-500 font-bold">
                  Administrator Username
                </label>
                <input
                  type="text"
                  className="form-input text-sm mt-1"
                  placeholder="admin"
                  value={customIdent}
                  onChange={e => setCustomIdent(e.target.value)}
                  required
                />
              </div>
            )}

            <div>
              <div className="flex items-center justify-between">
                <label className="form-label text-xs uppercase tracking-wider text-gray-500 font-bold">
                  Security PIN
                </label>
              </div>
              <div className="relative mt-1">
                <input
                  type="password"
                  maxLength={64}
                  className="form-input text-sm pl-9 tracking-widest"
                  placeholder="••••"
                  value={pin}
                  onChange={e => setPin(e.target.value)}
                  required
                />
                <KeyRound size={16} className="absolute left-3 top-2.5 text-gray-400" />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full btn-primary justify-center py-2.5 text-sm font-semibold shadow-md mt-2"
            >
              {submitting ? 'Authenticating...' : mode === 'admin' ? 'Sign In as Administrator' : 'Sign In to My Portal'}
              {!submitting && <ArrowRight size={16} />}
            </button>
          </form>
          {mode === 'employee' && <button type="button" className="mt-3 w-full text-center text-xs text-brand-700 hover:underline" onClick={() => { setPanel('forgot'); setError(''); }}>Forgot your username or PIN?</button>}

          {/* Quick Help Footer */}
          <div className="mt-6 pt-5 border-t border-gray-100 text-center">
            <p className="text-xs text-gray-400">
              {mode === 'employee' ? (
                <>Sign in with the username and PIN you created. You can change your PIN once logged in.</>
              ) : (
                <>Administrator access. Contact the system owner if you need your PIN reset.</>
              )}
            </p>
          </div>
          </>}
        </div>
      </div>
      <div className="absolute bottom-0 inset-x-0"><AppFooter dark /></div>
    </div>
  );
}