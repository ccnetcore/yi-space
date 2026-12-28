export interface SshMonitorSystem {
  osName: string;
  osVersion: string;
  osId?: string;
  kernel?: string;
  hostname?: string;
  arch?: string;
  timezone: string;
  uptimeSeconds: number;
}

export interface SshMonitorCpuCore {
  id: number;
  total: number;
  user: number;
  system: number;
  iowait: number;
}

export interface SshMonitorCpu {
  total: number;
  user: number;
  system: number;
  cores: SshMonitorCpuCore[];
  loadAvg?: [number, number, number];
}

export interface SshMonitorMemory {
  total: number;
  used: number;
  cached: number;
  free: number;
  available: number;
  swapTotal?: number;
  swapUsed?: number;
}

export interface SshMonitorNetwork {
  rxRate: number;
  txRate: number;
  rxTotal: number;
  txTotal: number;
  interfaces: string[];
}

export interface SshMonitorDisk {
  device: string;
  mount: string;
  fsType: string;
  total: number;
  used: number;
  available: number;
  usePercent: number;
  readRate: number;
  writeRate: number;
}

export interface SshMonitorSnapshot {
  terminalId: string;
  timestamp: number;
  status: 'connecting' | 'connected' | 'error' | 'offline';
  error?: string;
  system?: SshMonitorSystem;
  cpu?: SshMonitorCpu;
  memory?: SshMonitorMemory;
  network?: SshMonitorNetwork;
  disks?: SshMonitorDisk[];
}