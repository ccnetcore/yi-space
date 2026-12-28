export interface SshEntry {
  name: string;
  directory: boolean;
  link: boolean;
  size: number;
  modified: number;
}

export interface SshListing {
  path: string;
  entries: SshEntry[];
}

export interface SshText {
  text: string;
  revision: string;
}

export type SshFileType =
  | 'file'
  | 'directory'
  | 'symlink'
  | 'fifo'
  | 'socket'
  | 'block'
  | 'character'
  | 'other';

export interface SshFileStat {
  path: string;
  name: string;
  type: SshFileType;
  directory: boolean;
  link: boolean;
  linkTarget?: string;
  size: number;
  mode: number;
  permissions: string;
  octal: string;
  uid: number;
  gid: number;
  owner?: string;
  group?: string;
  atime: number;
  mtime: number;
  ctime?: number;
  inode?: number;
  links?: number;
}

export interface SshDirUsage {
  bytes: number;
  files: number;
  directories: number;
  truncated?: boolean;
}

export interface SshFileRequest {
  id: string;
  path: string;
  action:
    | 'list'
    | 'read'
    | 'write'
    | 'create'
    | 'mkdir'
    | 'rename'
    | 'copy'
    | 'delete'
    | 'compress'
    | 'extract'
    | 'upload'
    | 'download'
    | 'drag'
    | 'stat'
    | 'usage'
    | 'chmod';
  destination?: string;
  text?: string;
  revision?: string;
  listingId?: string;
  paths?: string[];
  directory?: boolean;
  mode?: number;
}

export interface SshFileResult {
  notice?: string;
  install?: string;
}