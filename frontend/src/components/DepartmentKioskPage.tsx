import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  Camera, RefreshCw, CheckCircle2, AlertCircle, User, KeyRound, LogOut, ArrowLeftRight, Flower2, Volume2, VolumeX,
} from 'lucide-react';
import { DEPARTMENT_LABELS } from '../types';
import type { Department } from '../types';
import { labourApi } from '../api/labour';
import type { KioskInfoResponse, KioskScanResponse } from '../api/labour';

export const kioskTokenKey = (dept: Department) => `hollandia_kiosk_token_${dept}`;

const errMsg = (e: unknown, d: string) =>
  (e as { response?: { data?: { error?: string } } })?.response?.data?.error || (e instanceof Error ? e.message : d);

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' });

function playBeep(ok: boolean) {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    gain.gain.value = 0.14;
    if (ok) {
      osc.frequency.setValueAtTime(660, ctx.currentTime);
      osc.frequency.setValueAtTime(990, ctx.currentTime + 0.09);
      osc.start();
      osc.stop(ctx.currentTime + 0.22);
    } else {
      osc.frequency.setValueAtTime(280, ctx.currentTime);
      osc.start();
      osc.stop(ctx.currentTime + 0.25);
    }
    setTimeout(() => { ctx.close().catch(() => {}); }, 400);
  } catch { /* audio not available */ }
}

interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<{ rawValue?: string }[]>;
}
type BarcodeDetectorCtor = new (opts?: { formats?: string[] }) => BarcodeDetectorLike;

interface Props {
  department: Department;
  onExit: () => void;
}

export default function DepartmentKioskPage({ department, onExit }: Props) {
  const [token] = useState<string>(() => localStorage.getItem(kioskTokenKey(department)) || '');
  const [info, setInfo] = useState<KioskInfoResponse | null>(null);
  const [authError, setAuthError] = useState('');
  const [mode, setMode] = useState<'SWITCH' | 'END_SHIFT'>('SWITCH');
  const [facing, setFacing] = useState<'user' | 'environment'>('user');
  const [sound, setSound] = useState(true);
  const [camStatus, setCamStatus] = useState<'starting' | 'ready' | 'error'>('starting');
  const [camError, setCamError] = useState('');
  const [flash, setFlash] = useState<{ ok: boolean; title: string; subtitle: string; photo?: string | null } | null>(null);

  // Manual PIN fallback
  const [showPin, setShowPin] = useState(false);
  const [ident, setIdent] = useState('');
  const [pin, setPin] = useState('');
  const [pinBusy, setPinBusy] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const busyRef = useRef(false);
  const lastCodeRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const flashTimerRef = useRef<number | null>(null);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const soundRef = useRef(sound);
  soundRef.current = sound;

  const showFlash = useCallback((f: { ok: boolean; title: string; subtitle: string; photo?: string | null }) => {
    setFlash(f);
    if (soundRef.current) playBeep(f.ok);
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setFlash(null), 3200);
  }, []);

  const loadInfo = useCallback(async () => {
    if (!token) {
      setAuthError('This tablet is not linked to a kiosk token yet. Have HR open Labour Efficiency → Dept switches & QR → Launch Kiosk on this tablet.');
      return;
    }
    try {
      const r = await labourApi.kioskInfo(token);
      setInfo(r);
      setAuthError('');
    } catch (e) {
      setAuthError(errMsg(e, 'Kiosk session expired. Have HR relaunch this kiosk.'));
    }
  }, [token]);

  useEffect(() => {
    loadInfo();
    const id = window.setInterval(loadInfo, 30000);
    return () => window.clearInterval(id);
  }, [loadInfo]);

  const handleScanResult = useCallback((r: KioskScanResponse) => {
    if (r.action === 'END_SHIFT') {
      showFlash({
        ok: true,
        title: r.employeeName,
        subtitle: r.message || 'Shift ended.',
        photo: r.photo,
      });
    } else if (r.duplicate) {
      showFlash({
        ok: true,
        title: r.employeeName,
        subtitle: `Already checked into ${r.toDepartmentLabel}.`,
        photo: r.photo,
      });
    } else {
      showFlash({
        ok: true,
        title: r.employeeName,
        subtitle: r.returningHome
          ? `Returned home: ${r.fromDepartmentLabel} → ${r.toDepartmentLabel}`
          : `Switched: ${r.fromDepartmentLabel} → ${r.toDepartmentLabel}`,
        photo: r.photo,
      });
    }
    void loadInfo();
  }, [loadInfo, showFlash]);

  const submitBadge = useCallback(async (raw: string) => {
    const code = raw.trim();
    if (!code || !token || busyRef.current) return;
    const now = Date.now();
    if (lastCodeRef.current.code === code && now - lastCodeRef.current.at < 4000) return;
    lastCodeRef.current = { code, at: now };
    busyRef.current = true;
    try {
      const r = await labourApi.kioskScan(token, { badgeCode: code, action: modeRef.current });
      handleScanResult(r);
    } catch (e) {
      const data = (e as { response?: { data?: { error?: string; employeeName?: string; photo?: string | null } } })?.response?.data;
      showFlash({
        ok: false,
        title: data?.employeeName || 'Scan not recorded',
        subtitle: data?.error || errMsg(e, 'Could not process badge scan.'),
        photo: data?.photo ?? null,
      });
    } finally {
      window.setTimeout(() => { busyRef.current = false; }, 1200);
    }
  }, [token, handleScanResult, showFlash]);

  // Camera + QR scanning loop (uses native BarcodeDetector on Chrome/Edge, automatic jsQR canvas fallback on iPad/Safari)
  useEffect(() => {
    if (!token || authError) return;
    let cancelled = false;
    let stream: MediaStream | null = null;
    let timer: number | null = null;

    const Detector = (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;

    async function start() {
      setCamStatus('starting');
      setCamError('');
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: facing, width: { ideal: 960 }, height: { ideal: 720 } },
          audio: false,
        });
        if (cancelled) { stream.getTracks().forEach(t => t.stop()); return; }
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play();
        }

        const detector = Detector ? new Detector({ formats: ['qr_code'] }) : null;
        const canvas = detector ? null : document.createElement('canvas');
        const ctx = canvas ? canvas.getContext('2d', { willReadFrequently: true }) : null;

        setCamStatus('ready');
        const tick = async () => {
          if (cancelled) return;
          const v = videoRef.current;
          if (v && v.readyState >= 2 && v.videoWidth > 0 && !busyRef.current) {
            try {
              if (detector) {
                const codes = await detector.detect(v);
                const hit = codes.find(c => c.rawValue && c.rawValue.trim());
                if (hit?.rawValue) void submitBadge(hit.rawValue);
              } else if (canvas && ctx) {
                const scale = Math.min(1, 640 / v.videoWidth);
                const w = Math.round(v.videoWidth * scale);
                const h = Math.round(v.videoHeight * scale);
                if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
                ctx.drawImage(v, 0, 0, w, h);
                const img = ctx.getImageData(0, 0, w, h);
                const decoded = jsQR(img.data, w, h, { inversionAttempts: 'dontInvert' });
                if (decoded?.data) void submitBadge(decoded.data);
              }
            } catch { /* ignore transient frame errors */ }
          }
          timer = window.setTimeout(tick, 250);
        };
        tick();
      } catch (e) {
        if (!cancelled) {
          setCamStatus('error');
          setCamError(e instanceof Error ? e.message : 'Camera permission was denied or no camera was found.');
        }
      }
    }

    start();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
      if (stream) stream.getTracks().forEach(t => t.stop());
    };
  }, [token, authError, facing, submitBadge]);

  // USB / Bluetooth hardware QR scanner support (captures HHR:BADGE:... + Enter)
  useEffect(() => {
    if (!token || authError) return;
    let buf = '';
    let lastAt = 0;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      const now = Date.now();
      if (now - lastAt > 180) buf = '';
      lastAt = now;
      if (e.key === 'Enter') {
        if (buf.length >= 10) void submitBadge(buf);
        buf = '';
      } else if (e.key.length === 1) {
        buf += e.key;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [token, authError, submitBadge]);

  const submitPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ident.trim() || !pin.trim() || !token) return;
    setPinBusy(true);
    try {
      const r = await labourApi.kioskScan(token, { identifier: ident.trim(), pin: pin.trim(), action: mode });
      setIdent('');
      setPin('');
      setShowPin(false);
      handleScanResult(r);
    } catch (er) {
      const data = (er as { response?: { data?: { error?: string; employeeName?: string; photo?: string | null } } })?.response?.data;
      showFlash({
        ok: false,
        title: data?.employeeName || 'Check-in failed',
        subtitle: data?.error || errMsg(er, 'Employee # or PIN did not match.'),
        photo: data?.photo ?? null,
      });
    } finally {
      setPinBusy(false);
    }
  };

  const deptLabel = info?.departmentLabel || DEPARTMENT_LABELS[department] || department;

  return (
    <div className="min-h-screen bg-slate-950 text-white flex flex-col">
      {/* Top bar */}
      <header className="bg-brand-900 border-b border-brand-700 px-4 md:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-xl bg-white/10"><Flower2 size={24} className="text-brand-300" /></div>
          <div>
            <p className="text-[11px] uppercase tracking-wider text-brand-300 font-semibold">Hollandia Department Kiosk</p>
            <h1 className="text-xl md:text-2xl font-extrabold tracking-tight">{deptLabel}</h1>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSound(s => !s)}
            className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold flex items-center gap-1.5"
            title="Toggle confirmation sound"
          >
            {sound ? <Volume2 size={14} /> : <VolumeX size={14} />} {sound ? 'Sound On' : 'Muted'}
          </button>
          <button
            type="button"
            onClick={() => setFacing(f => (f === 'user' ? 'environment' : 'user'))}
            className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold flex items-center gap-1.5"
          >
            <RefreshCw size={14} /> Flip Camera
          </button>
          <button
            type="button"
            onClick={onExit}
            className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-red-600/80 text-xs font-semibold flex items-center gap-1.5"
          >
            <LogOut size={14} /> Exit Kiosk
          </button>
        </div>
      </header>

      {authError ? (
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md bg-slate-900 border border-red-500/40 rounded-2xl p-6 text-center space-y-4">
            <AlertCircle size={40} className="text-red-400 mx-auto" />
            <h2 className="text-lg font-bold">Kiosk Setup Required</h2>
            <p className="text-sm text-slate-300">{authError}</p>
            <button type="button" onClick={onExit} className="btn-primary mx-auto">Return to App</button>
          </div>
        </div>
      ) : (
        <main className="flex-1 grid grid-cols-1 lg:grid-cols-3 gap-5 p-4 md:p-6 max-w-6xl w-full mx-auto">
          {/* Scanner panel */}
          <div className="lg:col-span-2 flex flex-col gap-4">
            {/* Mode switcher */}
            <div className="grid grid-cols-2 gap-2 bg-slate-900 p-1.5 rounded-xl border border-slate-800">
              <button
                type="button"
                onClick={() => setMode('SWITCH')}
                className={`py-2.5 rounded-lg text-sm font-bold flex items-center justify-center gap-2 transition-colors ${
                  mode === 'SWITCH' ? 'bg-brand-600 text-white shadow' : 'text-slate-400 hover:text-white'
                }`}
              >
                <ArrowLeftRight size={16} /> Switch to {deptLabel}
              </button>
              <button
                type="button"
                onClick={() => setMode('END_SHIFT')}
                className={`py-2.5 rounded-lg text-sm font-bold flex items-center justify-center gap-2 transition-colors ${
                  mode === 'END_SHIFT' ? 'bg-amber-600 text-white shadow' : 'text-slate-400 hover:text-white'
                }`}
              >
                <LogOut size={16} /> End Shift
              </button>
            </div>

            {/* Camera viewport */}
            <div className="relative rounded-2xl overflow-hidden bg-black border-2 border-slate-800 aspect-[4/3] flex items-center justify-center">
              <video ref={videoRef} autoPlay playsInline muted className={`w-full h-full object-cover ${facing === 'user' ? 'scale-x-[-1]' : ''}`} />

              {/* Scanning guide frame */}
              {camStatus === 'ready' && (
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                  <div className={`w-56 h-56 sm:w-64 sm:h-64 rounded-3xl border-4 ${mode === 'SWITCH' ? 'border-emerald-400/90' : 'border-amber-400/90'} shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]`} />
                  <p className="mt-4 px-4 py-1.5 rounded-full bg-black/70 text-xs sm:text-sm font-semibold text-white">
                    Hold your Employee Badge QR inside the frame
                  </p>
                </div>
              )}

              {camStatus === 'error' && (
                <div className="absolute inset-0 bg-slate-900/95 flex flex-col items-center justify-center p-6 text-center space-y-2">
                  <Camera size={36} className="text-slate-400" />
                  <p className="font-semibold text-sm">Camera unavailable</p>
                  <p className="text-xs text-slate-400 max-w-sm">{camError}</p>
                  <p className="text-xs text-slate-300 pt-1">You can still use a USB/Bluetooth QR scanner or Employee # + PIN below.</p>
                </div>
              )}
            </div>

            {/* Fallback Employee # + PIN */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
              {!showPin ? (
                <button
                  type="button"
                  onClick={() => setShowPin(true)}
                  className="w-full py-2 text-sm font-semibold text-slate-300 hover:text-white flex items-center justify-center gap-2"
                >
                  <KeyRound size={16} /> Forgot phone or badge? Tap here to use Employee # + PIN
                </button>
              ) : (
                <form onSubmit={submitPin} className="space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-bold text-white flex items-center gap-1.5"><KeyRound size={15} /> Manual Check-In ({mode === 'SWITCH' ? deptLabel : 'End Shift'})</p>
                    <button type="button" onClick={() => setShowPin(false)} className="text-xs text-slate-400 hover:text-white">Hide</button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      className="rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm text-white placeholder-slate-400"
                      placeholder="Employee # or Name"
                      value={ident}
                      onChange={e => setIdent(e.target.value)}
                      required
                    />
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={6}
                      className="rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm text-white placeholder-slate-400 tracking-widest"
                      placeholder="4-digit PIN"
                      value={pin}
                      onChange={e => setPin(e.target.value)}
                      required
                    />
                    <button type="submit" disabled={pinBusy} className="btn-primary justify-center">
                      {pinBusy ? 'Recording…' : mode === 'SWITCH' ? `Switch to ${deptLabel}` : 'End Shift'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>

          {/* Right sidebar: Recent scans today */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div>
                <h2 className="font-bold text-base">Today in {deptLabel}</h2>
                <p className="text-xs text-slate-400">{info ? `${info.activeCount} currently switched in` : 'Loading…'}</p>
              </div>
              <button type="button" onClick={loadInfo} className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300" title="Refresh">
                <RefreshCw size={14} />
              </button>
            </div>
            <div className="divide-y divide-slate-800 mt-2 overflow-y-auto flex-1">
              {!info?.recentScans.length ? (
                <p className="text-xs text-slate-500 py-8 text-center">No scans recorded yet today.</p>
              ) : info.recentScans.map(s => (
                <div key={s.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <p className="font-semibold text-white truncate">{s.employeeName}</p>
                    <p className="text-slate-400 truncate">{s.fromDepartmentLabel} → {s.toDepartmentLabel}</p>
                  </div>
                  <span className="text-slate-400 whitespace-nowrap shrink-0">{fmtTime(s.switchedAt)}</span>
                </div>
              ))}
            </div>
          </div>
        </main>
      )}

      {/* Full-screen 3-second confirmation overlay */}
      {flash && (
        <div
          className={`fixed inset-0 z-50 flex items-center justify-center p-6 ${flash.ok ? 'bg-emerald-700/95' : 'bg-red-800/95'}`}
          onClick={() => setFlash(null)}
        >
          <div className="text-center max-w-lg space-y-4">
            {flash.photo ? (
              <img src={flash.photo} alt="" className="w-28 h-28 rounded-full object-cover mx-auto border-4 border-white shadow-2xl" />
            ) : (
              <div className="w-24 h-24 rounded-full bg-white/20 flex items-center justify-center mx-auto">
                {flash.ok ? <CheckCircle2 size={52} /> : <User size={48} />}
              </div>
            )}
            <div className="inline-flex items-center gap-2 px-4 py-1 rounded-full bg-white/20 text-sm font-bold uppercase tracking-wider">
              {flash.ok ? <><CheckCircle2 size={16} /> Recorded</> : <><AlertCircle size={16} /> Not Recorded</>}
            </div>
            <h2 className="text-3xl sm:text-4xl font-extrabold">{flash.title}</h2>
            <p className="text-lg sm:text-xl text-white/90 font-semibold">{flash.subtitle}</p>
          </div>
        </div>
      )}
    </div>
  );
}
