import { randomUUID } from 'node:crypto';
import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk';
import type { AcpSnapshot } from '../shared/workbench';

function field(object: unknown, name: string): unknown {
  return object && typeof object === 'object' && Object.hasOwn(object, name)
    ? (object as Record<string, unknown>)[name] : undefined;
}

const cancelled: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } };

/** Keep live RPC callbacks in the main process and only publish their choices to the renderer. */
export class AcpApprovals {
  private waiting = new Map<string, (optionId?: string) => void>();

  constructor(private state: AcpSnapshot, private changed: () => void) {}

  async request(params: RequestPermissionRequest, signal: AbortSignal, full: boolean): Promise<RequestPermissionResponse> {
    if (signal.aborted || !params.options.length) return cancelled;
    const tool = params.toolCall;
    const warning = params.options.map(option => option._meta?.['agy.security.warning']).find(Boolean);
    const name = field(tool._meta?.claudeCode, 'toolName') ?? tool.title;
    const interactive = warning || tool.kind === 'switch_mode' || tool.toolCallId.startsWith('interaction_')
      || (tool.toolCallId.startsWith('elicitation:') && !params._meta?.is_mcp_tool_approval)
      || params.options.some(option => option.optionId.startsWith('questionnaire:'))
      || /ExitPlanMode|AskUserQuestion/i.test(String(name));
    if (full && !interactive) {
      const allow = params.options.find(option => option.kind === 'allow_once')
        ?? params.options.find(option => option.kind === 'allow_always');
      if (allow) return { outcome: { outcome: 'selected', optionId: allow.optionId } };
    }

    const text = tool.content?.flatMap(item => {
      if (item.type === 'content' && item.content.type === 'text') return [item.content.text];
      if (item.type === 'diff') return [item.path, item.newText];
      return [];
    }) ?? [];
    const details = [
      field(warning, 'message') ?? field(warning, 'title'),
      ...(tool.locations ?? []).map(location => location.path),
      typeof tool.rawInput === 'string' ? tool.rawInput : JSON.stringify(tool.rawInput, null, 2),
      ...text,
    ].filter(Boolean).join('\n');
    const detail = details.length > 16000 ? details.slice(0, 16000) + '\n…（内容已截断）' : details;
    const title = tool.title || this.state.entries.find(entry => entry.id === 'tool:' + tool.toolCallId)?.title || tool.toolCallId;
    const id = randomUUID();
    return new Promise(resolve => {
      const finish = (optionId?: string) => {
        this.waiting.delete(id);
        this.state.approvals = this.state.approvals?.filter(item => item.id !== id);
        signal.removeEventListener('abort', abort);
        resolve(optionId === undefined ? cancelled : { outcome: { outcome: 'selected', optionId } });
        this.changed();
      };
      const abort = () => finish();
      this.waiting.set(id, finish);
      (this.state.approvals ??= []).push({
        id, title, detail,
        options: params.options.map(({ optionId, name }) => ({ optionId, name })),
      });
      signal.addEventListener('abort', abort, { once: true });
      this.changed();
    });
  }

  respond(id: string, optionId: string) {
    const request = this.state.approvals?.find(item => item.id === id);
    const finish = this.waiting.get(id);
    if (!finish || !request?.options.some(option => option.optionId === optionId))
      throw new Error('审批请求已结束或选项无效');
    finish(optionId);
  }

  cancel() {
    for (const finish of this.waiting.values()) finish();
  }
}
