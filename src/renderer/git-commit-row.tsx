import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { GitCommit, GitCommitFile } from '../shared/workbench';
import { GitFileLabel, gitFileTitle } from './git-file-label';

export function GitCommitRow({ repo, commit, open }: {
  repo: string;
  commit: GitCommit;
  open: (file: GitCommitFile) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [files, setFiles] = useState<GitCommitFile[]>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  async function toggle() {
    setExpanded(!expanded);
    if (expanded || files || loading) return;
    setError('');
    setLoading(true);
    try {
      setFiles(await window.yispace.call<GitCommitFile[]>('git.commitFiles', { id: repo, commit: commit.hash }));
    } catch (error) {
      setError(String(error));
    } finally {
      setLoading(false);
    }
  }
  return (
    <>
      <button className="history-row" title={commit.subject} aria-expanded={expanded} onClick={() => void toggle()}>
        {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        <span>
          <strong>{commit.subject}</strong>
          <small>{commit.short} · {commit.author} · {new Date(commit.date).toLocaleDateString()}</small>
        </span>
      </button>
      {expanded && (
        <div className="commit-files" role="group" aria-label={`${commit.short} 变更文件`}>
          {loading && <small role="status">正在读取变更文件…</small>}
          {error && <small role="alert">{error}，请收起后重试</small>}
          {files?.length === 0 && <small>此提交没有文件变更</small>}
          {files?.map(file => (
            <button key={file.path} title={gitFileTitle(file)} onClick={() => open(file)}>
              <GitFileLabel file={file} status={file.status} />
            </button>
          ))}
        </div>
      )}
    </>
  );
}
