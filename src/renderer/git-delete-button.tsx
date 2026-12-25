import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Trash2 } from 'lucide-react';
import { gitNewFileStatus, type GitFile } from '../shared/workbench';
import { ConfirmAction, IconButton } from './ui';

export function GitDeleteButton({ file, busy, onDelete }: {
  file: GitFile;
  busy: boolean;
  onDelete: (expectedStatus: string) => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const status = gitNewFileStatus(file);
  if (!status) return null;
  return <>
    <IconButton title={`删除新增文件 ${file.path}`} disabled={busy} onClick={() => setConfirming(true)}>
      <Trash2 size={14} />
    </IconButton>
    {confirming && createPortal(
      <ConfirmAction title="删除新增文件？" label="移至回收站" onClose={() => setConfirming(false)}
        onConfirm={async () => {
          await onDelete(status);
          return true;
        }}>
        <p>将把工作区文件 <strong style={{ overflowWrap: 'anywhere' }}>{file.path}</strong> 移至系统回收站。
          {status !== '??' && '同时取消此文件的暂存。'}</p>
        {status === 'AM' && <p>暂存版本与工作区不同。回收站只保留工作区版本，暂存版本将丢失。</p>}
      </ConfirmAction>, document.body,
    )}
  </>;
}
