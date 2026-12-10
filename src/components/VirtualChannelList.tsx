import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Tv } from 'lucide-react';
import type { Channel } from '../types';
import { getChannelEpg, type EpgStore } from '../utils/epgService';
import { ChannelCard } from './ChannelCard';

const ROW_HEIGHT = 70; // 64px card + 6px vertical gap
const OVERSCAN = 6;

export interface VirtualChannelListHandle {
  focusIndex: (index: number) => void;
  getFocusedIndex: () => number;
}

interface VirtualChannelListProps {
  channels: Channel[];
  activeIds: string[];
  favorites: string[];
  epgStore: EpgStore | null;
  nowMs: number;
  onSelect: (channel: Channel) => void;
  onToggleFavorite: (channelId: string) => void;
}

export const VirtualChannelList = forwardRef<VirtualChannelListHandle, VirtualChannelListProps>(
  function VirtualChannelList({ channels, activeIds, favorites, epgStore, nowMs, onSelect, onToggleFavorite }, ref) {
    const containerRef = useRef<HTMLDivElement>(null);
    const [scrollTop, setScrollTop] = useState(0);
    const [viewportHeight, setViewportHeight] = useState(600);
    const pendingFocusIdxRef = useRef<number | null>(null);

    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      const updateHeight = () => setViewportHeight(el.clientHeight || 600);
      updateHeight();
      const ro = new ResizeObserver(updateHeight);
      ro.observe(el);
      return () => ro.disconnect();
    }, []);

    const totalHeight = channels.length * ROW_HEIGHT;
    const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
    const visibleCount = Math.ceil(viewportHeight / ROW_HEIGHT) + OVERSCAN * 2;
    const endIdx = Math.min(channels.length, startIdx + visibleCount);
    const visibleSlice = channels.slice(startIdx, endIdx);

    useEffect(() => {
      const targetIdx = pendingFocusIdxRef.current;
      if (targetIdx === null) return;
      const el = containerRef.current?.querySelector<HTMLElement>(`[data-vindex="${targetIdx}"] [data-channel-item="true"]`);
      if (el) {
        pendingFocusIdxRef.current = null;
        el.focus({ preventScroll: true });
      }
    }, [startIdx, endIdx, channels]);

    useImperativeHandle(
      ref,
      () => ({
        focusIndex(index: number) {
          const el = containerRef.current;
          if (!el || channels.length === 0) return;
          const clamped = Math.max(0, Math.min(channels.length - 1, index));
          const itemTop = clamped * ROW_HEIGHT;
          const itemBottom = itemTop + ROW_HEIGHT;

          if (itemTop < el.scrollTop) {
            el.scrollTop = Math.max(0, itemTop - ROW_HEIGHT);
            setScrollTop(el.scrollTop);
          } else if (itemBottom > el.scrollTop + el.clientHeight) {
            el.scrollTop = Math.max(0, itemBottom - el.clientHeight + ROW_HEIGHT);
            setScrollTop(el.scrollTop);
          }

          const node = el.querySelector<HTMLElement>(`[data-vindex="${clamped}"] [data-channel-item="true"]`);
          if (node) {
            pendingFocusIdxRef.current = null;
            node.focus({ preventScroll: true });
          } else {
            pendingFocusIdxRef.current = clamped;
          }
        },
        getFocusedIndex() {
          const active = document.activeElement as HTMLElement | null;
          const wrapper = active?.closest<HTMLElement>('[data-vindex]');
          if (!wrapper) return -1;
          const idx = Number(wrapper.dataset.vindex);
          return Number.isNaN(idx) ? -1 : idx;
        }
      }),
      [channels.length]
    );

    if (channels.length === 0) {
      return (
        <div className="flex-1 flex flex-col items-center justify-center text-center p-6 text-slate-400">
          <Tv className="w-10 h-10 text-slate-600 mb-2" />
          <p className="text-sm font-semibold text-slate-300">Không tìm thấy kênh phù hợp</p>
        </div>
      );
    }

    return (
      <div
        ref={containerRef}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        className="flex-1 min-h-0 overflow-y-auto thin-scroll p-2.5"
      >
        <div style={{ height: `${totalHeight}px`, position: 'relative' }}>
          {visibleSlice.map((ch, offset) => {
            const actualIndex = startIdx + offset;
            return (
              <div
                key={ch.id}
                data-vindex={actualIndex}
                style={{
                  position: 'absolute',
                  top: `${actualIndex * ROW_HEIGHT}px`,
                  left: 0,
                  right: 0,
                  height: `${ROW_HEIGHT}px`,
                  paddingBottom: '6px'
                }}
              >
                <ChannelCard
                  channel={ch}
                  epg={getChannelEpg(epgStore, ch, nowMs)}
                  isActive={activeIds.includes(ch.id)}
                  isFavorite={favorites.includes(ch.id)}
                  onSelect={onSelect}
                  onToggleFavorite={onToggleFavorite}
                />
              </div>
            );
          })}
        </div>
      </div>
    );
  }
);
