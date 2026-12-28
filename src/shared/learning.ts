export interface NotificationSettings {
  enabled: boolean;
  agentTaskComplete: boolean;
  scheduledTaskComplete: boolean;
  agentNeedsInput: boolean;
}

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  enabled: false,
  agentTaskComplete: true,
  scheduledTaskComplete: true,
  agentNeedsInput: true,
};

export function normalizeNotificationSettings(
  input?: Partial<NotificationSettings> | null,
): NotificationSettings {
  return {
    enabled: input?.enabled ?? DEFAULT_NOTIFICATION_SETTINGS.enabled,
    agentTaskComplete: input?.agentTaskComplete ?? DEFAULT_NOTIFICATION_SETTINGS.agentTaskComplete,
    scheduledTaskComplete:
      input?.scheduledTaskComplete ?? DEFAULT_NOTIFICATION_SETTINGS.scheduledTaskComplete,
    agentNeedsInput: input?.agentNeedsInput ?? DEFAULT_NOTIFICATION_SETTINGS.agentNeedsInput,
  };
}

export type LearningTier = 'novice' | 'advanced' | 'master';

export interface LearningTierMeta {
  id: LearningTier;
  label: string;
  subtitle: string;
  badge: string;
}

export const LEARNING_TIERS: readonly LearningTierMeta[] = [
  { id: 'novice', label: '新手', subtitle: '熟悉阵地 · 建立第一支 AI 协作小队', badge: '入门篇' },
  { id: 'advanced', label: '高手', subtitle: '连接万物 · 跨时间与跨设备联动', badge: '进阶篇' },
  { id: 'master', label: '大神', subtitle: '破界掌控 · 并行空间与全平台协同', badge: '登峰篇' },
] as const;

export interface LearningStep {
  id: string;
  label: string;
}

export interface LearningTask {
  /** Internal extensible task identifier for program judgement only (not displayed in UI) */
  code: string;
  /** Tier-relative sequence number */
  order: number;
  /** Global sequential display number (1..N) */
  globalOrder: number;
  tier: LearningTier;
  title: string;
  objective: string;
  clue: string;
  steps: readonly LearningStep[];
}

export const LEARNING_MANIFESTO_QUOTE =
  '授人以鱼不如授人以渔。此清单不是手把手带你“点哪指哪”教会你这款软件的使用说明书，而是带你掌握在这个时代下，自主探索与驾驭一款全新 AI 软件的思维方式！你需要动脑、需要研究、需要不断试错与进步。';

export const LEARNING_MANIFESTO_AUTHOR = '橙子老哥';

export const LEARNING_TASKS: readonly LearningTask[] = [
  // ================= 新手 (1..4) =================
  {
    code: 'YL-101',
    order: 1,
    globalOrder: 1,
    tier: 'novice',
    title: '开启通知与个性配色',
    objective: '开启 YiSpace 通知，以及调整配色',
    clue: '探索设置的「外观」与「通知」面板，开启智能提醒并切换一套顺眼的主题配色。',
    steps: [
      { id: 'notify_enable', label: '开启 YiSpace 通知开关' },
      { id: 'theme_switch', label: '调整界面外观配色' },
    ],
  },
  {
    code: 'YL-102',
    order: 2,
    globalOrder: 2,
    tier: 'novice',
    title: '新建联系人与群聊协作',
    objective: '新建一个新的联系人，新建群聊发送消息',
    clue: '在通讯录招募一位新 AI 伙伴，发起多智能体群聊并发送消息开启协作。',
    steps: [
      { id: 'contact_create', label: '新建一个新的 AI 联系人' },
      { id: 'group_create', label: '新建一个群聊会话' },
      { id: 'group_message_send', label: '在会话中发送一条消息' },
    ],
  },
  {
    code: 'YL-103',
    order: 3,
    globalOrder: 3,
    tier: 'novice',
    title: 'Codex 桌面端项目实战',
    objective: '新建项目和 Codex 桌面端会话，发送消息',
    clue: '前往「终端与桌面端」绑定本地文件夹创建项目，启动 Codex 桌面端模式并发送指令。',
    steps: [
      { id: 'project_create', label: '新建一个工作区项目' },
      { id: 'codex_desktop_create', label: '创建 Codex 桌面端（ACP）会话' },
      { id: 'codex_desktop_send', label: '在桌面端会话中发送消息' },
    ],
  },
  {
    code: 'YL-104',
    order: 4,
    globalOrder: 4,
    tier: 'novice',
    title: '终端切换与多窗口分屏',
    objective: '将 Codex 桌面端切换到终端模式，并体验工作区多窗口分屏',
    clue: '在 Codex 桌面端会话底部切换至终端模式，再多打开一个会话或文件标签，通过右键分屏或拖拽标签实现多窗口并排协作。',
    steps: [
      { id: 'codex_switch_terminal', label: '将 Codex 桌面端会话切换到终端模式' },
      { id: 'workspace_multi_window', label: '在工作区开启多窗口分屏布局' },
    ],
  },

  // ================= 高手 (5..8) =================
  {
    code: 'YL-201',
    order: 1,
    globalOrder: 5,
    tier: 'advanced',
    title: '自动化定时任务值守',
    objective: '浏览任务，创建一个定时任务',
    clue: '进入左侧「任务」中心，切换到定时任务视图，安排一项按计划自动执行的任务。',
    steps: [
      { id: 'tasks_browse', label: '浏览任务中心模块' },
      { id: 'schedule_create', label: '创建一个定时任务' },
    ],
  },
  {
    code: 'YL-202',
    order: 2,
    globalOrder: 6,
    tier: 'advanced',
    title: '绑定会话并连接微信',
    objective: '绑定一个会话，尝试连接微信',
    clue: '在「连接」页面创建或选择微信通道，绑定目标会话并尝试发起微信扫码连接。',
    steps: [
      { id: 'weixin_bind', label: '为微信通道绑定一个会话' },
      { id: 'weixin_try_connect', label: '尝试发起微信连接' },
    ],
  },
  {
    code: 'YL-203',
    order: 3,
    globalOrder: 7,
    tier: 'advanced',
    title: '跨设备主机协同互联',
    objective: '连接另一台 YiSpace 主机',
    clue: '研究左上角空间切换或「设置 → YiSpace 主机」，配对连接另一台开放的 YiSpace 主机。',
    steps: [
      { id: 'remote_host_connect', label: '连接另一台 YiSpace 主机' },
    ],
  },
  {
    code: 'YL-204',
    order: 4,
    globalOrder: 8,
    tier: 'advanced',
    title: 'SSH 远程服务器终端直连',
    objective: '新建一个 SSH 主机，并创建远程 SSH 终端进行连接',
    clue: '先在「设置 → SSH 管理」保存主机信息，再从项目新建会话中选择 SSH 服务器发起连接。',
    steps: [
      { id: 'ssh_server_create', label: '新建并保存一个 SSH 主机' },
      { id: 'ssh_terminal_connect', label: '创建远程 SSH 终端会话进行连接' },
    ],
  },

  // ================= 大神 (9..12) =================
  {
    code: 'YL-301',
    order: 1,
    globalOrder: 9,
    tier: 'master',
    title: '远程模式 Antigravity ACP API',
    objective: '新建远程模式 Antigravity CLI ACP API，发送消息',
    clue: '在新建项目会话中切入「远程模式」，配置 Antigravity ACP API 会话并发送消息。',
    steps: [
      { id: 'agy_remote_create', label: '新建远程模式 Antigravity ACP API 会话' },
      { id: 'agy_remote_send', label: '在远程模式会话中发送消息' },
    ],
  },
  {
    code: 'YL-302',
    order: 2,
    globalOrder: 10,
    tier: 'master',
    title: 'Git Worktree 并行开发空间',
    objective: '安装 Git，使用 Worktree 功能创建一个 Codex 会话',
    clue: '确保本机已安装 Git 且项目处于 Git 仓库，新建 Codex 会话时启用 Worktree 独立工作树。',
    steps: [
      { id: 'git_installed', label: '安装并就绪本地 Git 环境' },
      { id: 'worktree_codex_create', label: '使用 Worktree 创建一个 Codex 会话' },
    ],
  },
  {
    code: 'YL-303',
    order: 3,
    globalOrder: 11,
    tier: 'master',
    title: 'YiSpace Web 跨平台掌控',
    objective: '配对 YiSpace Web，打开网页，支持跨平台',
    clue: '在「设置 → YiSpace 主机 → YiSpace Web」完成配对连接，并点击打开专属跨平台网页。',
    steps: [
      { id: 'web_paired', label: '配对连接 YiSpace Web 服务' },
      { id: 'web_opened', label: '打开 YiSpace Web 网页端' },
    ],
  },
  {
    code: 'YL-304',
    order: 4,
    globalOrder: 12,
    tier: 'master',
    title: '产品共创 · 提交真实反馈',
    objective: '打开关于与更新，点击提交反馈按钮进行反馈',
    clue: '前往设置的「关于与更新」，点击「提交反馈」按钮把你的思考或建议传达给开发者。',
    steps: [
      { id: 'about_visited', label: '打开「关于与更新」页面' },
      { id: 'feedback_submitted', label: '点击「提交反馈」按钮进行反馈' },
    ],
  },
] as const;

export const LEARNING_PRIZE_COUPON_VALID_DAYS = 7;
export const LEARNING_PRIZE_COUPON_VALID_MS =
  LEARNING_PRIZE_COUPON_VALID_DAYS * 24 * 60 * 60 * 1000;
const COUPON_RANDOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface LearningPrizeCoupon {
  code: string;
  issuedAt: number;
  expiresAt: number;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * Generates a 16-character coupon code embedding the local issue time down to the minute:
 * `YS` (2) + `YYMMDDHHmm` (10) + 4 random unambiguous uppercase alphanumeric characters.
 */
export function generateLearningPrizeCoupon(
  now = Date.now(),
  random: () => number = Math.random,
): LearningPrizeCoupon {
  const date = new Date(now);
  const minuteStamp =
    String(date.getFullYear()).slice(-2) +
    pad2(date.getMonth() + 1) +
    pad2(date.getDate()) +
    pad2(date.getHours()) +
    pad2(date.getMinutes());
  let suffix = '';
  for (let i = 0; i < 4; i += 1) {
    const raw = Math.floor(Math.max(0, Math.min(0.999999999, random())) * COUPON_RANDOM_ALPHABET.length);
    suffix += COUPON_RANDOM_ALPHABET[raw];
  }
  return {
    code: `YS${minuteStamp}${suffix}`,
    issuedAt: now,
    expiresAt: now + LEARNING_PRIZE_COUPON_VALID_MS,
  };
}

export function formatLearningCouponTime(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function clonePrizeCoupon(coupon?: LearningPrizeCoupon): LearningPrizeCoupon | undefined {
  if (
    !coupon ||
    typeof coupon.code !== 'string' ||
    !coupon.code.trim() ||
    typeof coupon.issuedAt !== 'number' ||
    typeof coupon.expiresAt !== 'number'
  ) {
    return undefined;
  }
  return {
    code: coupon.code,
    issuedAt: coupon.issuedAt,
    expiresAt: coupon.expiresAt,
  };
}

export interface LearningState {
  accepted?: boolean;
  selectedTaskCode?: string;
  completedSteps?: Record<string, number>;
  completedTasks?: Record<string, number>;
  retryingTasks?: string[];
  prizeViewed?: boolean;
  prizeCoupon?: LearningPrizeCoupon;
}

export type LearningUpdateAction =
  | { type: 'accept' }
  | { type: 'select'; code: string }
  | { type: 'retry'; code: string }
  | { type: 'viewPrize' }
  | { type: 'steps'; steps: string[]; passiveSteps?: string[] };

export interface LearningUpdateResult {
  learning: LearningState;
  newlyCompletedCodes: string[];
  allJustCompleted: boolean;
}

export function getLearningSummary(learning?: LearningState) {
  const completedTasks = learning?.completedTasks ?? {};
  const completedSteps = learning?.completedSteps ?? {};
  const totalCount = LEARNING_TASKS.length;
  const completedCount = LEARNING_TASKS.filter((task) => Boolean(completedTasks[task.code])).length;
  const percent = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;
  const allCompleted = totalCount > 0 && completedCount === totalCount;
  return {
    totalCount,
    completedCount,
    percent,
    allCompleted,
    completedTasks,
    completedSteps,
  };
}

export function applyLearningUpdate(
  current: LearningState | undefined,
  action: LearningUpdateAction,
  now = Date.now(),
): LearningUpdateResult {
  const state: LearningState = {
    accepted: current?.accepted ?? false,
    selectedTaskCode: current?.selectedTaskCode,
    completedSteps: { ...(current?.completedSteps ?? {}) },
    completedTasks: { ...(current?.completedTasks ?? {}) },
    retryingTasks: [...(current?.retryingTasks ?? [])],
    prizeViewed: current?.prizeViewed ?? false,
    prizeCoupon: clonePrizeCoupon(current?.prizeCoupon),
  };

  if (action.type === 'accept') {
    state.accepted = true;
    if (!state.selectedTaskCode) state.selectedTaskCode = LEARNING_TASKS[0]?.code;
    return { learning: state, newlyCompletedCodes: [], allJustCompleted: false };
  }

  if (action.type === 'select') {
    if (LEARNING_TASKS.some((task) => task.code === action.code)) {
      state.selectedTaskCode = action.code;
    }
    return { learning: state, newlyCompletedCodes: [], allJustCompleted: false };
  }

  if (action.type === 'viewPrize') {
    state.prizeViewed = true;
    const allCompletedNow = LEARNING_TASKS.every((task) => Boolean(state.completedTasks![task.code]));
    if (allCompletedNow && !state.prizeCoupon) {
      state.prizeCoupon = generateLearningPrizeCoupon(now);
    }
    return { learning: state, newlyCompletedCodes: [], allJustCompleted: false };
  }

  if (action.type === 'retry') {
    const task = LEARNING_TASKS.find((entry) => entry.code === action.code);
    if (task) {
      delete state.completedTasks![task.code];
      for (const step of task.steps) {
        delete state.completedSteps![step.id];
      }
      if (!state.retryingTasks!.includes(task.code)) {
        state.retryingTasks!.push(task.code);
      }
      state.selectedTaskCode = task.code;
    }
    return { learning: state, newlyCompletedCodes: [], allJustCompleted: false };
  }

  // Only progress and trigger completion celebrations after accepting the challenge
  if (!state.accepted) {
    return { learning: state, newlyCompletedCodes: [], allJustCompleted: false };
  }

  const validStepOwners = new Map<string, LearningTask>();
  for (const task of LEARNING_TASKS) {
    for (const step of task.steps) {
      validStepOwners.set(step.id, task);
    }
  }

  for (const stepId of action.steps) {
    if (validStepOwners.has(stepId) && !state.completedSteps![stepId]) {
      state.completedSteps![stepId] = now;
    }
  }

  for (const passiveId of action.passiveSteps ?? []) {
    const owner = validStepOwners.get(passiveId);
    if (!owner) continue;
    if (state.retryingTasks!.includes(owner.code)) continue;
    if (!state.completedSteps![passiveId]) {
      state.completedSteps![passiveId] = now;
    }
  }

  const newlyCompletedCodes: string[] = [];
  for (const task of LEARNING_TASKS) {
    if (state.completedTasks![task.code]) continue;
    if (task.steps.every((step) => Boolean(state.completedSteps![step.id]))) {
      state.completedTasks![task.code] = now;
      state.retryingTasks = state.retryingTasks!.filter((code) => code !== task.code);
      newlyCompletedCodes.push(task.code);
    }
  }

  const allCompletedNow = LEARNING_TASKS.every((task) => Boolean(state.completedTasks![task.code]));
  const allJustCompleted = newlyCompletedCodes.length > 0 && allCompletedNow;
  if (allCompletedNow && !state.prizeCoupon) {
    state.prizeCoupon = generateLearningPrizeCoupon(now);
  }

  return {
    learning: state,
    newlyCompletedCodes,
    allJustCompleted,
  };
}