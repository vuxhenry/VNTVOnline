import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Tv } from 'lucide-react';
import type { Channel } from '../types';
import { getChannelEpg, type EpgStore } from '../utils/epgService';
import { ChannelCard } from './ChannelCard';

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
  tvLite?: boolean;
  onSelect: (channel: Channel) => void;
  onToggleFavorite: (channelId: string) => void;
}

export const VirtualChannelList = forwardRef<VirtualChannelListHandle, VirtualChannelListProps>(
  function VirtualChannelList(
    { channels, activeIds, favorites, epgStore, nowMs, tvLite = false, onSelect, onToggleFavorite },
    ref
  ) {
    const rowHeight = tvLite ? 48 : 70; // TV: 44px compact row + 4px gap; Desktop/Mobile: 64px card + 6px gap
    const rowGap = tvLite ? 4 : 6;
    const overscan = tvLite ? 3 : 6;

    const containerRef = useRef<HTMLDivElement>(null);
    const [viewportHeight, setViewportHeight] = useState(600);
    const [windowStart, setWindowStart] = useState(0);
    const windowStartRef = useRef(0);
    const scrollRafRef = useRef<number | null>(null);
    const pendingFocusIdxRef = useRef<number | null>(null);
    const focusedIndexRef = useRef<number>(-1);

    const activeSet = useMemo(() => new Set(activeIds), [activeIds]);
    const favoriteSet = useMemo(() => new Set(favorites), [favorites]);

    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      const updateHeight = () => setViewportHeight(el.clientHeight || 600);
      updateHeight();
      const ro = new ResizeObserver(updateHeight);
      ro.observe(el);
      return () => ro.disconnect();
    }, []);

    useEffect(() => {
      return () => {
        if (scrollRafRef.current !== null) {
          window.cancelAnimationFrame(scrollRafRef.current);
        }
      };
    }, []);

    const syncWindowFromScroll = useCallback(
      (nextScrollTop: number) => {
        const nextStart = Math.max(0, Math.floor(nextScrollTop / rowHeight) - overscan);
        if (nextStart !== windowStartRef.current) {
          windowStartRef.current = nextStart;
          setWindowStart(nextStart);
        }
      },
      [rowHeight, overscan]
    );

    const handleScroll = useCallback(() => {
      if (scrollRafRef.current !== null) return;
      scrollRafRef.current = window.requestAnimationFrame(() => {
        scrollRafRef.current = null;
        const el = containerRef.current;
        if (el) syncWindowFromScroll(el.scrollTop);
      });
    }, [syncWindowFromScroll]);

    const totalHeight = channels.length * rowHeight;
    const startIdx = Math.min(windowStart, Math.max(0, channels.length - 1));
    const visibleCount = Math.ceil(viewportHeight / rowHeight) + overscan * 2;
    const endIdx = Math.min(channels.length, startIdx + visibleCount);
    const visibleSlice = channels.slice(startIdx, endIdx);

    useEffect(() => {
      const targetIdx = pendingFocusIdxRef.current;
      if (targetIdx === null) return;
      const el = containerRef.current?.querySelector<HTMLElement>(
        `[data-vindex="${targetIdx}"] [data-channel-item="true"]`
      );
      if (el) {
        pendingFocusIdxRef.current = null;
        focusedIndexRef.current = targetIdx;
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
          focusedIndexRef.current = clamped;

          const itemTop = clamped * rowHeight;
          const itemBottom = itemTop + rowHeight;
          const curScroll = el.scrollTop;
          const viewH = el.clientHeight || viewportHeight;

          // Only scroll when moving outside the visible band (0 React re-renders while moving inside the screen!)
          let nextScroll = curScroll;
          if (itemTop < curScroll + rowHeight) {
            nextScroll = Math.max(0, itemTop - rowHeight);
          } else if (itemBottom > curScroll + viewH - rowHeight) {
            nextScroll = Math.max(0, itemBottom - viewH + rowHeight);
          }

          if (nextScroll !== curScroll) {
            el.scrollTop = nextScroll;
            syncWindowFromScroll(nextScroll);
          }

          const node = el.querySelector<HTMLElement>(
            `[data-vindex="${clamped}"] [data-channel-item="true"]`
          );
          if (node) {
            pendingFocusIdxRef.current = null;
            node.focus({ preventScroll: true });
          } else {
            pendingFocusIdxRef.current = clamped;
          }
        },
        getFocusedIndex() {
          const active = document.activeElement as HTMLElement | null;
          if (!active || !containerRef.current?.contains(active)) return -1;
          if (focusedIndexRef.current >= 0 && focusedIndexRef.current < channels.length) {
            return focusedIndexRef.current;
          }
          const wrapper = active.closest<HTMLElement>('[data-vindex]');
          if (!wrapper) return -1;
          const idx = Number(wrapper.dataset.vindex);
          return Number.isNaN(idx) ? -1 : idx;
        }
      }),
      [channels.length, rowHeight, viewportHeight, syncWindowFromScroll]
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
        onScroll={handleScroll}
        className={`flex-1 min-h-0 overflow-y-auto thin-scroll p-2.5 ${tvLite ? 'tv-lite-list' : ''}`}
      >
        <div style={{ height: `${totalHeight}px`, position: 'relative' }}>
          {visibleSlice.map((ch, offset) => {
            const actualIndex = startIdx + offset;
            return (
              <div
                key={ch.id}
                data-vindex={actualIndex}
                onFocus={() => {
                  focusedIndexRef.current = actualIndex;
                }}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  right: 0,
                  height: `${rowHeight}px`,
                  paddingBottom: `${rowGap}px`,
                  transform: `translate3d(0, ${actualIndex * rowHeight}px, 0)`,
                  contain: 'layout style paint'
                }}
              >
                <ChannelCard
                  channel={ch}
                  epg={tvLite || !epgStore ? null : getChannelEpg(epgStore, ch, nowMs)}
                  isActive={activeSet.has(ch.id)}
                  isFavorite={favoriteSet.has(ch.id)}
                  tvLite={tvLite}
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
