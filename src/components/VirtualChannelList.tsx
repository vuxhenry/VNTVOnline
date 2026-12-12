import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Tv } from 'lucide-react';
import type { Channel } from '../types';
import { getChannelEpg, type EpgStore } from '../utils/epgService';
import { ChannelCard } from './ChannelCard';

export interface VirtualChannelListHandle {
  focusIndex: (index: number, instant?: boolean) => void;
  getFocusedIndex: () => number;
  selectFocused: () => boolean;
  clearHighlight: () => void;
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
    const overscan = tvLite ? 10 : 6; // Large overscan on TV so virtual window re-slices only every ~6 keypresses!

    const containerRef = useRef<HTMLDivElement>(null);
    const tvTrackRef = useRef<HTMLDivElement>(null);
    const tvCursorRef = useRef<HTMLDivElement>(null);
    const tvRowMapRef = useRef<Map<number, HTMLDivElement>>(new Map());

    const [viewportHeight, setViewportHeight] = useState(600);
    const viewportHeightRef = useRef(600);
    const [windowStart, setWindowStart] = useState(0);
    const windowStartRef = useRef(0);
    const tvScrollYRef = useRef(0);
    const scrollRafRef = useRef<number | null>(null);
    const pendingFocusIdxRef = useRef<number | null>(null);
    const focusedIndexRef = useRef<number>(-1);
    const tvPrevSelectedIdxRef = useRef<number>(-1);

    const activeSet = useMemo(() => new Set(activeIds), [activeIds]);
    const favoriteSet = useMemo(() => new Set(favorites), [favorites]);

    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      const updateHeight = () => {
        const h = el.clientHeight || 600;
        viewportHeightRef.current = h;
        setViewportHeight(h);
      };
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
      (nextScrollTop: number, force = false) => {
        const viewRows = Math.ceil((viewportHeightRef.current || 600) / rowHeight);
        const visibleTopRow = Math.floor(nextScrollTop / rowHeight);
        const visibleBottomRow = visibleTopRow + viewRows;
        const curStart = windowStartRef.current;
        const curEnd = curStart + viewRows + overscan * 2;

        // Chunked re-slicing on TV: only re-render React list when within 3 rows of mounted buffer edge!
        if (tvLite && !force) {
          const margin = 3;
          const nearTop = visibleTopRow < curStart + margin && curStart > 0;
          const nearBottom = visibleBottomRow > curEnd - margin && curEnd < channels.length;
          if (!nearTop && !nearBottom) {
            return;
          }
        }

        const nextStart = Math.max(0, visibleTopRow - overscan);
        if (nextStart !== windowStartRef.current) {
          windowStartRef.current = nextStart;
          setWindowStart(nextStart);
        }
      },
      [rowHeight, overscan, tvLite, channels.length]
    );

    // Directly update the GPU-composited cursor & track transforms with ZERO DOM focus or React re-render!
    const applyTvVisualCursor = useCallback(
      (index: number, instant = false) => {
        if (!tvLite) return;
        const prevIdx = tvPrevSelectedIdxRef.current;
        if (prevIdx !== index) {
          const prevEl = tvRowMapRef.current.get(prevIdx)?.querySelector<HTMLElement>('[data-channel-item="true"]');
          if (prevEl) prevEl.setAttribute('data-tv-selected', 'false');
          const nextEl = tvRowMapRef.current.get(index)?.querySelector<HTMLElement>('[data-channel-item="true"]');
          if (nextEl) nextEl.setAttribute('data-tv-selected', 'true');
          tvPrevSelectedIdxRef.current = index;
        }

        const viewH = Math.max(rowHeight * 2, (viewportHeightRef.current || 600) - 20);
        const maxScroll = Math.max(0, channels.length * rowHeight - viewH);
        const itemTop = index * rowHeight;
        const itemBottom = itemTop + rowHeight;
        let nextScrollY = tvScrollYRef.current;

        if (instant) {
          // Center target channel cleanly on initial drawer open
          nextScrollY = Math.max(0, Math.min(maxScroll, itemTop - Math.floor((viewH - rowHeight) / 2)));
        } else {
          // Keep 2 rows of comfortable lookahead while stepping up/down
          const pad = rowHeight * 2;
          if (itemTop < nextScrollY + pad) {
            nextScrollY = Math.max(0, itemTop - pad);
          } else if (itemBottom > nextScrollY + viewH - pad) {
            nextScrollY = Math.min(maxScroll, itemBottom - viewH + pad);
          }
        }

        tvScrollYRef.current = nextScrollY;

        const track = tvTrackRef.current;
        if (track) {
          if (instant) {
            track.classList.remove('tv-gpu-glide');
            track.classList.add('tv-gpu-instant');
          } else {
            track.classList.remove('tv-gpu-instant');
            track.classList.add('tv-gpu-glide');
          }
          track.style.transform = `translate3d(0, ${-nextScrollY}px, 0)`;
        }

        const cursor = tvCursorRef.current;
        if (cursor) {
          if (instant) {
            cursor.classList.remove('tv-gpu-glide-fast');
            cursor.classList.add('tv-gpu-instant');
          } else {
            cursor.classList.remove('tv-gpu-instant');
            cursor.classList.add('tv-gpu-glide-fast');
          }
          cursor.style.opacity = index >= 0 ? '1' : '0';
          cursor.style.transform = `translate3d(0, ${Math.max(0, itemTop)}px, 0)`;
        }

        syncWindowFromScroll(nextScrollY, instant);
      },
      [tvLite, rowHeight, channels.length, syncWindowFromScroll]
    );

    // Keep TV scroll/cursor clamped when filtered channel list changes (e.g. search)
    useEffect(() => {
      if (!tvLite) return;
      if (channels.length === 0) {
        focusedIndexRef.current = -1;
        tvScrollYRef.current = 0;
        return;
      }
      if (focusedIndexRef.current >= channels.length) {
        focusedIndexRef.current = channels.length - 1;
        applyTvVisualCursor(focusedIndexRef.current, true);
      } else if (focusedIndexRef.current >= 0) {
        applyTvVisualCursor(focusedIndexRef.current, true);
      }
    }, [tvLite, channels.length, applyTvVisualCursor]);

    const handleScroll = useCallback(() => {
      if (tvLite) return;
      if (scrollRafRef.current !== null) return;
      scrollRafRef.current = window.requestAnimationFrame(() => {
        scrollRafRef.current = null;
        const el = containerRef.current;
        if (el) syncWindowFromScroll(el.scrollTop);
      });
    }, [tvLite, syncWindowFromScroll]);

    const totalHeight = channels.length * rowHeight;
    const startIdx = Math.min(windowStart, Math.max(0, channels.length - 1));
    const visibleCount = Math.ceil(viewportHeight / rowHeight) + overscan * 2;
    const endIdx = Math.min(channels.length, startIdx + visibleCount);
    const visibleSlice = channels.slice(startIdx, endIdx);

    // Sync non-TV focus after virtual slice updates
    useEffect(() => {
      if (tvLite) {
        // Ensure newly mounted row gets selected text highlight if it matches focusedIndexRef
        const curIdx = focusedIndexRef.current;
        if (curIdx >= 0) {
          const el = tvRowMapRef.current.get(curIdx)?.querySelector<HTMLElement>('[data-channel-item="true"]');
          if (el) el.setAttribute('data-tv-selected', 'true');
        }
        return;
      }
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
    }, [tvLite, startIdx, endIdx, channels]);

    useImperativeHandle(
      ref,
      () => ({
        focusIndex(index: number, instant = false) {
          if (channels.length === 0) return;
          const clamped = Math.max(0, Math.min(channels.length - 1, index));
          focusedIndexRef.current = clamped;

          if (tvLite) {
            // Release stray DOM focus from header/toolbar buttons so pressing OK always selects the highlighted channel
            const activeEl = document.activeElement as HTMLElement | null;
            if (activeEl && activeEl !== document.body && activeEl.tagName !== 'INPUT' && activeEl.tagName !== 'TEXTAREA') {
              activeEl.blur();
            }
            applyTvVisualCursor(clamped, instant);
            return;
          }

          const el = containerRef.current;
          if (!el) return;
          const itemTop = clamped * rowHeight;
          const itemBottom = itemTop + rowHeight;
          const curScroll = el.scrollTop;
          const viewH = el.clientHeight || viewportHeight;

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
          if (tvLite) {
            return focusedIndexRef.current >= 0 && focusedIndexRef.current < channels.length
              ? focusedIndexRef.current
              : -1;
          }
          const active = document.activeElement as HTMLElement | null;
          if (!active || !containerRef.current?.contains(active)) return -1;
          if (focusedIndexRef.current >= 0 && focusedIndexRef.current < channels.length) {
            return focusedIndexRef.current;
          }
          const wrapper = active.closest<HTMLElement>('[data-vindex]');
          if (!wrapper) return -1;
          const idx = Number(wrapper.dataset.vindex);
          return Number.isNaN(idx) ? -1 : idx;
        },
        selectFocused() {
          const idx = focusedIndexRef.current;
          if (idx >= 0 && idx < channels.length) {
            onSelect(channels[idx]);
            return true;
          }
          return false;
        },
        clearHighlight() {
          if (!tvLite) return;
          const prevIdx = tvPrevSelectedIdxRef.current;
          if (prevIdx >= 0) {
            const prevEl = tvRowMapRef.current.get(prevIdx)?.querySelector<HTMLElement>('[data-channel-item="true"]');
            if (prevEl) prevEl.setAttribute('data-tv-selected', 'false');
          }
          tvPrevSelectedIdxRef.current = -1;
          focusedIndexRef.current = -1;
          if (tvCursorRef.current) {
            tvCursorRef.current.style.opacity = '0';
          }
        }
      }),
      [tvLite, channels, rowHeight, viewportHeight, syncWindowFromScroll, applyTvVisualCursor, onSelect]
    );

    if (channels.length === 0) {
      return (
        <div className="flex-1 flex flex-col items-center justify-center text-center p-6 text-slate-400">
          <Tv className="w-10 h-10 text-slate-600 mb-2" />
          <p className="text-sm font-semibold text-slate-300">Không tìm thấy kênh phù hợp</p>
        </div>
      );
    }

    // === ULTRA-SMOOTH TV MODE: GPU translate3d track + GPU gliding cursor bar (0 DOM focus, 0 layout thrashing) ===
    if (tvLite) {
      return (
        <div
          ref={containerRef}
          className="tv-lite-list flex-1 min-h-0 overflow-hidden p-2.5 relative"
        >
          <div
            ref={tvTrackRef}
            className="tv-gpu-glide relative"
            style={{
              height: `${totalHeight}px`,
              transform: `translate3d(0, ${-tvScrollYRef.current}px, 0)`
            }}
          >
            {/* Single GPU-composited selection bar gliding smoothly behind the highlighted row */}
            <div
              ref={tvCursorRef}
              aria-hidden="true"
              className="tv-gpu-glide-fast pointer-events-none absolute top-0 left-0 right-0 rounded-lg bg-rose-600 border border-rose-300/90"
              style={{
                height: `${rowHeight - rowGap}px`,
                opacity: focusedIndexRef.current >= 0 ? 1 : 0,
                transform: `translate3d(0, ${Math.max(0, focusedIndexRef.current) * rowHeight}px, 0)`
              }}
            />

            {visibleSlice.map((ch, offset) => {
              const actualIndex = startIdx + offset;
              return (
                <div
                  key={ch.id}
                  data-vindex={actualIndex}
                  ref={(node) => {
                    if (node) tvRowMapRef.current.set(actualIndex, node);
                    else tvRowMapRef.current.delete(actualIndex);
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
                    epg={null}
                    isActive={activeSet.has(ch.id)}
                    isFavorite={favoriteSet.has(ch.id)}
                    tvLite
                    isTvSelected={actualIndex === focusedIndexRef.current}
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

    // === DESKTOP / TABLET / PHONE MODE ===
    return (
      <div
        ref={containerRef}
        onScroll={handleScroll}
        className="flex-1 min-h-0 overflow-y-auto thin-scroll p-2.5"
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
                  epg={!epgStore ? null : getChannelEpg(epgStore, ch, nowMs)}
                  isActive={activeSet.has(ch.id)}
                  isFavorite={favoriteSet.has(ch.id)}
                  tvLite={false}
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
