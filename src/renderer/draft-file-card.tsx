import { X } from 'lucide-react';
import type { Attachment } from '../shared/types';
import { fileSize } from './file-card';
import { AttachmentThumbnail, type Act } from './ui';

export function DraftFileCard({
  attachment,
  act,
  remove,
}: {
  attachment: Attachment;
  act: Act;
  remove: () => void;
}) {
  return (
    <div className="draft-file-card">
      <div className="draft-file-name">
        <strong title={attachment.name}>{attachment.name}</strong>
        <small>{fileSize(attachment.size)}</small>
        {attachment.context && (
          <small
            className={`attachment-context-note ${attachment.context.status}`}
            title={attachment.context.notice}
          >
            {attachment.context.status === 'unavailable' || attachment.kind === 'folder'
              ? attachment.context.notice
              : attachment.context.status === 'partial'
                ? '部分内容已就绪'
                : attachment.kind === 'image'
                  ? '图片已就绪'
                  : '正文已就绪'}
          </small>
        )}
      </div>
      <AttachmentThumbnail attachment={attachment} act={act} imageClassName="draft-file-image" />
      <button
        type="button"
        className="draft-file-remove"
        aria-label={`移除附件 ${attachment.name}`}
        onClick={remove}
      >
        <X size={13} />
      </button>
    </div>
  );
}
