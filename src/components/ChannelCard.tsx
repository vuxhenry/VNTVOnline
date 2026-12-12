import { memo } from 'react';
import { Star } from 'lucide-react';
import type { Channel, ChannelEpg } from '../types';
import { ChannelLogo } from './ChannelLogo';

interface ChannelCardProps {
  channel: Channel;
  epg?: ChannelEpg | null;
  isActive: boolean;
  isFavorite: boolean;
  tvLite?: boolean;
  onSelect: (channel: Channel) => void;
  onToggleFavorite: (channelId: string) => void;
}

function ChannelCardImpl({
  channel,
  epg,
  isActive,
  isFavorite,
  tvLite = false,
  onSelect,
  onToggleFavorite
}: ChannelCardProps) {
  // Ultra-lightweight TV row: no channel icon <img>, no EPG, no gradients/shadows/transitions for 60fps D-Pad scrolling
  if (tvLite) {
    return (
      <div
        role="button"
        tabIndex={0}
        data-channel-item="true"
        data-channel-id={channel.id}
        onClick={() => onSelect(channel)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect(channel);
          }
        }}
        className={`tv-focus flex items-center gap-3 px-3 h-[44px] rounded-lg cursor-pointer border ${
          isActive
            ? 'bg-rose-600/25 border-rose-500 text-white focus:bg-rose-600 focus:border-rose-300'
            : 'bg-[#121722] border-white/[0.06] text-slate-200 focus:bg-rose-600 focus:border-rose-300 focus:text-white'
        }`}
      >
        <span
          className={`w-8 text-right text-xs font-mono tabular-nums shrink-0 ${
            isActive ? 'text-rose-300 font-bold' : isFavorite ? 'text-amber-300 font-semibold' : 'text-slate-400'
          }`}
        >
          {String(channel.number).padStart(2, '0')}
        </span>

        <span className="min-w-0 flex-1 text-[15px] font-semibold truncate leading-none">
          {channel.title}
        </span>

        {isFavorite && (
          <span className="text-amber-400 text-xs shrink-0" aria-hidden="true">
            ★
          </span>
        )}
        {isActive && (
          <span className="w-2 h-2 rounded-full bg-rose-400 shrink-0" aria-label="Đang phát" />
        )}
      </div>
    );
  }

  return (
    <div
      role="button"
      tabIndex={0}
      data-channel-item="true"
      data-channel-id={channel.id}
      onClick={() => onSelect(channel)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(channel);
        }
      }}
      className={`tv-focus group relative flex items-center gap-3 px-3 h-[64px] rounded-xl cursor-pointer transition-all duration-150 border ${
        isActive
          ? 'bg-gradient-to-r from-rose-500/22 via-rose-500/10 to-transparent border-rose-500/55 shadow-lg shadow-rose-950/20'
          : isFavorite
            ? 'bg-amber-500/[0.04] hover:bg-amber-500/[0.09] border-amber-500/20 hover:border-amber-400/35'
            : 'bg-white/[0.025] hover:bg-white/[0.06] border-white/[0.05] hover:border-white/15'
      }`}
    >
      <span
        className={`w-7 text-right text-xs font-mono tabular-nums shrink-0 ${
          isActive ? 'text-rose-400 font-bold' : isFavorite ? 'text-amber-300 font-semibold' : 'text-slate-500 group-hover:text-slate-300'
        }`}
      >
        {String(channel.number).padStart(2, '0')}
      </span>

      <ChannelLogo src={channel.logo} title={channel.title} category={channel.category} size="md" />

      <div className="min-w-0 flex-1">
        <p
          className={`text-sm font-semibold truncate leading-snug ${
            isActive ? 'text-white' : 'text-slate-200 group-hover:text-white'
          }`}
        >
          {channel.title}
        </p>

        {epg?.current ? (
          <div className="mt-0.5 space-y-1">
            <p className="text-[11px] text-slate-400 truncate leading-none">{epg.current.title}</p>
            <div className="w-full h-1 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-rose-500 to-amber-400"
                style={{ width: `${epg.progressPct}%` }}
              />
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-1.5 mt-0.5 text-[11px] text-slate-400">
            <span className="truncate">{channel.category}</span>
            <span className="text-slate-600">•</span>
            <span className="shrink-0 text-slate-500">{channel.sources.length} nguồn</span>
          </div>
        )}
      </div>

      {isActive && (
        <div className="flex items-end gap-[2px] h-3.5 px-1 shrink-0" aria-label="Đang phát">
          <span className="w-[3px] h-full bg-rose-400 rounded-full eq-bar-1" />
          <span className="w-[3px] h-full bg-amber-400 rounded-full eq-bar-2" />
          <span className="w-[3px] h-full bg-rose-400 rounded-full eq-bar-3" />
        </div>
      )}

      <button
        type="button"
        tabIndex={-1}
        aria-label={isFavorite ? 'Bỏ yêu thích' : 'Ghim lên đầu danh sách'}
        onClick={(e) => {
          e.stopPropagation();
          onToggleFavorite(channel.id);
        }}
        className={`p-1.5 rounded-lg transition-colors shrink-0 ${
          isFavorite
            ? 'text-amber-400 hover:bg-amber-400/15'
            : 'text-slate-600 opacity-60 group-hover:opacity-100 hover:text-amber-300 hover:bg-white/10'
        }`}
      >
        <Star className="w-4 h-4" fill={isFavorite ? 'currentColor' : 'none'} />
      </button>
    </div>
  );
}

export const ChannelCard = memo(ChannelCardImpl, (prev, next) => {
  return (
    prev.channel === next.channel &&
    prev.isActive === next.isActive &&
    prev.isFavorite === next.isFavorite &&
    prev.tvLite === next.tvLite &&
    prev.epg?.current?.title === next.epg?.current?.title &&
    prev.epg?.progressPct === next.epg?.progressPct &&
    prev.onSelect === next.onSelect &&
    prev.onToggleFavorite === next.onToggleFavorite
  );
});
