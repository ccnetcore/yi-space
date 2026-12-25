import { FileText, Folder } from 'lucide-react';
import type { Attachment } from '../shared/types';

export function fileSize(size: number) {
  return size < 1024
    ? `${size} B`
    : size < 1024 * 1024
      ? `${(size / 1024).toFixed(1)} KB`
      : `${(size / 1024 / 1024).toFixed(1)} MB`;
}
export function FileGlyph({ attachment }: { attachment: Attachment }) {
  if (attachment.kind === 'folder')
    return <span className="file-glyph" aria-hidden="true"><Folder size={38} strokeWidth={1.2} /></span>;
  const { name } = attachment;
  const ext = name.split('.').at(-1)?.toLowerCase() ?? '';
  const kind = ['doc', 'docx'].includes(ext)
    ? 'word'
    : ['xls', 'xlsx', 'csv'].includes(ext)
      ? 'sheet'
      : ['ppt', 'pptx'].includes(ext)
        ? 'slide'
        : ext === 'pdf'
          ? 'pdf'
          : 'plain';
  return (
    <span className={`file-glyph ${kind}`} aria-hidden="true">
      <FileText size={38} strokeWidth={1.2} />
      <b>{{ word: 'W', sheet: 'X', slide: 'P', pdf: 'PDF', plain: ext.toUpperCase().slice(0, 4) }[kind]}</b>
    </span>
  );
}
