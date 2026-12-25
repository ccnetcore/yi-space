import type { WorkEngine } from '../shared/work-engines';
import type { SessionChoice } from './terminal-projects';

const cliCommand: Record<WorkEngine, string> = {
  codex: 'codex',
  claudeCode: 'claude',
  antigravity: 'agy',
};

const resumeCommand: Record<WorkEngine, string> = {
  codex: 'codex resume 019a...',
  claudeCode: 'claude --resume 8f2c...',
  antigravity: 'agy --conversation 4e7b...',
};

const engineShortName: Record<WorkEngine, string> = {
  codex: 'Codex Cli',
  claudeCode: 'Claude Code',
  antigravity: 'Antigravity Cli',
};

export function SessionModeIllustration({ choice, engine }: { choice: SessionChoice; engine: WorkEngine }) {
  if (choice === 'terminal') {
    const cmd = cliCommand[engine];
    return (
      <svg className="session-preview-svg" viewBox="0 0 380 168" fill="none" aria-hidden="true">
        {/* Main local terminal window */}
        <rect x="18" y="18" width="214" height="132" rx="10" fill="var(--panel)" stroke="var(--accent)" strokeOpacity="0.48" strokeWidth="1.2" />
        <path d="M18.6 28a9.4 9.4 0 0 1 9.4-9.4h194a9.4 9.4 0 0 1 9.4 9.4v12H18.6V28Z" fill="var(--subtle)" />
        <circle cx="32" cy="29" r="3" fill="var(--muted)" fillOpacity="0.55" />
        <circle cx="42" cy="29" r="3" fill="var(--muted)" fillOpacity="0.4" />
        <circle cx="52" cy="29" r="3" fill="var(--muted)" fillOpacity="0.28" />
        <text x="68" y="32.5" fill="var(--muted)" fontSize="9.5" fontFamily="Consolas, monospace">
          CLI · 交互终端
        </text>
        {/* Prompt & CLI lines */}
        <text x="32" y="61" fill="var(--success)" fontSize="11" fontFamily="Consolas, monospace" fontWeight="600">
          ❯
        </text>
        <text x="45" y="61" fill="var(--text)" fontSize="11" fontFamily="Consolas, monospace">
          {cmd}
        </text>
        <rect x={48 + cmd.length * 6.5} y="51.5" width="5.5" height="11" rx="1" fill="var(--accent)" fillOpacity="0.75" />
        <rect x="32" y="74" width="142" height="6" rx="3" fill="var(--muted)" fillOpacity="0.24" />
        <rect x="32" y="87" width="174" height="6" rx="3" fill="var(--muted)" fillOpacity="0.18" />
        <rect x="32" y="100" width="112" height="6" rx="3" fill="var(--muted)" fillOpacity="0.18" />
        <rect x="32" y="119" width="76" height="18" rx="5" fill="var(--subtle)" stroke="var(--line)" />
        <text x="41" y="131" fill="var(--muted)" fontSize="9" fontFamily="system-ui, sans-serif">
          原生命令行交互
        </text>

        {/* Bidirectional switch arrow */}
        <path d="M242 78h24m-5-5 5 5-5 5" stroke="var(--success)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M266 92h-24m5-5-5 5 5 5" stroke="var(--success)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        <text x="254" y="114" textAnchor="middle" fill="var(--success)" fontSize="8.5" fontWeight="500">
          随时互转
        </text>

        {/* Ghosted ACP counterpart */}
        <rect x="276" y="36" width="86" height="96" rx="9" fill="var(--panel)" fillOpacity="0.65" stroke="var(--line)" strokeDasharray="3.5 3" />
        <rect x="286" y="48" width="44" height="12" rx="4" fill="var(--subtle)" />
        <text x="292" y="57" fill="var(--muted)" fontSize="8" fontWeight="600">
          桌面端
        </text>
        <rect x="304" y="69" width="48" height="14" rx="5" fill="var(--subtle)" />
        <rect x="286" y="90" width="58" height="16" rx="5" fill="var(--muted)" fillOpacity="0.14" />
        <rect x="286" y="113" width="66" height="10" rx="4" fill="var(--subtle)" />
      </svg>
    );
  }

  if (choice === 'acp') {
    const label = engineShortName[engine];
    return (
      <svg className="session-preview-svg" viewBox="0 0 380 168" fill="none" aria-hidden="true">
        {/* Ghosted Terminal counterpart */}
        <rect x="18" y="36" width="86" height="96" rx="9" fill="var(--panel)" fillOpacity="0.65" stroke="var(--line)" strokeDasharray="3.5 3" />
        <text x="29" y="56" fill="var(--muted)" fontSize="8.5" fontFamily="Consolas, monospace">
          ❯_ 终端
        </text>
        <rect x="29" y="68" width="56" height="5" rx="2.5" fill="var(--muted)" fillOpacity="0.22" />
        <rect x="29" y="80" width="44" height="5" rx="2.5" fill="var(--muted)" fillOpacity="0.16" />
        <rect x="29" y="92" width="62" height="5" rx="2.5" fill="var(--muted)" fillOpacity="0.16" />

        {/* Bidirectional switch arrow */}
        <path d="M114 78h24m-5-5 5 5-5 5" stroke="var(--success)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M138 92h-24m5-5-5 5 5 5" stroke="var(--success)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        <text x="126" y="114" textAnchor="middle" fill="var(--success)" fontSize="8.5" fontWeight="500">
          随时互转
        </text>

        {/* Main ACP desktop conversation window */}
        <rect x="148" y="18" width="214" height="132" rx="10" fill="var(--panel)" stroke="var(--accent)" strokeOpacity="0.48" strokeWidth="1.2" />
        <path d="M148.6 28a9.4 9.4 0 0 1 9.4-9.4h194a9.4 9.4 0 0 1 9.4 9.4v12H148.6V28Z" fill="var(--subtle)" />
        <text x="160" y="32.5" fill="var(--text)" fontSize="9.5" fontWeight="500">
          {label}
        </text>
        <rect x="317" y="22.5" width="34" height="14" rx="4" fill="var(--accent)" fillOpacity="0.14" />
        <text x="334" y="32" textAnchor="middle" fill="var(--accent)" fontSize="8" fontWeight="600">
          ACP
        </text>
        {/* User message bubble */}
        <rect x="248" y="49" width="102" height="20" rx="6" fill="var(--subtle)" stroke="var(--line)" />
        <rect x="258" y="56.5" width="76" height="5" rx="2.5" fill="var(--text)" fillOpacity="0.55" />
        {/* Assistant structured tool card + text */}
        <rect x="160" y="77" width="132" height="19" rx="5" fill="var(--success)" fillOpacity="0.1" stroke="var(--success)" strokeOpacity="0.32" />
        <circle cx="171" cy="86.5" r="3" fill="var(--success)" />
        <text x="179" y="89.5" fill="var(--success)" fontSize="8.5" fontFamily="Consolas, monospace">
          read_file · 已完成
        </text>
        <rect x="160" y="103" width="164" height="5.5" rx="2.75" fill="var(--muted)" fillOpacity="0.28" />
        <rect x="160" y="114" width="122" height="5.5" rx="2.75" fill="var(--muted)" fillOpacity="0.2" />
        {/* Input bar */}
        <rect x="160" y="128" width="190" height="14" rx="5" fill="var(--subtle)" stroke="var(--line)" />
        <text x="168" y="138" fill="var(--muted)" fontSize="8">
          输入指令，支持工具调用与代码预览...
        </text>
      </svg>
    );
  }

  if (choice === 'remote') {
    return (
      <svg className="session-preview-svg" viewBox="0 0 380 168" fill="none" aria-hidden="true">
        {/* Local YiSpace Desktop Client */}
        <rect x="18" y="24" width="154" height="120" rx="10" fill="var(--panel)" stroke="var(--accent)" strokeOpacity="0.45" strokeWidth="1.2" />
        <path d="M18.6 34a9.4 9.4 0 0 1 9.4-9.4h134a9.4 9.4 0 0 1 9.4 9.4v12H18.6V34Z" fill="var(--subtle)" />
        <text x="30" y="38.5" fill="var(--text)" fontSize="9.5" fontWeight="500">
          本地桌面对话
        </text>
        <rect x="30" y="56" width="128" height="18" rx="5" fill="var(--subtle)" />
        <rect x="38" y="62.5" width="84" height="5" rx="2.5" fill="var(--text)" fillOpacity="0.45" />
        <rect x="30" y="82" width="108" height="18" rx="5" fill="var(--subtle)" stroke="var(--line)" />
        <text x="39" y="94" fill="var(--muted)" fontSize="8.5">
          本地项目目录执行工具
        </text>
        <rect x="30" y="109" width="128" height="22" rx="6" fill="var(--warning)" fillOpacity="0.1" stroke="var(--warning)" strokeOpacity="0.32" />
        <text x="94" y="123" textAnchor="middle" fill="var(--warning)" fontSize="8.5" fontWeight="500">
          不支持转换为终端模式
        </text>

        {/* HTTPS / SSE Connection */}
        <line x1="178" y1="76" x2="236" y2="76" stroke="var(--accent)" strokeOpacity="0.55" strokeWidth="1.4" strokeDasharray="4 3" />
        <path d="M231 72l5 4-5 4" stroke="var(--accent)" strokeOpacity="0.7" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        <line x1="236" y1="92" x2="178" y2="92" stroke="var(--muted)" strokeOpacity="0.55" strokeWidth="1.4" strokeDasharray="4 3" />
        <path d="M183 88l-5 4 5 4" stroke="var(--muted)" strokeOpacity="0.7" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        <rect x="183" y="54" width="48" height="15" rx="7.5" fill="var(--panel)" stroke="var(--line)" />
        <text x="207" y="64.5" textAnchor="middle" fill="var(--muted)" fontSize="8" fontFamily="Consolas, monospace">
          ACP api
        </text>
        <text x="207" y="110" textAnchor="middle" fill="var(--muted)" fontSize="8">
          HTTPS · SSE
        </text>

        {/* Remote API Server / Cloud */}
        <rect x="242" y="34" width="120" height="100" rx="10" fill="var(--panel)" stroke="var(--line)" strokeWidth="1.2" />
        <path
          d="M291 66h25a9 9 0 0 0 1.4-17.9A12 12 0 0 0 294 46a10 10 0 0 0-3 20Z"
          fill="var(--subtle)"
          stroke="var(--text)"
          strokeOpacity="0.65"
          strokeWidth="1.3"
        />
        <text x="302" y="84" textAnchor="middle" fill="var(--text)" fontSize="10" fontWeight="600">
          远程 AI 服务
        </text>
        <text x="302" y="99" textAnchor="middle" fill="var(--muted)" fontSize="8.5">
          Antigravity Cli
        </text>
        <rect x="262" y="109" width="80" height="15" rx="4" fill="var(--subtle)" />
        <text x="302" y="119.5" textAnchor="middle" fill="var(--muted)" fontSize="8">
          配置地址与 API Key
        </text>
      </svg>
    );
  }

  const rCmd = resumeCommand[engine];
  return (
    <svg className="session-preview-svg" viewBox="0 0 380 168" fill="none" aria-hidden="true">
      {/* Past CLI session record */}
      <rect x="18" y="30" width="126" height="108" rx="10" fill="var(--panel)" stroke="var(--line)" strokeWidth="1.2" />
      <text x="30" y="50" fill="var(--text)" fontSize="9.5" fontWeight="600">
        本地历史会话
      </text>
      <rect x="30" y="60" width="102" height="22" rx="5" fill="var(--subtle)" stroke="var(--line)" />
      <text x="38" y="74" fill="var(--muted)" fontSize="8.5" fontFamily="Consolas, monospace">
        ID: 019a-8f2c...
      </text>
      <rect x="30" y="91" width="90" height="5" rx="2.5" fill="var(--muted)" fillOpacity="0.24" />
      <rect x="30" y="102" width="70" height="5" rx="2.5" fill="var(--muted)" fillOpacity="0.18" />
      <rect x="30" y="113" width="96" height="5" rx="2.5" fill="var(--muted)" fillOpacity="0.18" />

      {/* Restore flow arrow */}
      <path d="M154 84h28m-6-6 6 6-6 6" stroke="var(--accent)" strokeOpacity="0.75" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      <text x="168" y="104" textAnchor="middle" fill="var(--muted)" fontSize="8.5">
        恢复上下文
      </text>

      {/* Restored Terminal */}
      <rect x="190" y="20" width="172" height="128" rx="10" fill="var(--panel)" stroke="var(--accent)" strokeOpacity="0.48" strokeWidth="1.2" />
      <path d="M190.6 30a9.4 9.4 0 0 1 9.4-9.4h152a9.4 9.4 0 0 1 9.4 9.4v12H190.6V30Z" fill="var(--subtle)" />
      <circle cx="204" cy="31" r="3" fill="var(--muted)" fillOpacity="0.55" />
      <circle cx="214" cy="31" r="3" fill="var(--muted)" fillOpacity="0.4" />
      <text x="228" y="34.5" fill="var(--muted)" fontSize="9" fontFamily="Consolas, monospace">
        继续原会话
      </text>
      <text x="202" y="61" fill="var(--success)" fontSize="10" fontFamily="Consolas, monospace" fontWeight="600">
        ❯
      </text>
      <text x="213" y="61" fill="var(--text)" fontSize="9.2" fontFamily="Consolas, monospace">
        {rCmd}
      </text>
      <rect x="202" y="73" width="144" height="20" rx="5" fill="var(--success)" fillOpacity="0.1" stroke="var(--success)" strokeOpacity="0.3" />
      <text x="211" y="86" fill="var(--success)" fontSize="8.5">
        ✓ 已接续历史上下文，可继续对话
      </text>
      <rect x="202" y="103" width="130" height="5.5" rx="2.75" fill="var(--muted)" fillOpacity="0.22" />
      <rect x="202" y="115" width="96" height="5.5" rx="2.75" fill="var(--muted)" fillOpacity="0.18" />
      <rect x="202" y="127" width="112" height="5.5" rx="2.75" fill="var(--muted)" fillOpacity="0.15" />
    </svg>
  );
}
