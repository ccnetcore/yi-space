import type { AcpEntry, TerminalRecord } from '../shared/workbench';
import { workEngines } from '../shared/work-engines';
import { acpInputText } from '../shared/acp-tasks';
import { missingCapabilityNames } from '../shared/capabilities';

function literal(text: string, language = '') {
  const runs = text.match(/`+/g) ?? [];
  const fence = '`'.repeat(runs.reduce((length, run) => Math.max(length, run.length + 1), 3));
  return fence + language + '\n' + text + '\n' + fence;
}

export function acpTranscriptMarkdown(record: TerminalRecord, entries: readonly AcpEntry[]) {
  const labels = { user: '用户', assistant: workEngines[record.engine].name, plan: '工作计划', thought: '思考过程', tool: '工具调用' };
  const parts = ['# ' + record.name];
  for (const entry of entries) {
    parts.push('## ' + labels[entry.kind] + (entry.title ? ' · ' + entry.title.replace(/[\r\n]+/g, ' ') : ''));
    if (entry.status) parts.push('状态：' + entry.status);
    if (entry.kind === 'user') {
      const missing = missingCapabilityNames(entry.capabilityNames, entry.inlineCapabilities);
      if (missing.length) parts.push(missing.map((name) => '$' + name).join(' '));
    }
    if (entry.text) parts.push(entry.kind === 'tool' ? literal(entry.text) : entry.kind === 'user' ? acpInputText(entry.text) : entry.text);
    if (entry.output && entry.output !== entry.text) parts.push(literal(entry.output));
    for (const edit of entry.edits ?? []) {
      parts.push('文件：' + edit.path);
      if (edit.patch) parts.push(literal(edit.patch, 'diff'));
      else {
        if (edit.oldText !== undefined) parts.push('修改前', literal(edit.oldText));
        if (edit.newText !== undefined) parts.push('修改后', literal(edit.newText));
      }
    }
    for (const image of entry.images ?? []) parts.push('图片：' + image.name);
    if (entry.turnResult?.status === 'failed') parts.push('执行失败：' + entry.turnResult.reason);
    if (entry.turnResult?.status === 'cancelled') parts.push('本轮已取消');
  }
  return parts.join('\n\n') + '\n';
}