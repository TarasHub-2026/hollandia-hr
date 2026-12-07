import React, { useState } from 'react';
import { ChevronDown } from 'lucide-react';

/** A Policy Rules section that folds away: only the heading shows until it is opened. */
export default function PolicySection({ icon, title, children, defaultOpen = false }: { icon: React.ReactNode; title: string; children: React.ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className='card overflow-hidden'>
      <button type='button' onClick={() => setOpen(o => !o)} aria-expanded={open}
        className={`w-full px-5 py-4 flex items-center gap-2 text-left hover:bg-gray-50 transition-colors ${open ? 'border-b border-gray-100' : ''}`}>
        <span className='text-brand-600'>{icon}</span>
        <span className='font-semibold text-gray-800 text-lg flex-1'>{title}</span>
        <ChevronDown size={18} className={`text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && <div className='px-5 py-4 overflow-x-auto'>{children}</div>}
    </div>
  );
}
