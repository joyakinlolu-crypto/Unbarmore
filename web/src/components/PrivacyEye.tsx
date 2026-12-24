'use client';
import { Eye, EyeOff } from 'lucide-react';
import { useEffect, useState } from 'react';

export const HIDE_KEY = 'unbarmore:hide-amounts';

/** Hide or show the amounts on this phone (customers and staff can see the screen at the counter). Remembered on this phone only. */
export default function PrivacyEye() {
  const [hidden, setHidden] = useState(false);
  useEffect(() => { const h = localStorage.getItem(HIDE_KEY) === '1'; setHidden(h); document.documentElement.classList.toggle('hide-amounts', h); }, []);
  const flip = () => { const h = !hidden; setHidden(h); document.documentElement.classList.toggle('hide-amounts', h); try { localStorage.setItem(HIDE_KEY, h ? '1' : '0'); } catch { /* private mode */ } };
  return (
    <button type="button" onClick={flip} aria-pressed={hidden} aria-label={hidden ? 'Show amounts' : 'Hide amounts'} title={hidden ? 'Show amounts' : 'Hide amounts'}
      className="grid h-9 w-9 place-items-center rounded-full text-blue-100 hover:bg-white/10">
      {hidden ? <EyeOff size={19} aria-hidden /> : <Eye size={19} aria-hidden />}
    </button>
  );
}
