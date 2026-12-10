import { useRef } from 'react';
import type React from 'react';

interface TouchGestureOptions {
  enabled: boolean;
  drawerOpen: boolean;
  onOpenDrawer: () => void;
  onCloseDrawer: () => void;
  onAdjustVolume: (delta: number) => void;
  onAdjustBrightness: (delta: number) => void;
}

/**
 * Natural Tablet & Phone touch gestures:
 * - Swipe from left edge (x < 44px) -> open Left Channel Drawer
 * - Swipe left when drawer is open -> close Left Channel Drawer
 * - Vertical drag on right half of screen -> adjust Volume
 * - Vertical drag on left half of screen -> adjust Brightness
 */
export function useTouchGestures({
  enabled,
  drawerOpen,
  onOpenDrawer,
  onCloseDrawer,
  onAdjustVolume,
  onAdjustBrightness
}: TouchGestureOptions) {
  const startRef = useRef<{
    x: number;
    y: number;
    lastY: number;
    mode: 'none' | 'edge-open' | 'drawer-close' | 'volume' | 'brightness';
    handled: boolean;
  } | null>(null);

  const onTouchStart = (e: React.TouchEvent) => {
    if (!enabled || e.touches.length !== 1) return;
    const t = e.touches[0];
    startRef.current = {
      x: t.clientX,
      y: t.clientY,
      lastY: t.clientY,
      mode: drawerOpen ? 'drawer-close' : t.clientX < 44 ? 'edge-open' : 'none',
      handled: false
    };
  };

  const onTouchMove = (e: React.TouchEvent) => {
    const s = startRef.current;
    if (!enabled || !s || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;

    if (s.mode === 'edge-open' && !s.handled && dx > 52 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      s.handled = true;
      onOpenDrawer();
      return;
    }

    if (s.mode === 'drawer-close' && !s.handled && dx < -64 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      s.handled = true;
      onCloseDrawer();
      return;
    }

    if (!drawerOpen && s.mode === 'none' && Math.abs(dy) > 24 && Math.abs(dy) > Math.abs(dx) * 1.5) {
      s.mode = s.x >= window.innerWidth * 0.5 ? 'volume' : 'brightness';
      s.lastY = t.clientY;
    }

    if (s.mode === 'volume' || s.mode === 'brightness') {
      const stepDy = s.lastY - t.clientY;
      if (Math.abs(stepDy) >= 16) {
        const delta = (stepDy / 220);
        if (s.mode === 'volume') onAdjustVolume(delta);
        else onAdjustBrightness(delta);
        s.lastY = t.clientY;
      }
    }
  };

  const onTouchEnd = () => {
    startRef.current = null;
  };

  return { onTouchStart, onTouchMove, onTouchEnd };
}
