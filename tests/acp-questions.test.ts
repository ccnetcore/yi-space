import { expect, it } from 'vitest';
import type { CreateElicitationRequest } from '@agentclientprotocol/sdk';
import { AcpQuestions } from '../src/main/acp-questions';
import { waitingForAcpAnswer, type AcpSnapshot } from '../src/shared/workbench';

it('keeps independent async requests across turns and releases only the cancelled callbacks', async () => {
  const state: AcpSnapshot = { connected: true, working: true, queued: [], queuePaused: false, entries: [] };
  const questions = new AcpQuestions(state, () => {});
  const params: CreateElicitationRequest = {
    mode: 'form',
    sessionId: 's',
    message: '选择方向',
    requestedSchema: {
      type: 'object',
      properties: { direction: { type: 'string', enum: ['左', '右'] } },
      required: ['direction'],
    },
  };
  const ask = (async: boolean, abort = new AbortController(), session = 's') =>
    questions.request(
      {
        ...params,
        _meta: async ? { codex: { delivery: 'async' } } : {},
      },
      abort.signal,
      session,
    );
  await expect(ask(false, undefined, 'different')).resolves.toEqual({ action: 'cancel' });
  const abort = new AbortController();
  const sync = ask(false),
    withdrawn = ask(true, abort),
    late = ask(true),
    closing = ask(true);
  const [, revoked, original] = state.questions!;
  expect(waitingForAcpAnswer(state)).toBe(true);
  questions.cancel(true);
  await expect(sync).resolves.toEqual({ action: 'cancel' });
  expect(waitingForAcpAnswer(state)).toBe(false);
  abort.abort();
  await expect(withdrawn).resolves.toEqual({ action: 'cancel' });
  expect(() => questions.respond(revoked.id, { direction: '左' })).toThrow('已结束');
  expect(() => questions.respond(original.id, { direction: '上' })).toThrow('选项');
  expect(() => questions.respond(original.id, {})).toThrow('填写');
  questions.respond(original.id, { direction: '右' });
  await expect(late).resolves.toEqual({ action: 'accept', content: { direction: '右' } });
  questions.cancel();
  await expect(closing).resolves.toEqual({ action: 'cancel' });
  expect(state.questions).toEqual([]);
});
