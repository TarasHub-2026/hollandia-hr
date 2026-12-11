import React, { useEffect, useMemo, useState } from 'react';
import { QrCode, Maximize2, Download, X, User } from 'lucide-react';
import { labourApi } from '../api/labour';
import type { EmployeeBadgeInfo } from '../api/labour';
import { generateQrMatrix, qrSvgString } from '../utils/qrCode';

/** Renders the employee's digital badge to a crisp PNG and triggers a download so they can save it to Photos / Lock Screen. */
async function downloadBadgePng(badge: EmployeeBadgeInfo) {
  const W = 720, H = 1040;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // Background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);

  // Header band
  ctx.fillStyle = '#166534';
  ctx.fillRect(0, 0, W, 170);
  ctx.fillStyle = '#bbf7d0';
  ctx.font = 'bold 22px Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('HOLLANDIA GREENHOUSES', W / 2, 68);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 38px Arial, sans-serif';
  ctx.fillText('EMPLOYEE BADGE', W / 2, 124);

  // Name & details
  ctx.fillStyle = '#111827';
  ctx.font = 'bold 42px Arial, sans-serif';
  ctx.fillText(badge.name, W / 2, 245, W - 80);

  ctx.fillStyle = '#4b5563';
  ctx.font = '26px Arial, sans-serif';
  const sub = `${badge.employeeNumber ? `#${badge.employeeNumber}  ·  ` : ''}${badge.departmentLabel}`;
  ctx.fillText(sub, W / 2, 292, W - 80);

  // QR code matrix (drawn directly onto canvas for razor-sharp edges)
  const matrix = generateQrMatrix(badge.badgeCode);
  const n = matrix.length;
  const quiet = 4;
  const qrBox = 520;
  const cell = Math.floor(qrBox / (n + quiet * 2));
  const actualBox = cell * (n + quiet * 2);
  const startX = Math.round((W - actualBox) / 2);
  const startY = 345;

  ctx.strokeStyle = '#166534';
  ctx.lineWidth = 6;
  ctx.strokeRect(startX - 10, startY - 10, actualBox + 20, actualBox + 20);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(startX, startY, actualBox, actualBox);

  ctx.fillStyle = '#111827';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) {
        ctx.fillRect(startX + (c + quiet) * cell, startY + (r + quiet) * cell, cell, cell);
      }
    }
  }

  // Footer instructions
  ctx.fillStyle = '#374151';
  ctx.font = '24px Arial, sans-serif';
  ctx.fillText('Show this QR code to any department tablet', W / 2, startY + actualBox + 62);
  ctx.fillText('to record a department switch in 2 seconds.', W / 2, startY + actualBox + 96);

  const a = document.createElement('a');
  a.href = canvas.toDataURL('image/png');
  a.download = `hollandia-badge-${badge.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`;
  a.click();
}

export function EmployeeBadgeModal({ badge, onClose }: { badge: EmployeeBadgeInfo; onClose: () => void }) {
  const svg = useMemo(() => qrSvgString(badge.badgeCode, 280), [badge.badgeCode]);
  return (
    <div className="fixed inset-0 z-[70] bg-black/75 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl w-full max-w-sm overflow-hidden shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="bg-brand-800 text-white px-5 py-4 flex items-center justify-between">
          <div>
            <p className="text-[11px] uppercase tracking-wider text-brand-200 font-semibold">Hollandia Greenhouses</p>
            <p className="text-lg font-bold">My Employee Badge</p>
          </div>
          <button type="button" onClick={onClose} className="text-brand-200 hover:text-white p-1" aria-label="Close badge">
            <X size={20} />
          </button>
        </div>
        <div className="p-6 text-center space-y-4">
          <div className="flex items-center justify-center gap-3">
            {badge.photo ? (
              <img src={badge.photo} alt="" className="w-12 h-12 rounded-full object-cover border-2 border-brand-200 shrink-0" />
            ) : (
              <div className="w-12 h-12 rounded-full bg-brand-100 text-brand-700 flex items-center justify-center shrink-0">
                <User size={22} />
              </div>
            )}
            <div className="text-left min-w-0">
              <p className="font-bold text-gray-900 text-base truncate">{badge.name}</p>
              <p className="text-xs text-gray-500">
                {badge.employeeNumber ? `#${badge.employeeNumber} · ` : ''}{badge.departmentLabel}
              </p>
            </div>
          </div>

          <div
            className="inline-block p-3 rounded-2xl border-4 border-brand-700 bg-white"
            dangerouslySetInnerHTML={{ __html: svg }}
          />

          <p className="text-xs text-gray-600">
            Hold this QR code up to any department kiosk tablet camera to record your switch automatically.
          </p>

          <button
            type="button"
            onClick={() => downloadBadgePng(badge)}
            className="btn-secondary w-full justify-center text-xs"
          >
            <Download size={14} /> Save Badge Image to Phone (Photos / Lock Screen)
          </button>
        </div>
      </div>
    </div>
  );
}

/** Digital Employee Badge QR card shown inside My Profile. */
export default function EmployeeBadgeCard() {
  const [badge, setBadge] = useState<EmployeeBadgeInfo | null>(null);
  const [fullScreen, setFullScreen] = useState(false);

  useEffect(() => {
    let stop = false;
    labourApi.myBadge().then(b => { if (!stop) setBadge(b); }).catch(() => {});
    return () => { stop = true; };
  }, []);

  const svg = useMemo(() => (badge ? qrSvgString(badge.badgeCode, 150) : ''), [badge]);

  if (!badge) return null;

  return (
    <div className="card p-5 space-y-3 border-t-4 border-t-brand-600">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-bold text-gray-900 text-base flex items-center gap-2">
            <QrCode size={18} className="text-brand-600" /> My Employee Badge QR
          </h2>
          <p className="text-xs text-gray-500">
            Scan this code at any department tablet kiosk to record when you switch departments.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-primary !py-1.5 text-xs" onClick={() => setFullScreen(true)}>
            <Maximize2 size={13} /> Full-Screen QR
          </button>
          <button type="button" className="btn-secondary !py-1.5 text-xs" onClick={() => downloadBadgePng(badge)}>
            <Download size={13} /> Save Image
          </button>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row items-center gap-4 pt-1">
        <button
          type="button"
          onClick={() => setFullScreen(true)}
          className="p-2 rounded-xl border-2 border-brand-200 bg-white hover:border-brand-500 transition-colors shrink-0"
          title="Tap for full-screen bright QR code"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
        <div className="text-center sm:text-left space-y-1">
          <p className="font-bold text-gray-900">{badge.name}</p>
          <p className="text-xs text-gray-600">
            {badge.employeeNumber ? `Employee #${badge.employeeNumber} · ` : ''}{badge.departmentLabel}
          </p>
          <p className="text-[11px] text-gray-500 pt-1">
            Tip: Tap <strong>Save Image</strong> to keep your badge in your phone&apos;s Photos or Lock Screen for 2-second scanning without even opening the app.
          </p>
        </div>
      </div>

      {fullScreen && <EmployeeBadgeModal badge={badge} onClose={() => setFullScreen(false)} />}
    </div>
  );
}
