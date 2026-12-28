export type PlaybackStatus = 'idle' | 'playing' | 'paused' | 'stopped' | 'error';

export interface PlayerState {
  status: PlaybackStatus;
  mediaId: string | null;
  title: string | null;
  positionSec: number;
  durationSec: number;
  volume: number;
  errorMessage?: string;
}

export interface ProgressUpdate {
  mediaId: string;
  positionSec: number;
  durationSec: number;
  completed: boolean;
  updatedAt: string;
}
