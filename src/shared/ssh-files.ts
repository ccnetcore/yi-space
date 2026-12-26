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
    | 'drag';
  destination?: string;
  text?: string;
  revision?: string;
  listingId?: string;
  paths?: string[];
  directory?: boolean;
}

export interface SshFileResult {
  notice?: string;
  install?: string;
}
