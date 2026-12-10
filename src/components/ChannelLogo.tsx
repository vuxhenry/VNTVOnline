import { useState } from 'react';
import { Radio, Tv } from 'lucide-react';

interface ChannelLogoProps {
  src?: string;
  title: string;
  category?: string;
  size?: 'sm' | 'md' | 'lg';
}

export function ChannelLogo({ src, title, category, size = 'md' }: ChannelLogoProps) {
  const [failed, setFailed] = useState(false);

  const sizeClass =
    size === 'sm'
      ? 'w-10 h-7 rounded-md'
      : size === 'lg'
        ? 'w-16 h-11 rounded-xl'
        : 'w-12 h-8 rounded-lg';

  const initials = title
    .replace(/[^a-zA-Z0-9À-ỹ\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() || '')
    .join('');

  if (!src || failed) {
    const isRadio = category === 'Radio';
    return (
      <div
        className={`${sizeClass} shrink-0 flex items-center justify-center bg-gradient-to-br ${
          isRadio
            ? 'from-amber-500/25 to-orange-600/25 border-amber-500/30 text-amber-300'
            : 'from-rose-500/25 to-indigo-600/25 border-white/10 text-slate-200'
        } border font-bold text-xs tracking-tight select-none`}
      >
        {initials ? (
          <span>{initials}</span>
        ) : isRadio ? (
          <Radio className="w-4 h-4" />
        ) : (
          <Tv className="w-4 h-4" />
        )}
      </div>
    );
  }

  return (
    <div
      className={`${sizeClass} shrink-0 bg-white/95 p-0.5 flex items-center justify-center overflow-hidden border border-white/15 shadow-sm`}
    >
      <img
        src={src}
        alt={title}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="w-full h-full object-contain"
      />
    </div>
  );
}
