export interface DeviceInfo {
  deviceId: string;
  name: string;
  pairingCode: string;
  registeredAt: string;
}

export interface PairingRequest {
  pairingCode: string;
  remoteLabel?: string;
}

export interface PairingSession {
  sessionToken: string;
  deviceId: string;
  deviceName: string;
  pairedAt: string;
}
