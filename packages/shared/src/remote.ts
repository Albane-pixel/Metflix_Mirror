export type RemoteCommandType =
  | 'NAV_UP'
  | 'NAV_DOWN'
  | 'NAV_LEFT'
  | 'NAV_RIGHT'
  | 'SELECT'
  | 'BACK'
  | 'PLAY_PAUSE'
  | 'SEEK_FORWARD'
  | 'SEEK_BACKWARD'
  | 'VOLUME_UP'
  | 'VOLUME_DOWN';

export interface RemoteCommandPayload {
  sessionToken: string;
  command: RemoteCommandType;
  value?: number;
}
