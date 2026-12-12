export type StreamType = 'hls' | 'dash' | 'audio' | 'vieon-api' | 'direct';

export interface StreamSource {
  label: string;
  url: string;
  type: StreamType;
  clearKeys?: Record<string, string>;
  headers?: Record<string, string>;
  apiBody?: string;
  needsProxy?: boolean;
  /** Pre-measured or probed maximum video height in pixels (e.g. 2160, 1080, 720, 540) */
  maxHeight?: number;
  /** Pre-measured or probed maximum stream bitrate in bits per second */
  maxBitrate?: number;
}

export interface Channel {
  number: number;
  id: string;
  title: string;
  tvgId: string;
  logo: string;
  category: string;
  sources: StreamSource[];
  isPrivate?: boolean;
}

export interface CustomPlaylist {
  id: string;
  name: string;
  url: string;
  isPrivate: boolean;
  channels: Channel[];
  updatedAt: string;
}

export interface CatalogData {
  generatedAt: string;
  remoteM3uUrl: string;
  remoteM3uUrls?: string[];
  remoteAdultM3uUrls?: string[];
  epgUrl: string;
  categories: string[];
  channels: Channel[];
}

export interface EpgProgram {
  title: string;
  startMs: number;
  stopMs: number;
}

export interface ChannelEpg {
  current?: EpgProgram;
  next?: EpgProgram;
  progressPct: number;
}

export interface VideoQualityLevel {
  id: string;
  label: string;
  height: number;
  bandwidth?: number;
}

export interface AudioTrackOption {
  id: string;
  label: string;
  language?: string;
  selected?: boolean;
}

export interface SubtitleTrackOption {
  id: string;
  label: string;
  language?: string;
  selected?: boolean;
}

export type AspectRatioMode = 'fit' | 'fill' | '16:9' | '4:3';
export type DualLayoutMode = 'split' | 'pip';
export type PipCorner = 'br' | 'bl' | 'tr' | 'tl';
export type PlayerStatus = 'idle' | 'resolving' | 'loading' | 'playing' | 'paused' | 'error';
