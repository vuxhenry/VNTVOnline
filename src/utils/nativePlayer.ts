import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { AspectRatioMode, AudioTrackOption, SubtitleTrackOption, VideoQualityLevel } from '../types';

export interface NativePlayerPlugin {
  isAvailable(): Promise<{ available: boolean }>;
  play(options: {
    url: string;
    type: string;
    clearKeys?: Record<string, string>;
    headers?: Record<string, string>;
    volume?: number;
    aspectMode?: AspectRatioMode;
  }): Promise<void>;
  stop(): Promise<void>;
  setPaused(options: { paused: boolean }): Promise<void>;
  setVolume(options: { volume: number }): Promise<void>;
  setQuality(options: { height: number }): Promise<void>;
  setAspectRatio(options: { mode: AspectRatioMode }): Promise<void>;
  setAudioTrack(options: { id: string }): Promise<void>;
  setSubtitleTrack(options: { id: string }): Promise<void>;
  getQualities(): Promise<{ qualities: VideoQualityLevel[] }>;
  addListener(
    eventName: 'playerState',
    listenerFunc: (data: { state: 'loading' | 'playing' | 'paused' | 'error'; message?: string }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'qualitiesChanged',
    listenerFunc: (data: { qualities: VideoQualityLevel[] }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'tracksChanged',
    listenerFunc: (data: { audioTracks: AudioTrackOption[]; subtitleTracks: SubtitleTrackOption[] }) => void
  ): Promise<PluginListenerHandle>;
}

export const NativePlayer = registerPlugin<NativePlayerPlugin>('NativePlayer');

// Shared ExoPlayer lifecycle coordinator so Dual-Screen WebView <video> players NEVER race against an active hardware MediaCodec
let nativeMaybeRunning = false;
let pendingNativeStop: Promise<void> | null = null;

export function markNativePlayerRunning(running: boolean): void {
  nativeMaybeRunning = running;
}

export function stopNativePlayerShared(): Promise<void> {
  if (!isNativeExoPlayerSupported()) return Promise.resolve();
  nativeMaybeRunning = false;
  if (!pendingNativeStop) {
    pendingNativeStop = NativePlayer.stop()
      .catch(() => {})
      .finally(() => {
        pendingNativeStop = null;
      });
  }
  return pendingNativeStop;
}

export function ensureNativePlayerStopped(): Promise<void> {
  if (!isNativeExoPlayerSupported()) return Promise.resolve();
  if (pendingNativeStop) return pendingNativeStop;
  if (nativeMaybeRunning) return stopNativePlayerShared();
  return Promise.resolve();
}

const NATIVE_EXO_PREF_KEY = 'vntvonline_use_exoplayer_v2';

export function isNativeExoPlayerSupported(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export function getPreferNativeExoPlayer(): boolean {
  if (!isNativeExoPlayerSupported()) return false;
  try {
    const val = localStorage.getItem(NATIVE_EXO_PREF_KEY);
    // Enabled by default on Android / Google TV for hardware 4K/HEVC decoding
    return val === null ? true : val === 'true';
  } catch {
    return true;
  }
}

export function setPreferNativeExoPlayer(enabled: boolean): void {
  try {
    localStorage.setItem(NATIVE_EXO_PREF_KEY, String(enabled));
  } catch {}
}
