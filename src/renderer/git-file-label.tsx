import type { GitFile } from '../shared/workbench';
import { WorkspaceFileIcon } from './workspace-file-icon';

type FilePath = Pick<GitFile, 'path' | 'originalPath'>;

export function gitFileTitle({ path, originalPath }: FilePath) {
  return originalPath ? `${originalPath} → ${path}` : path;
}

export function GitFileLabel({ file, status }: { file: FilePath; status?: string }) {
  const { path, originalPath } = file;
  const separator = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  const name = path.slice(separator + 1);
  const directory = separator < 0 ? '' : path.slice(0, separator);
  return (
    <span className="git-file-label" data-status={status}>
      {status && <b>{status}</b>}
      <WorkspaceFileIcon entry={{ name, directory: false }} />
      <span className="git-file-basename">{name}</span>
      {(directory || originalPath) && (
        <span className="git-file-directory">
          {directory}
          {originalPath && ` ← ${originalPath}`}
        </span>
      )}
    </span>
  );
}
