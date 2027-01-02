'use client';
import { useRef, useState } from 'react';

/**
 * The website video (VSL). Plays silently with burned-in captions, like a feed; one tap turns the sound on and starts it from the
 * beginning, so the visitor hears the whole story. Small file + poster so the page still opens fast on phone data.
 */
export function VslPlayer({ src, poster, label }: { src: string; poster: string; label: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [sound, setSound] = useState(false);
  const turnOnSound = () => {
    const v = ref.current;
    if (!v) return;
    v.muted = false; v.loop = false; v.currentTime = 0; void v.play();
    setSound(true);
  };
  return (
    <div className="relative">
      <video ref={ref} src={src} poster={poster} autoPlay loop muted playsInline preload="metadata" width={540} height={960}
        controls={sound} aria-label={label} className="block h-auto w-full" />
      {!sound && (
        <button type="button" onClick={turnOnSound}
          className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-black/70 px-4 py-2 text-sm font-bold text-white shadow-lg">
          🔊 Tap for sound
        </button>
      )}
    </div>
  );
}
