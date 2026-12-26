import { describe, expect, it } from 'vitest';
import { parseToolVersion } from '../src/main/work-acp';
import { workEngines, workInstallArgs } from '../src/shared/work-engines';

describe('AI tools version parsing & install arguments', () => {
  it('parses CLI and ACP adapter version strings across all supported engines', () => {
    expect(parseToolVersion('codex-cli 0.174.0\r\n')).toBe('0.174.0');
    expect(parseToolVersion('2.1.346 (Claude Code)\n')).toBe('2.1.346');
    expect(parseToolVersion('1.6.3\r\n')).toBe('1.6.3');
    expect(parseToolVersion('@agentclientprotocol/codex-acp 2.13.0\n')).toBe('2.13.0');
    expect(parseToolVersion('0.115.0\n')).toBe('0.115.0');
    expect(parseToolVersion('\u001b[32mv1.2.3-beta.1\u001b[0m')).toBe('1.2.3-beta.1');
    expect(parseToolVersion('no version here')).toBeUndefined();
  });

  it('uses expected version command arguments for each engine', () => {
    expect(workEngines.codex.cliVersionArgs).toEqual(['--version']);
    expect(workEngines.claudeCode.cliVersionArgs).toEqual(['-v']);
    expect(workEngines.antigravity.cliVersionArgs).toEqual(['-version']);
    expect(workEngines.codex.adapterVersionArgs).toEqual(['--version']);
    expect(workEngines.claudeCode.adapterVersionArgs).toEqual(['--version']);
  });

  it('builds npm install and upgrade arguments cleanly', () => {
    expect(workInstallArgs('codex', 'cli')).toEqual(['install', '-g', '@openai/codex']);
    expect(workInstallArgs('codex', 'cli', true)).toEqual(['install', '-g', '@openai/codex@latest']);
    expect(workInstallArgs('codex', 'adapter')).toEqual(['install', '-g', '@agentclientprotocol/codex-acp']);
    expect(workInstallArgs('codex', 'adapter', true)).toEqual(['install', '-g', '@agentclientprotocol/codex-acp@latest']);
    expect(workInstallArgs('claudeCode', 'cli')).toEqual(['install', '-g', '@anthropic-ai/claude-code']);
    expect(workInstallArgs('claudeCode', 'cli', true)).toEqual(['install', '-g', '@anthropic-ai/claude-code@latest']);
    expect(workInstallArgs('claudeCode', 'adapter')).toEqual(['install', '-g', '@agentclientprotocol/claude-agent-acp']);
    expect(workInstallArgs('claudeCode', 'adapter', true)).toEqual(['install', '-g', '@agentclientprotocol/claude-agent-acp@latest']);
    expect(workInstallArgs('antigravity', 'cli')).toBeUndefined();
    expect(workInstallArgs('antigravity', 'adapter')).toBeUndefined();
  });
});