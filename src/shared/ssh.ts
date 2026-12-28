export const sshAvatars = ['server', 'cloud', 'database', 'box', 'globe', 'code'] as const;
export type SshAvatar = (typeof sshAvatars)[number];
export const defaultSshIdleMinutes = 30;
export const maxSshIdleMinutes = 10080;

export interface SshProfile {
  name: string;
  avatar: SshAvatar;
  host: string;
  port: number;
  username: string;
  identity: string;
  directory?: string;
}

export interface SshServer extends SshProfile {
  id: string;
}

export type SshEndpoint = Pick<SshProfile, 'host' | 'port'>;
export const pairingKey = 'id_yispace_ed25519';

export interface SshDiscovery {
  keys: string[];
  profiles: SshProfile[];
  knownHosts: SshEndpoint[];
  windows: boolean;
}

export function sshEndpoint(server: SshEndpoint) {
  const host = server.host.includes(':') ? '[' + server.host + ']' : server.host;
  return host + ':' + server.port;
}

export function sshAddress(server: Pick<SshProfile, 'username' | 'host' | 'port'>) {
  return server.username + '@' + sshEndpoint(server);
}

export const publicKeyOptions = [
  '-F',
  'none',
  '-o',
  'PreferredAuthentications=publickey',
  '-o',
  'IdentitiesOnly=yes',
  '-o',
  'PasswordAuthentication=no',
  '-o',
  'KbdInteractiveAuthentication=no',
  '-o',
  'ClearAllForwardings=yes',
  '-o',
  'ForwardAgent=no',
];
