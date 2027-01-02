import { randomUUID } from 'node:crypto';
import { terminalLaunchArguments } from '../shared/terminal-command';
import { fullAccessModes, type WorkEngine } from '../shared/work-engines';
import type { TerminalRecord } from '../shared/workbench';
import { AntigravityTerminalSession } from './antigravity-terminal-session';
import { agyVariant } from './agy-options';
import { ClaudeTerminalSession } from './claude-terminal-session';
import { TerminalSession, type TerminalActivity } from './terminal-session';
import { agyLaunchEnvironment, codexHomeFromEnvironment } from './terminal-config';

interface EngineRuntime {
  terminal(record: TerminalRecord, workspace: string, stateDir: string, env: NodeJS.ProcessEnv): {
    session: TerminalActivity;
    args: string[];
    displayArgs: string[];
    environment?: NodeJS.ProcessEnv;
  };
  acpEnvironment(record: TerminalRecord, env: NodeJS.ProcessEnv, stateDir: string): NodeJS.ProcessEnv;
}

export const workRuntimes: Record<WorkEngine, EngineRuntime> = {
  codex: {
    terminal(record, workspace, _stateDir, env) {
      const displayArgs = terminalLaunchArguments(record);
      return {
        session: new TerminalSession('YiSpace-exit-' + randomUUID(), codexHomeFromEnvironment(env)),
        displayArgs,
        args: [...displayArgs, '--no-alt-screen', '-C', workspace,
          '-c', "tui.terminal_title=['session-id']"],
      };
    },
    acpEnvironment(record, env) {
      const config = JSON.parse(env.CODEX_CONFIG || '{}');
      // Codex otherwise returns “unavailable in Default mode” before asking the ACP client.
      config.features = { default_mode_request_user_input: true, ...config.features };
      if (record.acpModel === 'default') delete config.model;
      else if (record.acpModel) config.model = record.acpModel;
      if (record.acpReasoningEffort === 'default') delete config.model_reasoning_effort;
      else if (record.acpReasoningEffort) config.model_reasoning_effort = record.acpReasoningEffort;
      return { ...env, INITIAL_AGENT_MODE: record.acpPermission ?? fullAccessModes.codex[0],
        CODEX_CONFIG: JSON.stringify(config) };
    },
  },
  antigravity: {
    terminal(record, _workspace, stateDir, env) {
      const session = new AntigravityTerminalSession(stateDir);
      const displayArgs = record.sessionId ? ['--conversation', record.sessionId] : [];
      displayArgs.push('--dangerously-skip-permissions');
      const effort = record.acpReasoningEffort !== 'default' ? record.acpReasoningEffort : undefined;
      const model = record.acpModel !== 'default' ? record.acpModel : undefined;
      const variant = model ? agyVariant(model) : undefined;
      if (model) displayArgs.push('--model', variant?.separator === '-' && effort && variant.level !== effort ? variant.family : model);
      if (effort && variant?.separator !== ':') displayArgs.push('--effort', effort);
      return { session, displayArgs, args: [...displayArgs, '--log-file', session.log], environment: agyLaunchEnvironment(env) };
    },
    acpEnvironment(_record, env) { return { ...env, ...agyLaunchEnvironment(env) }; },
  },
  claudeCode: {
    terminal(record, _workspace, stateDir) {
      const session = new ClaudeTerminalSession(stateDir, record.sessionId);
      return {
        session,
        args: session.args,
        displayArgs: session.displayArgs,
        environment: session.environment,
      };
    },
    acpEnvironment(record, env) {
      if (record.acpModel === 'default') {
        const environment = { ...env };
        delete environment.ANTHROPIC_MODEL;
        delete environment.ANTHROPIC_CUSTOM_MODEL_OPTION;
        return environment;
      }
      return record.acpModel ? {
        ...env, ANTHROPIC_MODEL: record.acpModel, ANTHROPIC_CUSTOM_MODEL_OPTION: record.acpModel,
      } : env;
    },
  },
};
