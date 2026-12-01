'use client';
import { useEffect, useState } from 'react';

/** One shared listener for the browser's "install this app" offer. It fires once per page load, so the banner AND the Settings card must share it. */
interface BIPEvent extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }
let deferred: BIPEvent | null = null;
let installed = false;
const subs = new Set<() => void>();
const notify = () => subs.forEach((f) => f());
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e as BIPEvent; notify(); });
  window.addEventListener('appinstalled', () => { deferred = null; installed = true; notify(); });
}

export interface InstallState { standalone: boolean; ios: boolean; canPrompt: boolean; ready: boolean; prompt: () => Promise<void> }

export function useInstall(): InstallState {
  const [, bump] = useState(0);
  const [env, setEnv] = useState({ standalone: false, ios: false, ready: false });
  useEffect(() => {
    const standalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
    setEnv({ standalone, ios: /iphone|ipad|ipod/i.test(navigator.userAgent), ready: true });
    const f = () => bump((n) => n + 1);
    subs.add(f);
    return () => { subs.delete(f); };
  }, []);
  return {
    ...env, standalone: env.standalone || installed, canPrompt: !!deferred,
    prompt: async () => { const d = deferred; if (!d) return; deferred = null; await d.prompt(); await d.userChoice.catch(() => undefined); notify(); },
  };
}
