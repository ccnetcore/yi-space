import { randomUUID } from 'node:crypto';
import {
  CreateElicitationRequest,
  ElicitationPropertySchema,
  type CreateElicitationResponse,
} from '@agentclientprotocol/sdk';
import type { AcpQuestionForm, AcpSnapshot } from '../shared/workbench';

function codexMeta(meta?: Record<string, unknown> | null): Record<string, unknown> {
  const codex = meta?.codex;
  return codex && typeof codex === 'object' ? (codex as Record<string, unknown>) : {};
}

export class AcpQuestions {
  private pending = new Map<string, (response: CreateElicitationResponse) => void>();

  constructor(
    private state: AcpSnapshot,
    private changed: () => void,
  ) {}

  async request(
    params: CreateElicitationRequest,
    signal: AbortSignal,
    sessionId?: string,
  ): Promise<CreateElicitationResponse> {
    if (
      signal.aborted ||
      !CreateElicitationRequest.isForm(params) ||
      !sessionId ||
      !('sessionId' in params) ||
      params.sessionId !== sessionId
    )
      return { action: 'cancel' };
    const fields: AcpQuestionForm['fields'] = [];
    for (const [id, field] of Object.entries(params.requestedSchema.properties ?? {})) {
      // Native Codex questions use text, single-choice and companion text fields.
      if (!ElicitationPropertySchema.isString(field)) return { action: 'decline' };
      const meta = codexMeta(field._meta);
      const noteFor =
        meta.role === 'user_note' && typeof meta.questionId === 'string' ? meta.questionId : undefined;
      fields.push({
        id,
        title: noteFor ? '其他回答或补充说明' : field.title || id,
        description: field.description ?? undefined,
        options:
          field.oneOf?.map((option) => ({
            value: option.const,
            label: option.title,
            description: option.description ?? undefined,
          })) ?? field.enum?.map((value) => ({ value, label: value })),
        required: !!params.requestedSchema.required?.includes(id),
        secret: meta.isSecret === true,
        noteFor,
      });
    }
    if (!fields.length) return { action: 'decline' };
    const form: AcpQuestionForm = {
      id: randomUUID(),
      fields,
      message: params.message,
      async: codexMeta(params._meta).delivery === 'async',
    };
    return new Promise((resolve) => {
      const abort = () => finish({ action: 'cancel' });
      const finish = (response: CreateElicitationResponse) => {
        this.pending.delete(form.id);
        this.state.questions = this.state.questions?.filter((item) => item.id !== form.id);
        signal.removeEventListener('abort', abort);
        resolve(response);
        this.changed();
      };
      this.pending.set(form.id, finish);
      (this.state.questions ??= []).push(form);
      signal.addEventListener('abort', abort, { once: true });
      this.changed();
    });
  }

  respond(requestId: string, answers?: Record<string, string>) {
    const form = this.state.questions?.find((item) => item.id === requestId);
    const finish = this.pending.get(requestId);
    if (!form || !finish) throw new Error('这个问题已结束');
    if (!answers) return finish({ action: 'decline' });
    const content = new Map<string, string>();
    for (const field of form.fields) {
      const value = Object.hasOwn(answers, field.id) ? answers[field.id] : '';
      if (!value.trim()) continue;
      if (field.options && !field.options.some((option) => option.value === value))
        throw new Error('请选择题目提供的选项');
      content.set(field.id, value);
    }
    // Codex accepts a write-in by itself as the answer to a choice question.
    for (const field of form.fields) {
      if (
        field.noteFor &&
        content.has(field.id) &&
        !content.has(field.noteFor) &&
        form.fields.some((question) => question.id === field.noteFor && question.options?.length)
      ) {
        content.set(field.noteFor, content.get(field.id)!);
        content.delete(field.id);
      }
    }
    if (!content.size || form.fields.some((field) => field.required && !content.has(field.id)))
      throw new Error('请填写问题的回答');
    finish({ action: 'accept', content: Object.fromEntries(content) });
  }

  cancel(blockingOnly = false) {
    for (const form of this.state.questions ?? [])
      if (!blockingOnly || !form.async) this.pending.get(form.id)?.({ action: 'cancel' });
  }
}
