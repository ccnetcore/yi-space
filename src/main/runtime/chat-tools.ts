import type { DynamicToolFunctionSpec } from './protocol/v2/DynamicToolFunctionSpec';

export const actionTool = {
  type: 'function',
  name: 'yibot_action',
  description:
    'YiSpace actions. Only the human composer can publish a root task. Never create tasks yourself. Without assignedTask, answer or execute directly without a plan. With assignedTask, confirm_goal refines its goal and executionMode; request_plan_approval is a legacy automatic plan update, never human confirmation. Decide executionMode yourself: serial for dependent steps, parallel for independent work. Use update_plan only when it helps complex work, and finish its steps before report_result. handoff within a published task delegates subordinate work whose results automatically return; without a task it invites ordinary group replies without creating tasks or an automatic result loop. handoff and report_result are TERMINAL: content is saved and the turn ends locally. Do not repeat summaries. ask_user is only for a concrete question requiring an answer and waits for a real reply. All other actions proceed automatically. propose_memory saves conversation memory when enabled. mention notifies without execution. Each game participant makes their own decisions unless the user requested simulation. Completed work needs no user acceptance.',
  inputSchema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: [
          'handoff',
          'mention',
          'pat_user',
          'propose_memory',
          'report_result',
          'ask_user',
          'request_plan_approval',
          'update_plan',
          'confirm_goal',
        ],
      },
      text: { type: 'string' },
      plan: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            step: { type: 'string' },
            status: { type: 'string', enum: ['pending', 'inProgress', 'completed'] },
          },
          required: ['step', 'status'],
          additionalProperties: false,
        },
      },
      targets: { type: 'array', items: { type: 'string' } },
      executionMode: { type: 'string', enum: ['serial', 'parallel'] },
      files: { type: 'array', items: { type: 'string' } },
      verification: { type: 'string' },
      unresolved: { type: 'string' },
    },
    required: ['action', 'text'],
    additionalProperties: false,
  },
} satisfies DynamicToolFunctionSpec & { type: 'function' };
