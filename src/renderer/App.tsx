import { agentPresets } from '../shared/presets';
import { attachmentSources } from './attachment-sources';
import { TaskActionHeader } from './task-action';
import { TaskDetail } from './task-detail';
import { AcpTaskDetail } from './acp-tasks';
import { taskDeletionInfo, TaskOverview, TaskSidebar, TaskTypeSwitch, type TaskType } from './task-center';
import { taskCenterItems, taskNotifications, type TaskCenterItem, type TaskSource } from '../shared/task-center';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ChatDraftEntry, restoreChatMentions } from './chat-drafts';
import { replaceDraftRange } from './acp-draft-mentions';
import { selectionKey } from './session-capabilities';
import { missingCapabilityNames } from '../shared/capabilities';
import {
  MessageCircle,
  ContactRound,
  ListTodo,
  Settings,
  Search,
  Plus,
  Minus,
  Square,
  X,
  MoreHorizontal,
  Quote,
  Undo2,
  Copy,
  Hand,
  Brain,
  ArrowDown,
  Pencil,
  Trash2,
  Users,
  FolderOpen,
  RotateCcw,
  LogOut,
  ChevronRight,
  Archive,
  Download,
  TerminalSquare,
  ChevronsDownUp,
  EyeOff,
  Plug,
  Puzzle,
  ChevronDown,
  ChevronLeft,
  Check,
  ExternalLink,
} from 'lucide-react';
import { MessageMarkdown as Markdown } from './message-markdown';
import remarkGfm from 'remark-gfm';
import type { Agent, Attachment, Conversation, Message, Snapshot, Trace } from '../shared/types';
import { DEFAULT_WEB_ORIGIN, formatHostAddress, parseYiSpaceDeepLink, type HostContext, type HostManagementSnapshot, type YiSpaceDeepLink } from '../shared/remote-host';
import { HostAvatar } from './host-avatar';
import { liveStatuses, statusLabels } from '../shared/types';
import { Avatar, IconButton, Modal, Empty, Badge, TaskResultBadge, AttachmentView, InteractionView, type Act } from './ui';
import { AdditionalWorkspaces, AgentForm, GroupForm, MemoryPanel, SettingsPanel } from './panels';
import { EditableGroupField, GroupProfile, Splitter, usePanelSize, useSavedPanelWidth } from './chat-widgets';
import { userName } from '../shared/conversation';
import { AgentCard, type OpenAgentCard } from './agent-card';
import { reasoningLabel } from '../shared/reasoning';
import { AnimatedDots, ChatTrace, RunActivity } from './stream-widgets';
import { needsRunPlaceholder } from '../shared/run-activity';
import { ConversationAvatar } from './conversation-avatar';
import { conversationContextSamples, memberContext } from './context-limit';
import { ChatComposer } from './chat-composer';
import { CopyButton, CopyableCode } from './copy-button';
import { TerminalPage, type WorkspaceFiles } from './terminal-page';
import { SchedulesPage } from './schedules-page';
import { ConnectionsPage } from './connections-page';
import { PluginsPage } from './plugins-page';
import { ConversationList, UnreadBadge } from './conversation-list';
import { notificationCount, summarizeConversations } from '../shared/conversation-list';
import { taskHasWork, taskTree } from '../shared/task-state';
import { chatTimestamp, chatTurns, groupChatTimeline, isToolProcessMessage } from '../shared/chat-turns';
import { TurnHistory } from './turn-history';
import { useChatWindow } from './use-chat-window';
import { useScopedTraces } from './use-traces';
import { missingMentions } from '../shared/mentions';
import { userProfile } from '../shared/profile';
import { SelfProfile } from './self-profile';
import { USER_CONSOLE_URL } from '../shared/provider';
import { usesYxCatalog } from '../shared/model-catalog';
import { UpdateNotice } from './update-panel';
import { LoginPage } from './login-page';
import { I18nProvider, normalizeLocale, readStoredLocale, writeStoredLocale, type LocaleCode, type MessageKey, type TranslationParams } from './i18n';
import { i18n } from '../shared/i18n';
import { YxUsageMenu } from './yxai-usage';
import { InAppNotificationStack, useAgentNotificationMonitor } from './notifications';
import { LearningCelebrationToast } from './learning-panel';
import { observeLearningAction, selectLearningTask, trackLearning } from './learning-tracker';
import './workbench.css';
import './hosts.css';
type Panel =
  | { type: 'agent'; id?: string }
  | { type: 'group'; id?: string; mode?: 'add' | 'remove' }
  | { type: 'settings'; tab?: string; autoOpenPair?: boolean; deepLink?: { id: number; link: YiSpaceDeepLink }; rev?: number }
  | { type: 'memory'; agentId: string; conversationId?: string }
  | { type: 'task'; taskId?: string; runId?: string }
  | { type: 'desktopTask'; id: string }
  | { type: 'deleteTask'; source: TaskCenterItem['source']; id: string }
  | { type: 'search' }
  | { type: 'delete'; id: string };
export function App() {
  const [state, setState] = useState<Snapshot>();
  const [locale, setLocaleState] = useState<LocaleCode>(() => readStoredLocale());
  const t = useCallback((key: MessageKey, params?: TranslationParams) => i18n.t(key, params, locale), [locale]);
  const translateText = useCallback((text: string) => i18n.translateText(text, locale), [locale]);
  const autoOpenedLearningRef = useRef(false);
  const stateRef = useRef<Snapshot | undefined>(undefined);
  stateRef.current = state;
  useAgentNotificationMonitor(state);
  const [hostContext, setHostContext] = useState<HostContext>({ mode: 'local', activeHostId: 'local', hostName: '本机 YiSpace', status: 'local' });
  const [hostManagement, setHostManagement] = useState<HostManagementSnapshot>();
  const [showHostMenu, setShowHostMenu] = useState(false);
  const [remoteDirectoryOpen, setRemoteDirectoryOpen] = useState(false);
  const [remoteDirectoryPath, setRemoteDirectoryPath] = useState('');
  const [remoteDirectories, setRemoteDirectories] = useState<{ name: string; path: string }[]>([]);
  const [remoteDirectoryLoading, setRemoteDirectoryLoading] = useState(false);
  const directoryResolver = useRef<((path: string | null) => void) | undefined>(undefined);
  const lastActiveHost = useRef('local');
  useEffect(() => {
    if (lastActiveHost.current === hostContext.activeHostId) return;
    lastActiveHost.current = hostContext.activeHostId;
    setOrdinaryChat('');
    setScheduleView(undefined);
    setLastScheduleId('');
    setDesktopTarget(undefined);
    setPanel(undefined);
    setAgentCard(undefined);
    setContactId('user');
    setTaskType('independent');
    setNav('chats');
    setQuery('');
    setMembers(false);
  }, [hostContext.activeHostId]);
  useEffect(() => {
    let disposed = false;
    const unsubscribe = window.yispace.onHostStatus((context) => {
      setHostContext(context);
      void window.yispace.call<HostManagementSnapshot>('host.get').then((snapshot) => {
        if (!disposed) setHostManagement(snapshot);
      }).catch(() => {});
    });
    void window.yispace.call<HostManagementSnapshot>('host.get').then((snapshot) => {
      if (!disposed) {
        setHostManagement(snapshot);
        setHostContext(snapshot.context);
      }
    }).catch(() => {});
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, []);
  const providerBase = state?.provider.baseUrl;
  useEffect(() => {
    if (providerBase && usesYxCatalog(providerBase))
      void window.yispace.call('provider.models', { baseUrl: providerBase }).catch(() => {});
  }, [providerBase]);
  const [drafts] = useState(() => new Map<string, ChatDraftEntry>());
  useEffect(() => {
    if (!state?.settings.onboarded) {
      drafts.clear();
      return;
    }
    const ids = new Set(state.conversations.map((conversation) => conversation.id));
    for (const id of drafts.keys()) if (!ids.has(id)) drafts.delete(id);
  }, [drafts, state?.conversations, state?.settings.onboarded]);
  const [sidebarWidth, setSidebarWidth] = usePanelSize(state?.settings.sidebarWidth, 290, 'width');
  const [error, setError] = useState('');
  const [nav, setNav] = useState<'chats' | 'contacts' | 'tasks' | 'terminals' | 'connections' | 'plugins'>(
    'chats',
  );
  const [ordinaryChat, setOrdinaryChat] = useState('');
  const [scheduleView, setScheduleView] = useState<{ id: string; name: string; chatId?: string }>();
  const [lastScheduleId, setLastScheduleId] = useState('');
  const scopeId = scheduleView?.id;
  const [desktopTarget, setDesktopTarget] = useState<{ id: string }>();
  const workspaceFiles = useRef<WorkspaceFiles>(null);
  const [contactId, setContactId] = useState('user');
  const [query, setQuery] = useState('');
  const [taskType, setTaskType] = useState<TaskType>('independent');
  const [taskSource, setTaskSource] = useState<TaskSource>('all');
  const [panel, setPanel] = useState<Panel>();
  const [pendingDeepLink, setPendingDeepLink] = useState<YiSpaceDeepLink>();
  const deepLinkSeqRef = useRef(0);
  const openDeepLink = useCallback((rawUrl: string) => {
    const parsed = parseYiSpaceDeepLink(rawUrl);
    if (!parsed) return;
    if (!stateRef.current?.settings.onboarded) {
      setPendingDeepLink(parsed);
      return;
    }
    autoOpenedLearningRef.current = true;
    const id = ++deepLinkSeqRef.current;
    setPanel({ type: 'settings', tab: 'hosts', deepLink: { id, link: parsed }, rev: Date.now() });
  }, []);
  useEffect(() => {
    let disposed = false;
    const unsubscribe = window.yispace.onDeepLink?.((url) => {
      if (!disposed) openDeepLink(url);
    });
    void window.yispace.call<string | null>('deepLink.consume').then((url) => {
      if (!disposed && url) openDeepLink(url);
    }).catch(() => {});
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [openDeepLink]);
  const [messageTarget, setMessageTarget] = useState<{ chatId: string; id: string }>();
  const finishLocate = useCallback(() => setMessageTarget(undefined), []);
  const [deletingTask, setDeletingTask] = useState(false);
  const [importing, setImporting] = useState(false);
  const [agentCard, setAgentCard] = useState<{ id: string; anchor: HTMLElement; conversationId?: string }>();
  const closeAgentCard = useCallback(() => setAgentCard(undefined), []);
  const showAgentCard: OpenAgentCard = (id, anchor, conversationId) =>
    setAgentCard({ id, anchor, conversationId });
  const [members, setMembers] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  useEffect(() => {
    if (!state) return;
    if (!state.settings.onboarded) {
      autoOpenedLearningRef.current = false;
      setScheduleView(undefined);
      setPanel(undefined);
      setShowMenu(false);
      setAgentCard(undefined);
      return;
    }
    if (pendingDeepLink) {
      autoOpenedLearningRef.current = true;
      const id = ++deepLinkSeqRef.current;
      const link = pendingDeepLink;
      setPendingDeepLink(undefined);
      setPanel({ type: 'settings', tab: 'hosts', deepLink: { id, link }, rev: Date.now() });
      return;
    }
    if (!autoOpenedLearningRef.current) {
      autoOpenedLearningRef.current = true;
      if (!state.settings.learning?.accepted) {
        setPanel({ type: 'settings', tab: 'learning', rev: Date.now() });
      }
    }
  }, [pendingDeepLink, state, state?.settings.onboarded, state?.settings.learning?.accepted]);
  useEffect(() => {
    if (!showMenu) return;
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest('.nav-menu, .rail-bottom'))
        setShowMenu(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShowMenu(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [showMenu]);
  useEffect(() => {
    if (!showHostMenu) return;
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest('.host-switcher')) setShowHostMenu(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setShowHostMenu(false); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [showHostMenu]);
  const [windowActive, setWindowActive] = useState(false);
  useEffect(() => {
    let receivedEvent = false;
    let disposed = false;
    const unsubscribe = window.yispace.onWindowActive((active) => {
      receivedEvent = true;
      setWindowActive(active);
    });
    void window.yispace
      .call<boolean>('window.active')
      .then((active) => {
        if (!disposed && !receivedEvent) setWindowActive(active);
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, []);
  const refreshPending = useRef(false);
  const refreshAgain = useRef(false);
  const refresh = useCallback(async () => {
    if (refreshPending.current) {
      refreshAgain.current = true;
      return;
    }
    refreshPending.current = true;
    try {
      do {
        refreshAgain.current = false;
        const next = await window.yispace.call<Snapshot>('snapshot', { omitTraces: true });
        setState(next);
        if (next.hostContext) setHostContext(next.hostContext);
      } while (refreshAgain.current);
    } catch (e) {
      setError(String(e));
    } finally {
      refreshPending.current = false;
    }
  }, []);
  const chooseRemoteDirectory = useCallback(() => new Promise<string | null>((resolve) => {
    directoryResolver.current = resolve;
    const remotePlatform = hostManagement?.remotes.find((host) => host.id === hostContext.activeHostId)?.platform;
    setRemoteDirectoryPath(remotePlatform && remotePlatform !== 'win32' ? '/' : '');
    setRemoteDirectoryOpen(true);
  }), [hostManagement?.remotes, hostContext.activeHostId]);
  useEffect(() => {
    if (!remoteDirectoryOpen) return;
    let disposed = false;
    setRemoteDirectoryLoading(true);
    void window.yispace.call<{ name: string; path: string }[]>('fs.listDirs', remoteDirectoryPath ? { path: remoteDirectoryPath } : {})
      .then((items) => { if (!disposed) setRemoteDirectories(items); })
      .catch((error) => { if (!disposed) setError(error instanceof Error ? error.message : String(error)); })
      .finally(() => { if (!disposed) setRemoteDirectoryLoading(false); });
    return () => { disposed = true; };
  }, [remoteDirectoryOpen, remoteDirectoryPath]);
  const act: Act = useCallback(
    async (method, input) => {
      try {
        if (hostContext.mode === 'remote' && method === 'directory.pick') return await chooseRemoteDirectory();
        let routedInput = input;
        if (hostContext.mode === 'remote' && method === 'conversation.workspace') {
          const path = await chooseRemoteDirectory();
          if (!path) return false;
          routedInput = { id: typeof input === 'string' ? input : (input as { id: string }).id, path };
        }
        const prevSnapshot = stateRef.current;
        const result = await window.yispace.call(method, routedInput);
        observeLearningAction(method, routedInput, result, prevSnapshot);
        await refresh();
        return result;
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return undefined;
      }
    },
    [refresh, hostContext.mode, chooseRemoteDirectory],
  );
  useEffect(() => {
    void refresh();
    return window.yispace.onChanged(() => void refresh());
  }, [refresh]);
  useEffect(() => {
    const preventFileNavigation = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    };
    document.addEventListener('dragover', preventFileNavigation);
    document.addEventListener('drop', preventFileNavigation);
    return () => {
      document.removeEventListener('dragover', preventFileNavigation);
      document.removeEventListener('drop', preventFileNavigation);
    };
  }, []);
  useEffect(() => {
    if (state?.settings.locale) {
      setLocaleState(normalizeLocale(state.settings.locale));
    }
  }, [state?.settings.locale]);
  const changeLocale = useCallback(
    async (next: LocaleCode) => {
      const normalized = normalizeLocale(next);
      setLocaleState(normalized);
      writeStoredLocale(normalized);
      try {
        await window.yispace.call('locale.set', { locale: normalized });
        await refresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [refresh],
  );
  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(''), 10000);
    return () => clearTimeout(timer);
  }, [error]);
  useEffect(() => {
    if (!state) return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      document.documentElement.dataset.theme =
        state.settings.theme === 'system' ? (media.matches ? 'dark' : 'light') : state.settings.theme;
      document.documentElement.style.fontSize = `${state.settings.fontSize}px`;
    };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [state?.settings.theme, state?.settings.fontSize]);
  const allChatList = state?.conversations.filter(chat => chat.scheduleId === scopeId) ?? [];
  const visibleConversations = state?.conversations.filter((x) => !x.archivedAt) ?? [];
  const chatList = allChatList.filter(chat => !chat.archivedAt);
  const requested = scheduleView ? scheduleView.chatId : ordinaryChat;
  const successorId = state?.conversations.find(chat => chat.id === requested && chat.archivedAt)?.successorId;
  const c = chatList.find(chat => chat.id === (successorId || requested)) ??
    (scheduleView ? chatList.reduce<Conversation | undefined>((last, chat) =>
      !last || chat.updatedAt > last.updatedAt ? chat : last, undefined) : undefined);
  const selected = c?.id ?? '';
  useEffect(() => {
    if (selected && selected !== requested) {
      if (scopeId) setScheduleView(view => view && { ...view, chatId: selected });
      else setOrdinaryChat(selected);
      setMembers(false);
    }
  }, [scopeId, selected, requested]);
  function openOrdinaryChat(id?: string) {
    setScheduleView(undefined);
    if (id !== undefined) setOrdinaryChat(id);
    setMembers(false);
    setQuery('');
    setNav('chats');
  }
  function openSchedule(id: string, name: string, chatId?: string, messageId?: string) {
    setLastScheduleId(id);
    setScheduleView({ id, name, chatId });
    setMembers(false);
    setQuery('');
    setNav('chats');
    if (chatId && messageId) setMessageTarget({ chatId, id: messageId });
  }
  function backToSchedules() {
    setScheduleView(undefined);
    setMembers(false);
    setQuery('');
    setPanel(undefined);
    setTaskType('scheduled');
    setNav('tasks');
  }
  function openChat(id: string) {
    const chat = state?.conversations.find(chat => chat.id === id);
    if (chat?.scheduleId) openSchedule(chat.scheduleId, state?.schedules.find(j => j.id === chat.scheduleId)?.name ?? chat.name, id);
    else openOrdinaryChat(id);
  }
  const showIndependentTasks = nav === 'tasks' && taskType === 'independent';
  const notifications = useMemo(() => taskNotifications(state), [state]);
  const taskTypeSwitch = nav === 'tasks' && (
    <TaskTypeSwitch value={taskType} onChange={setTaskType} notifications={notifications} />
  );
  const taskItems = useMemo(
    () => state && showIndependentTasks ? taskCenterItems(state, query) : [],
    [state, showIndependentTasks, query],
  );
  const source = state?.acpTasks.length ? taskSource : 'all';
  const taskGroups = {
    all: taskItems,
    desktop: taskItems.filter(item => item.source === 'desktop'),
    chat: taskItems.filter(item => item.source === 'chat'),
  };
  const desktopTask = panel?.type === 'desktopTask' ? state?.acpTasks.find(task => task.id === panel.id) : undefined;
  const viewedTaskId = panel?.type === 'task'
    ? panel.taskId ?? state?.runs.find(run => run.id === panel.runId)?.taskId
    : undefined;
  const viewedResult = desktopTask ? notifications.desktop.get(desktopTask.id)
    : viewedTaskId ? notifications.chat.get(viewedTaskId) : undefined;
  useEffect(() => {
    if (windowActive && viewedResult) void act('task.readResults', [viewedResult]);
  }, [windowActive, viewedResult, act]);
  const taskActor = desktopTask && [desktopTask.creatorId, desktopTask.targetId].find(id =>
    state?.terminals.some(record => record.id === id && !record.archivedAt && record.mode === 'acp' && record.projectId === desktopTask.projectId));
  function openTask(item: TaskCenterItem) {
    setPanel(item.source === 'desktop' ? { type: 'desktopTask', id: item.task.id } : { type: 'task', taskId: item.task.id });
  }
  function requestTaskDeletion(item: TaskCenterItem) {
    setPanel({ type: 'deleteTask', source: item.source, id: item.task.id });
  }
  const deletionTarget = panel?.type === 'deleteTask' && state
    ? taskDeletionInfo(state, panel.source, panel.id) : undefined;
  const agent = state?.agents.find((x) => x.id === contactId && !x.deleted);
  const cardAgent = state?.agents.find((x) => x.id === agentCard?.id);
  const summaries = useMemo(
    () => summarizeConversations(state?.conversations ?? [], state?.messages ?? []),
    [state?.conversations, state?.messages],
  );
  const unreadCount = notificationCount(visibleConversations.filter(chat => !chat.scheduleId), summaries);
  const lastSeq = summaries.get(selected)?.last?.seq ?? 0;
  useEffect(() => {
    if (state?.settings.onboarded && c && nav === 'chats' && windowActive && !panel && c.readSeq < lastSeq)
      void act('conversation.read', { id: c.id, seq: lastSeq });
  }, [state?.settings.onboarded, c?.id, c?.readSeq, lastSeq, nav, windowActive, panel, act]);
  async function direct(a: Agent) {
    const conversation = await act('conversation.direct', a.id);
    if (conversation) {
      openOrdinaryChat(conversation.id);
    }
  }
  async function switchHost(id: string) {
    setShowHostMenu(false);
    try {
      const context = await window.yispace.call<HostContext>('host.switch', id);
      if (id !== 'local') trackLearning('remote_host_connect');
      setHostContext(context);
      const snapshot = await window.yispace.call<HostManagementSnapshot>('host.get');
      setHostManagement(snapshot);
      if (context.status === 'online' || context.mode === 'local') await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  function closeRemoteDirectory(path: string | null) {
    setRemoteDirectoryOpen(false);
    directoryResolver.current?.(path);
    directoryResolver.current = undefined;
  }
  return (
    <I18nProvider locale={locale} onChangeLocale={changeLocale}>
      <div className="titlebar">
        <span className="titlebar-brand">
          YiSpace {(locale === 'zh-CN' || locale === 'zh-TW') && <span className="titlebar-sub">{t('login.brandSub')}</span>}
          {state?.appVersion && (
            <span className="titlebar-version" aria-label={t('app.currentVersionAria', { version: state.appVersion })}>
              v{state.appVersion}
            </span>
          )}
          {hostContext.mode === 'remote' && (
            <span className={`titlebar-host ${hostContext.status}`}>
              <HostAvatar value={hostContext.avatar} size={18} />
              <span className={`host-status-dot ${hostContext.status}`} />
              <span className="titlebar-host-name">{t('app.remotePrefix', { name: hostContext.hostName })}</span>
              <button type="button" onClick={() => void switchHost('local')}>{t('app.switchToLocal')}</button>
            </span>
          )}
        </span>
        <div className="window-controls">
          <IconButton title={t('app.window.minimize')} onClick={() => void act('window.minimize')}>
            <Minus size={16} />
          </IconButton>
          <IconButton title={t('app.window.maximize')} onClick={() => void act('window.maximize')}>
            <Square size={13} />
          </IconButton>
          <IconButton title={t('app.window.closeToTray')} onClick={() => void act('window.close')}>
            <X size={19} />
          </IconButton>
        </div>
      </div>
      {hostContext.mode === 'remote' && hostContext.status !== 'online' && (
        <div className={`remote-connection-banner ${hostContext.status}`} role="status">
          <span>
            {hostContext.status === 'revoked'
              ? t('app.remote.revoked', { name: hostContext.hostName })
              : t('app.remote.disconnected', { name: hostContext.hostName, attempt: hostContext.attempt ? t('app.remote.attempt', { count: hostContext.attempt }) : '' })}
          </span>
          {hostContext.status !== 'revoked' && <button onClick={() => void window.yispace.call('host.remote.reconnect', hostContext.activeHostId).catch((reason) => setError(String(reason)))}>{t('app.remote.reconnectNow')}</button>}
          <button onClick={() => void switchHost('local')}>{t('app.switchToLocal')}</button>
        </div>
      )}
      {error && (
        <div className="toast" role="alert">
          <span>{translateText(error)}</span>
          <IconButton title={t('app.toast.close')} onClick={() => setError('')}>
            <X size={18} />
          </IconButton>
        </div>
      )}
      {!state ? (
        <Empty title={t('app.opening')} />
      ) : !state.settings.onboarded ? (
        <main className="onboarding">
          <LoginPage state={state} act={act} />
        </main>
      ) : (
        <main className="app-shell">
          <aside className="rail">
            <div className="host-switcher">
              <button
                type="button"
                className={`brand-mark host-switcher-btn ${hostContext.mode === 'remote' ? `remote-${hostContext.status}` : ''}`}
                title={t('app.host.currentTitle', { name: hostContext.hostName })}
                aria-label={t('app.host.switchAria')}
                aria-expanded={showHostMenu}
                onClick={() => setShowHostMenu((open) => !open)}
              >
                <HostAvatar value={hostContext.avatar} size={44} />
                <span className="host-switch-chevron" aria-hidden="true"><ChevronDown size={11} /></span>
              </button>
              {showHostMenu && (
                <div className="host-switch-menu" role="menu">
                  <div className="host-switch-header">
                    <strong>{t('app.host.spaceTitle')}</strong>
                    <span className={`host-switch-mode-tag ${hostContext.mode}`}>
                      {hostContext.mode === 'local' ? t('app.host.local') : t('app.host.remote')}
                    </span>
                  </div>
                  <button
                    type="button"
                    className={`host-switch-item ${hostContext.mode === 'local' ? 'active' : ''}`}
                    role="menuitem"
                    onClick={() => void switchHost('local')}
                  >
                    <div className="host-avatar-status-wrap">
                      <HostAvatar value={hostManagement?.settings.avatar} size={34} />
                      <span className="host-avatar-dot local" />
                    </div>
                    <span className="host-switch-item-text">
                      <b>{hostManagement?.settings.name || '本机 YiSpace'}</b>
                      <small>
                        {hostManagement?.serverStatus === 'online'
                          ? `本机 · 已开放 :${hostManagement.settings.port}`
                          : '本机空间'}
                      </small>
                    </span>
                    {hostContext.mode === 'local' && <Check size={15} className="host-switch-check" />}
                  </button>
                  {(hostManagement?.remotes ?? []).length > 0 && (
                    <div className="host-switch-group">
                      <div className="host-switch-group-label">其他 YiSpace 主机</div>
                      {(hostManagement?.remotes ?? []).map((host) => (
                          <button
                            key={host.id}
                            type="button"
                            className={`host-switch-item ${hostContext.activeHostId === host.id ? 'active' : ''}`}
                            role="menuitem"
                            onClick={() => void switchHost(host.id)}
                          >
                            <div className="host-avatar-status-wrap">
                              <HostAvatar value={host.avatar || 'host:desktop'} size={34} />
                              <span className={`host-avatar-dot ${host.status}`} />
                            </div>
                            <span className="host-switch-item-text">
                              <b>{host.name}</b>
                              <small>
                                {formatHostAddress(host.url)} ·{' '}
                                {host.status === 'online'
                                  ? `在线${host.latencyMs !== undefined ? ` ${host.latencyMs}ms` : ''}`
                                  : host.status === 'connecting'
                                    ? '连接中'
                                    : host.status === 'reconnecting'
                                      ? '重连中'
                                      : host.status === 'revoked'
                                        ? '需重新配对'
                                        : '离线'}
                              </small>
                            </span>
                            {hostContext.activeHostId === host.id && <Check size={15} className="host-switch-check" />}
                          </button>
                      ))}
                    </div>
                  )}
                  <div className="host-switch-divider" />
                  <button
                    type="button"
                    className="host-switch-action"
                    role="menuitem"
                    onClick={() => {
                      setShowHostMenu(false);
                      setPanel({ type: 'settings', tab: 'hosts', autoOpenPair: true });
                    }}
                  >
                    <Plus size={15} aria-hidden="true" /> 配对其他YiSpace主机
                  </button>
                  <button
                    type="button"
                    className="host-switch-action"
                    role="menuitem"
                    onClick={() => {
                      setShowHostMenu(false);
                      setPanel({ type: 'settings', tab: 'hosts' });
                    }}
                  >
                    <Settings size={15} aria-hidden="true" /> 主机与多端设置
                  </button>
                  <button
                    type="button"
                    className="host-switch-action"
                    role="menuitem"
                    onClick={() => {
                      setShowHostMenu(false);
                      void act('link.open', USER_CONSOLE_URL);
                    }}
                  >
                    <ExternalLink size={15} aria-hidden="true" /> {t('app.host.openConsole')}
                  </button>
                  <button
                    type="button"
                    className="host-switch-action"
                    role="menuitem"
                    onClick={() => {
                      setShowHostMenu(false);
                      void act('link.open', DEFAULT_WEB_ORIGIN);
                    }}
                  >
                    <ExternalLink size={15} aria-hidden="true" /> {t('app.host.openWebsite')}
                  </button>
                </div>
              )}
            </div>
            <nav>
              <IconButton
                title={t('app.nav.chats')}
                active={nav === 'chats'}
                onClick={() => {
                  openOrdinaryChat();
                }}
              >
                <MessageCircle size={26} />
                <UnreadBadge count={unreadCount} />
              </IconButton>
              <IconButton
                title={t('app.nav.contacts')}
                active={nav === 'contacts'}
                onClick={() => {
                  setNav('contacts');
                  setQuery('');
                }}
              >
                <ContactRound size={26} />
              </IconButton>
              <IconButton
                title={t('app.nav.terminals')}
                active={nav === 'terminals'}
                onClick={() => {
                  setNav('terminals');
                  setPanel(undefined);
                }}
              >
                <TerminalSquare size={25} />
              </IconButton>
              <IconButton
                title={t('app.nav.tasks')}
                active={nav === 'tasks'}
                onClick={() => {
                  setPanel(undefined);
                  setNav('tasks');
                  setTaskSource('all');
                  trackLearning('tasks_browse');
                  setQuery('');
                }}
              >
                <ListTodo size={25} />
                <TaskResultBadge count={notifications.total} />
              </IconButton>
              <IconButton
                title={t('app.nav.connections')}
                active={nav === 'connections'}
                onClick={() => {
                  setNav('connections');
                  setPanel(undefined);
                }}
              >
                <Plug size={25} />
              </IconButton>
              <IconButton title={t('app.nav.plugins')} active={nav==='plugins'} onClick={()=>{setNav('plugins');setPanel(undefined);}}><Puzzle size={25}/></IconButton>
            </nav>
            <div className="rail-bottom">
              {state.provider.hasKey && usesYxCatalog(state.provider.baseUrl) && (
                <YxUsageMenu key={state.provider.revision} revision={state.provider.revision} act={act} />
              )}
              <IconButton title={t('app.nav.settingsMenu')} active={showMenu} onClick={() => setShowMenu(!showMenu)}>
                <Settings size={24} />
              </IconButton>
            </div>
            {showMenu && (
              <div className="nav-menu">
                <button
                  type="button"
                  onClick={() => {
                    setPanel({ type: 'settings' });
                    setShowMenu(false);
                  }}
                >
                  <Settings size={16} aria-hidden="true" />
                  <span>{t('app.menu.settings')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPanel({ type: 'settings', tab: 'about' });
                    setShowMenu(false);
                  }}
                >
                  <Download size={16} aria-hidden="true" />
                  <span>{t('app.menu.about')}</span>
                </button>
                <div className="nav-menu-divider" />
                <button
                  type="button"
                  className="nav-menu-danger"
                  disabled={loggingOut}
                  onClick={async () => {
                    setLoggingOut(true);
                    try {
                      if (await act('provider.logout')) {
                        setShowMenu(false);
                        setPanel(undefined);
                        setNav('chats');
                      }
                    } finally {
                      setLoggingOut(false);
                    }
                  }}
                >
                  <LogOut size={16} aria-hidden="true" />
                  <span>{loggingOut ? t('app.menu.loggingOut') : t('app.menu.logout')}</span>
                </button>
              </div>
            )}
          </aside>
          <TerminalPage manageSsh={() => setPanel({ type: 'settings', tab: 'ssh' })} workspaceFiles={workspaceFiles} state={state} act={act} active={nav === 'terminals'} target={desktopTarget} openChat={openChat} />
          <ConnectionsPage
            state={state}
            act={act}
            active={nav === 'connections'}
            onOpenConversation={openChat}
            onOpenDesktop={id => { setDesktopTarget({ id }); setNav('terminals'); }}
          />
          {nav === 'tasks' && taskType === 'scheduled' && (
            <SchedulesPage
              state={state}
              act={act}
              open={openSchedule}
              initialSelected={lastScheduleId}
              sidebarWidth={sidebarWidth}
              sidebarHeader={taskTypeSwitch}
              notifications={notifications}
            />
          )}
          <PluginsPage projects={state.terminalProjects} plugins={state.plugins ?? []} autoStart={!!state.settings.autoStartBuiltinPlugins} act={act} active={nav==='plugins'}/>
          {(nav === 'chats' || nav === 'contacts' || showIndependentTasks) && (
            <>
              <aside className="sidebar" style={{ width: sidebarWidth }}>
                {taskTypeSwitch}
                {nav === 'chats' && scheduleView && <header className="schedule-chat-header">
                  <div><small>定时任务会话</small><strong title={scheduleView.name}>{scheduleView.name}</strong></div>
                  <button type="button" aria-label="返回定时任务" onClick={() => backToSchedules()}>返回</button>
                </header>}
                <div className="sidebar-search">
                  <label className="search-box">
                    <Search size={17} />
                    <input
                      aria-label={nav === 'tasks' ? '搜索任务' : '搜索会话或联系人'}
                      placeholder={nav === 'tasks' ? '搜索任务、会话或项目' : '搜索'}
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  </label>
                  {nav !== 'tasks' && !(nav === 'chats' && scheduleView) && <IconButton
                    title={nav === 'contacts' ? '添加联系人' : '创建群聊'}
                    onClick={() => setPanel({ type: nav === 'contacts' ? 'agent' : 'group' })}
                  >
                    <Plus size={20} />
                  </IconButton>}
                </div>
                {nav === 'contacts' ? (
                  <>
                    <button className="sidebar-action" onClick={() => setPanel({ type: 'agent' })}>
                      <ContactRound size={21} />
                      新增 AI 联系人
                    </button>
                    <div className="sidebar-list contact-list">
                      {agentPresets.some(p => !state.agents.some(a => !a.deleted && a.presetId === p.id)) && (
                        <details>
                          <summary className="sidebar-action">恢复默认联系人</summary>
                          {agentPresets.filter(p => !state.agents.some(a => !a.deleted && a.presetId === p.id)).map(p => (
                            <button className="list-item" key={p.id} onClick={async () => {
                              const restored = await act('agent.restorePreset', p.id);
                              if (restored) setContactId(restored.id);
                            }}>
                              <Avatar value={'builtin:' + p.id} size={36} />
                              <span className="list-text"><strong>{p.name}</strong><small>恢复联系人</small></span>
                            </button>
                          ))}
                        </details>
                      )}
                      <button
                        data-contact-id="user"
                        className={`list-item self-contact ${contactId === 'user' ? 'selected' : ''}`}
                        onClick={() => setContactId('user')}
                      >
                        <Avatar value={userProfile(state.settings).avatar} size={36} />
                        <span className="list-text">
                          <strong>
                            {userProfile(state.settings).name}
                            {userProfile(state.settings).name !== '我' && (
                              <span className="self-contact-tag">我</span>
                            )}
                          </strong>
                          <small>{userProfile(state.settings).description || '编辑我的资料'}</small>
                        </span>
                      </button>
                      <div className="section-label">
                        AI 伙伴 · {state.agents.filter((x) => !x.deleted).length}
                      </div>
                      {state.agents
                        .filter((x) => !x.deleted && x.name.toLowerCase().includes(query.toLowerCase()))
                        .map((a) => (
                          <button
                            key={a.id}
                            className={`list-item ${a.id === contactId ? 'selected' : ''}`}
                            onClick={() => setContactId(a.id)}
                          >
                            <Avatar value={a.avatar} size={36} />
                            <span className="list-text">
                              <strong>{a.name}</strong>
                              <small title={a.description}>
                                {a.description || (!a.model ? '模型待配置' : a.model)}
                              </small>
                            </span>
                          </button>
                        ))}
                    </div>
                  </>
                ) : nav === 'tasks' ? (
                  <TaskSidebar groups={taskGroups} open={openTask} remove={requestTaskDeletion} hasDesktop={state.acpTasks.length > 0}
                    notifications={notifications} markRead={keys => void act('task.readResults', keys)}
                    source={source} select={setTaskSource} />
                ) : (
                  <ConversationList
                    key={scopeId ?? 'ordinary'}
                    state={state}
                    conversations={chatList}
                    selected={selected}
                    query={query}
                    summaries={summaries}
                    act={act}
                    onAvatar={(chat, anchor) => {
                      if (chat.kind === 'group') setMembers(true);
                      else showAgentCard(chat.members[0], anchor, chat.id);
                    }}
                    onSelect={(chat) => {
                      if (scheduleView) setScheduleView({ ...scheduleView, chatId: chat.id });
                      else setOrdinaryChat(chat.id);
                      setMembers(false);
                      const seq = summaries.get(chat.id)?.last?.seq ?? 0;
                      if (chat.readSeq < seq) void act('conversation.read', { id: chat.id, seq });
                    }}
                    onContacts={scheduleView ? undefined : () => setNav('contacts')}
                  />
                )}
              </aside>
              <Splitter
                axis="width"
                size={sidebarWidth}
                onChange={setSidebarWidth}
                onSave={(sidebarWidth) => void act('layout.save', { sidebarWidth })}
              />
              <section className="main-content">
                {nav === 'contacts' ? (
                  contactId === 'user' ? (
                    <SelfProfile profile={userProfile(state.settings)} act={act} />
                  ) : agent ? (
                    <div className="contact-detail">
                      <div className="contact-heading">
                        <button
                          className="avatar-button"
                          aria-label={`${agent.name}头像`}
                          onClick={(e) => showAgentCard(agent.id, e.currentTarget)}
                        >
                          <Avatar value={agent.avatar} size={76} />
                        </button>
                        <div>
                          <h1>{agent.name}</h1>
                          <p>{agent.description || '你的 AI 联系人'}</p>
                          <small>ID · {agent.id.slice(0, 8)}</small>
                        </div>
                        <IconButton
                          title="编辑联系人"
                          onClick={() => setPanel({ type: 'agent', id: agent.id })}
                        >
                          <Pencil size={20} />
                        </IconButton>
                      </div>
                      <div className="profile-rows">
                        <div>
                          <span>使用模型</span>
                          <strong>
                            {agent.model || '待配置'} · {reasoningLabel(agent.reasoningEffort)}
                          </strong>
                        </div>
                        <div>
                          <span>人格</span>
                          <p>{agent.personality || '尚未设置人格指令'}</p>
                        </div>
                        <div>
                          <span>工作目录</span>
                          <p className="path">{agent.workspace}</p>
                        </div>
                        <div>
                          <span>长期记忆</span>
                          <button
                            className="text-button"
                            onClick={() => setPanel({ type: 'memory', agentId: agent.id })}
                          >
                            {agent.memoryEnabled ? '已启用' : '已停用'} ·{' '}
                            {state.memories.filter((x) => x.agentId === agent.id).length} 条
                            <ChevronRight size={16} />
                          </button>
                        </div>
                        <div>
                          <span>共同群聊</span>
                          <strong>
                            {
                              state.conversations.filter(
                                (x) => x.kind === 'group' && x.members.includes(agent.id),
                              ).length
                            }{' '}
                            个
                          </strong>
                        </div>
                      </div>
                      <div className="contact-actions">
                        <button className="primary" onClick={() => void direct(agent)}>
                          <MessageCircle size={19} />
                          发消息
                        </button>
                        <button onClick={() => setPanel({ type: 'group' })}>
                          <Users size={19} />
                          加入群聊
                        </button>
                        <button
                          onClick={() => {
                            setNav('tasks');
                            setTaskType('independent');
                            setQuery('');
                            setTaskSource('all');
                            const t = state.tasks.filter((x) => x.agentId === agent.id).at(-1);
                            if (t) setPanel({ type: 'task', taskId: t.id });
                          }}
                        >
                          <ListTodo size={19} />
                          相关任务
                        </button>
                        <IconButton
                          title="删除联系人"
                          onClick={() => setPanel({ type: 'delete', id: agent.id })}
                        >
                          <Trash2 size={18} />
                        </IconButton>
                      </div>
                      {(!agent.model || !state.provider.hasKey) && (
                        <p className="notice">
                          这是联系人草稿。
                          <button className="text-button" onClick={() => setPanel({ type: 'settings', tab: 'provider' })}>
                            配置模型供应商
                          </button>
                          后即可开始工作。
                        </p>
                      )}
                    </div>
                  ) : (
                    <Empty
                      title="认识你的下一位伙伴"
                      detail="为 AI 设置姓名、人格和工作目录，从一段对话开始协作。"
                    >
                      <button className="primary" onClick={() => setPanel({ type: 'agent' })}>
                        <Plus size={17} />
                        添加 AI 联系人
                      </button>
                    </Empty>
                  )
                ) : nav === 'tasks' ? (
                  <TaskOverview items={taskGroups[source]} open={openTask} notifications={notifications} filtered={!!query.trim() || source !== 'all'}
                    remove={requestTaskDeletion} />
                ) : c ? (
                  <Chat
                    drafts={drafts}
                    key={c.id}
                    state={state}
                    conversation={c}
                    targetId={messageTarget?.chatId === c.id ? messageTarget.id : undefined}
                    locate={(id) => setMessageTarget({ chatId: c.id, id })}
                    finishLocate={finishLocate}
                    act={act}
                    open={setPanel}
                    showAgentCard={(id, anchor) => showAgentCard(id, anchor, c.id)}
                    members={members}
                    setMembers={setMembers}
                  />
                ) : scheduleView ? (
                  <Empty title="该定时任务暂无会话" detail="任务执行后，可在这里查看对话。" />
                ) : (
                  <Empty
                    title="YiSpace · 你的 AI 伙伴在这里"
                    detail="从通讯录开启单聊，或邀请多位伙伴一起完成任务。"
                  >
                    <button
                      className="primary"
                      onClick={() => {
                        setNav('contacts');
                        if (!state.agents.some((x) => !x.deleted)) setPanel({ type: 'agent' });
                      }}
                    >
                      <Plus size={17} />
                      开始协作
                    </button>
                  </Empty>
                )}
              </section>
            </>
          )}
        </main>
      )}
      {state?.settings.onboarded && panel && (
        <Modal
          wide={['settings', 'group', 'search', 'task'].includes(panel.type)}
          hideHeader={panel.type === 'settings'}
          className={panel.type === 'task' ? 'task-modal' : panel.type === 'desktopTask' ? 'desktop-task-modal' : panel.type === 'settings' ? 'settings-modal' : ''}
          title={
            {
              agent: panel.type === 'agent' && panel.id ? '编辑 AI 联系人' : '添加 AI 联系人',
              group:
                panel.type === 'group' && panel.id
                  ? panel.mode === 'remove'
                    ? '移除群成员'
                    : '新增群成员'
                  : '发起群聊',
              settings: t('settings.title'),
              memory: '长期记忆',
              task: '任务与执行过程',
              desktopTask: '桌面端委派详情',
              deleteTask: '删除任务',
              search: '聊天记录搜索',
              delete: '删除联系人',
            }[panel.type]
          }
          onClose={() => {
            if (!importing && !deletingTask) setPanel(undefined);
          }}
        >
          {panel.type === 'agent' && (
            <AgentForm
              state={state}
              agent={state.agents.find((x) => x.id === panel.id)}
              act={act}
              onDone={() => setPanel(undefined)}
            />
          )}
          {panel.type === 'group' && (
            <GroupForm
              onBusy={setImporting}
              key={panel.id ? `${panel.id}:${panel.mode}` : 'create'}
              mode={panel.mode ?? 'create'}
              state={state}
              conversation={state.conversations.find((x) => x.id === panel.id)}
              act={act}
              onDone={(id) => {
                setPanel(undefined);
                if (id) {
                  openChat(id);
                }
              }}
            />
          )}
          {panel.type === 'settings' && (
            <SettingsPanel
              state={state}
              act={act}
              initial={panel.tab}
              rev={panel.rev}
              autoOpenPair={panel.autoOpenPair}
              deepLink={panel.deepLink}
              onClose={() => {
                if (!importing && !deletingTask) setPanel(undefined);
              }}
            />
          )}
          {panel.type === 'memory' && (
            <MemoryPanel
              state={state}
              agentId={panel.agentId}
              conversationId={panel.conversationId}
              act={act}
            />
          )}
          {panel.type === 'task' && (
            <TaskDetail
              key={`${panel.taskId ?? ''}:${panel.runId ?? ''}`}
              state={state}
              taskId={panel.taskId}
              runId={panel.runId}
              onDelete={(id) => setPanel({ type: 'deleteTask', source: 'chat', id })}
              act={act}
            />
          )}
          {panel.type === 'desktopTask' && (desktopTask ? (
            <AcpTaskDetail key={desktopTask.id} task={desktopTask} state={state} actorId={taskActor}
              onDelete={() => setPanel({ type: 'deleteTask', source: 'desktop', id: desktopTask.id })}
              open={record => { setPanel(undefined); setDesktopTarget({ id: record.id }); setNav('terminals'); }}
              openChat={id => { setPanel(undefined); openChat(id); }}
              showChatTask={taskId => setPanel({ type: 'task', taskId })} />
          ) : <p className="muted">该委派任务已删除。</p>)}
          {panel.type === 'deleteTask' && (
            <div className="form-content">
              {deletionTarget ? (
                <>
                  <p className="task-delete-goal">{deletionTarget.title}</p>
                  <p className="muted">{deletionTarget.blocked ?? deletionTarget.description}</p>
                </>
              ) : (
                <p>该任务已删除。</p>
              )}
              <div className="row end">
                <button disabled={deletingTask} onClick={() => setPanel(undefined)}>
                  取消
                </button>
                <button
                  className="danger"
                  disabled={deletingTask || !deletionTarget || !!deletionTarget.blocked}
                  onClick={async () => {
                    if (!deletionTarget || deletionTarget.blocked) return;
                    setDeletingTask(true);
                    try {
                      if (await act(deletionTarget.method, deletionTarget.id)) setPanel(undefined);
                    } finally {
                      setDeletingTask(false);
                    }
                  }}
                >
                  确认删除
                </button>
              </div>
            </div>
          )}
          {panel.type === 'search' && (
            <SearchPanel
              state={state}
              conversationId={c?.id}
              conversations={chatList}
              showAgentCard={showAgentCard}
              onLocate={(message) => {
                openChat(message.conversationId);
                setPanel(undefined);
                setMessageTarget({ chatId: message.conversationId, id: message.id });
              }}
            />
          )}
          {panel.type === 'delete' && (
            <div className="form-content">
              <p>
                删除「{state.agents.find((x) => x.id === panel.id)?.name}
                」会停止其活动执行，并从群聊移除。已有{' '}
                {state.conversations.filter((x) => x.members.includes(panel.id)).length} 个关联会话、
                {state.tasks.filter((x) => x.agentId === panel.id).length} 个任务。
              </p>
              <p className="muted">
                历史消息保留发送者信息，工作文件保留。若正在运行，请等待取消确认后再次删除。
              </p>
              <button
                className="danger"
                onClick={async () => {
                  if (await act('agent.delete', panel.id)) setPanel(undefined);
                }}
              >
                确认删除联系人
              </button>
            </div>
          )}
        </Modal>
      )}
      {state && agentCard && cardAgent && (
        <AgentCard
          key={cardAgent.id}
          agent={cardAgent}
          state={state}
          anchor={agentCard.anchor}
          conversationId={agentCard.conversationId}
          act={act}
          onClose={closeAgentCard}
          onEdit={() => {
            closeAgentCard();
            setQuery('');
            setContactId(cardAgent.id);
            setNav('contacts');
            setPanel({ type: 'agent', id: cardAgent.id });
          }}
          onMessage={() => {
            closeAgentCard();
            setPanel(undefined);
            setQuery('');
            void direct(cardAgent);
          }}
          onMemory={() => {
            closeAgentCard();
            setPanel({ type: 'memory', agentId: cardAgent.id });
          }}
        />
      )}
      {state && <UpdateNotice update={state.update} currentVersion={state.appVersion} act={act} />}
      {state?.settings.onboarded && (
        <InAppNotificationStack
          onOpenChat={(chatId) => {
            setPanel(undefined);
            openChat(chatId);
          }}
          onOpenTerminal={(terminalId) => {
            setPanel(undefined);
            setDesktopTarget({ id: terminalId });
            setNav('terminals');
          }}
        />
      )}
      {state?.settings.onboarded && (
        <LearningCelebrationToast
          onOpenChecklist={(taskCode) => {
            void selectLearningTask(taskCode).then(() => refresh());
            setPanel({ type: 'settings', tab: 'learning', rev: Date.now() });
          }}
        />
      )}
      {remoteDirectoryOpen && (
        <Modal title="选择远程工作目录" onClose={() => closeRemoteDirectory(null)}>
          <div className="remote-directory-picker">
            <div className="remote-directory-path">
              <button disabled={!remoteDirectoryPath} title="返回上级目录" onClick={() => {
                const separator = remoteDirectoryPath.includes('\\') ? '\\' : '/';
                const trimmed = remoteDirectoryPath.replace(/[\\/]+$/, '');
                const split = trimmed.lastIndexOf(separator);
                if (separator === '\\' && /^[A-Za-z]:\\[^\\]+$/.test(remoteDirectoryPath)) setRemoteDirectoryPath(remoteDirectoryPath.slice(0, 3));
                else setRemoteDirectoryPath(split <= (separator === '\\' ? 1 : 0) ? '' : trimmed.slice(0, split));
              }}><ChevronLeft size={15} /> 上一级</button>
              <span>{remoteDirectoryPath || '此电脑 / 根目录'}</span>
            </div>
            {remoteDirectoryLoading ? <p className="muted">正在读取目录…</p> : remoteDirectories.length ? (
              <div className="remote-directory-list">
                {remoteDirectories.map((entry) => (
                  <button key={entry.path} onClick={() => setRemoteDirectoryPath(entry.path)}>
                    <FolderOpen size={16} /> {entry.name}
                  </button>
                ))}
              </div>
            ) : <p className="muted">此目录下没有子文件夹。</p>}
            <div className="button-row">
              <button onClick={() => closeRemoteDirectory(null)}>取消</button>
              <button className="primary" disabled={!remoteDirectoryPath || remoteDirectoryLoading} onClick={() => closeRemoteDirectory(remoteDirectoryPath)}>选择此目录</button>
            </div>
          </div>
        </Modal>
      )}
    </I18nProvider>
  );
}

function Chat({
  targetId,
  locate,
  finishLocate,
  drafts,
  state,
  conversation: c,
  act,
  open,
  showAgentCard,
  members,
  setMembers,
}: {
  targetId?: string;
  locate: (id: string) => void;
  finishLocate: () => void;
  state: Snapshot;
  conversation: Conversation;
  drafts: Map<string, ChatDraftEntry>;
  act: Act;
  open: (panel: Panel) => void;
  showAgentCard: OpenAgentCard;
  members: boolean;
  setMembers: (value: boolean) => void;
}) {
  const [draftEntry] = useState(() => {
    const existing = drafts.get(c.id);
    if (existing) return existing;
    const created = new ChatDraftEntry();
    drafts.set(c.id, created);
    return created;
  });
  const pluginKey = selectionKey(state, { conversationId: c.id });
  const sending = useSyncExternalStore(draftEntry.subscribe, () => draftEntry.read().sending);
  const hasDraftFiles = useSyncExternalStore(draftEntry.subscribe, () => draftEntry.read().draft.attachments.length > 0);
  const [editorReset, resetEditor] = useState(0);
  const [rewind, setRewind] = useState<{ message: Message; lastSeq: number; count: number }>();
  const [rewinding, setRewinding] = useState(false);
  const [avatarMenu, setAvatarMenu] = useState<{ id: string; x: number; y: number }>();
  const [memberQuery, setMemberQuery] = useState('');
  const [exporting, setExporting] = useState(false);
  const membersTrigger = useRef<HTMLButtonElement>(null);
  function avatarContext(e: React.MouseEvent, id: string) {
    if (id === 'user') return;
    e.preventDefault();
    setAvatarMenu({
      id,
      x: Math.min(e.clientX, window.innerWidth - 140),
      y: Math.min(e.clientY, window.innerHeight - 60),
    });
  }
  useEffect(() => {
    const close = () => setAvatarMenu(undefined);
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', key);
    };
  }, []);
  const [importingFiles, setImportingFiles] = useState(false);
  const importing = useRef(false);
  const [attachmentError, setAttachmentError] = useState('');
  const [draggingFiles, setDraggingFiles] = useState(false);
  const dragDepth = useRef(0);
  const [composerHeight, setComposerHeight] = usePanelSize(state.settings.composerHeight, 210, 'height');
  const membersWidth = useSavedPanelWidth(state.settings, act, 'members', 320, {
    min: 300,
    max: 520,
    fraction: 0.42,
  });
  const [uncertain, setUncertain] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  function appendFiles(files: Attachment[]) {
    const current = draftEntry.read().draft.attachments;
    draftEntry.edit({
      attachments: [...current, ...files.filter((f) => !current.some((a) => a.id === f.id))],
    });
  }
  async function importFiles(files: File[]) {
    if (importing.current || !files.length) return;
    if (draftEntry.read().draft.replyTo) {
      setAttachmentError('请先完成或取消当前请求回复，再添加文件');
      return;
    }
    if (draftEntry.read().draft.attachments.length + files.length > 10) {
      setAttachmentError('一条消息最多 10 个附件');
      return;
    }
    importing.current = true;
    setImportingFiles(true);
    setAttachmentError('');
    try {
      const sources = await attachmentSources(files);
      const result = await act('attachment.import', sources);
      if (result) appendFiles(result);
    } catch (error) {
      setAttachmentError(error instanceof Error ? error.message : '文件导入失败');
    } finally {
      importing.current = false;
      setImportingFiles(false);
    }
  }
  async function pickFiles() {
    if (importing.current) return;
    importing.current = true;
    setImportingFiles(true);
    try {
      const files = await act('attachment.pick', { remaining: 10 - draftEntry.read().draft.attachments.length });
      if (files) appendFiles(files);
    } finally {
      importing.current = false;
      setImportingFiles(false);
    }
  }
  async function pasteClipboard() {
    if (importing.current) return;
    importing.current = true;
    setImportingFiles(true);
    setAttachmentError('');
    const { text: draft, replyTo, attachments } = draftEntry.read().draft;
    const start = input.current?.selectionStart ?? draft.length;
    const end = input.current?.selectionEnd ?? start;
    try {
      const result = await act('attachment.clipboard', { remaining: replyTo ? 0 : 10 - attachments.length });
      if (result?.attachments?.length) appendFiles(result.attachments);
      else if (result?.text) {
        const current = draftEntry.read().draft;
        draftEntry.edit(replaceDraftRange(current.text, current.agentMentions, start, end, result.text, current.capabilityMentions));
        requestAnimationFrame(() => {
          input.current?.focus();
          input.current?.setSelectionRange(start + result.text.length, start + result.text.length);
        });
      }
    } finally {
      importing.current = false;
      setImportingFiles(false);
    }
  }
  const messages = useMemo(
    () => state.messages.filter((x) => x.conversationId === c.id).sort((a, b) => a.seq - b.seq),
    [state.messages, c.id],
  );
  const turns = useMemo(
    () => chatTurns(c.foldToolCalls ? messages.filter((m) => !isToolProcessMessage(m)) : messages, c.kind),
    [messages, c.kind, c.foldToolCalls],
  );
  const timeLabels = useMemo(
    () => new Set(turns.filter((turn, i) => i === 0 || turn.message.createdAt - turns[i - 1].message.createdAt > 300000)
      .map(turn => turn.key)),
    [turns],
  );
  const resultReturns = new Set(
    state.deliveries.filter((d) => d.conversationId === c.id && d.autoContinuation).map((d) => d.messageId),
  );
  const runs = state.runs.filter((x) => x.conversationId === c.id && liveStatuses.includes(x.status));
  const idleTasks = state.tasks.filter(
    (t) =>
      t.conversationId === c.id &&
      !t.parentId &&
      ['review', 'blocked', 'waiting_children', 'failed', 'interrupted'].includes(t.status) &&
      !taskHasWork(state, taskTree(state, t.id)),
  );
  const interactions = state.interactions.filter(
    (x) => runs.some((r) => r.id === x.runId) && x.state === 'pending',
  );
  const contextSamples = useMemo(
    () => (members ? conversationContextSamples(state, c.id) : undefined),
    [members, c.id, state.runs, state.mappings],
  );
  const contacts = c.members
    .map((x) => state.agents.find((a) => a.id === x && !a.deleted))
    .filter((x): x is Agent => !!x);
  const queues = state.queues.filter(
    (x) =>
      x.id.startsWith(`${c.id}:`) &&
      x.paused &&
      state.deliveries.some(
        (d) =>
          d.conversationId === c.id &&
          x.id === `${c.id}:${d.agentId}` &&
          ['queued', 'failed', 'uncertain', 'sending'].includes(d.state),
      ),
  );
  const mentionName = (id: string) =>
    id === 'all'
      ? '所有人'
      : id === 'user'
        ? userName(c, state.settings.userProfile)
        : (state.agents.find((a) => a.id === id)?.name ?? '已离开的成员');
  const pending = state.deliveries.filter(
    (x) => x.conversationId === c.id && ['queued', 'failed', 'uncertain', 'sending'].includes(x.state),
  );
  const conversationRuns = useMemo(
    () => new Map(state.runs.filter((x) => x.conversationId === c.id).map((run) => [run.id, run])),
    [state.runs, c.id],
  );
  const scopedTraces = useScopedTraces(state, { conversationId: c.id });
  const timeline = useMemo(() => {
    const key = (runId: string, action: string, text: string) => JSON.stringify([runId, action, text]);
    const displayedActions = new Set<string>();
    for (const message of messages) {
      if (message.runId && message.taskAction)
        displayedActions.add(key(message.runId, message.taskAction.action, message.text));
    }
    for (const interaction of state.interactions) {
      const action = interaction.payload.action as Trace['taskAction'];
      if (action && conversationRuns.has(interaction.runId))
        displayedActions.add(key(interaction.runId, action.action, action.text));
    }
    let traces = scopedTraces.filter(trace =>
      conversationRuns.has(trace.runId) && (trace.kind === 'tool' || trace.kind === 'reasoning'));
    if (c.foldToolCalls) {
      const latestTool = traces.reduce<Trace | undefined>((latest, trace) =>
        trace.kind === 'tool' && (!latest || trace.at >= latest.at) ? trace : latest, undefined);
      traces = latestTool ? [latestTool] : [];
    } else {
      traces = traces.filter(({ runId, taskAction, status }) =>
        !taskAction || status === 'failed' || !displayedActions.has(key(runId, taskAction.action, taskAction.text)));
    }
    return groupChatTimeline([
      ...turns.map(turn => ({ turn, order: turn.message.seq * 2 })),
      ...traces.map(trace => ({
        trace,
        order: (trace.afterMessageSeq ?? messages.findLast(m => m.createdAt <= trace.at)?.seq ?? 0) * 2 + 1,
      })),
    ]);
  }, [turns, messages, conversationRuns, scopedTraces, state.interactions, c.foldToolCalls]);
  const history = useChatWindow(timeline, targetId, finishLocate);
  const busy = runs.filter((r) => !['waiting_user', 'stopping', 'queued'].includes(r.status));
  const headerActivity = busy.length
    ? c.kind === 'direct'
      ? '对方正在输出'
      : `${busy.length === 1 ? (contacts.find((a) => a.id === busy[0].agentId)?.name ?? 'AI') : `${busy.length} 位伙伴`}正在输出`
    : runs.some((r) => r.status === 'waiting_user')
      ? '等待你回复'
      : runs.some((r) => r.status === 'stopping')
        ? '正在停止'
        : runs.length
          ? '等待执行'
          : '';
  return (
    <div className="chat-layout">
      {rewind && (
        <Modal title="修改并重发" className="rewind-modal" onClose={() => { if (!rewinding) setRewind(undefined); }}>
          <div className="rewind-body">
            <p>将移除此条输入和之后的 {rewind.count} 条消息，清理相关任务记录，并把原文恢复到输入框供修改后重发。已执行的文件和终端操作会保留。</p>
            {draftEntry.hasContent() && <p>当前输入框里的草稿会被替换。</p>}
            <div className="row end">
              <button disabled={rewinding} onClick={() => setRewind(undefined)}>取消</button>
              <button className="danger" disabled={rewinding} onClick={async () => {
                setRewinding(true);
                const restored = await act('message.rewind', {
                  conversationId: c.id, messageId: rewind.message.id, lastSeq: rewind.lastSeq,
                });
                setRewinding(false);
                setRewind(undefined);
                if (restored) {
                  const { inlineMentions, inlineCapabilities, ...draft } = restored;
                  draftEntry.edit({ ...draft, ...restoreChatMentions(restored, mentionName), replyTo: undefined });
                  resetEditor(value => value + 1);
                }
              }}>恢复并编辑</button>
            </div>
          </div>
        </Modal>
      )}
      <header className="content-header chat-header">
        <div className="chat-title-row">
          <div className="chat-name">
            {c.kind === 'group' ? (
              <EditableGroupField
                key={c.id}
                conversation={c}
                field="name"
                label="顶部群名称"
                act={act}
                heading
              />
            ) : (
              <h2>{c.name}</h2>
            )}
          </div>
          {headerActivity && (
            <span className="header-activity" role="status" title={headerActivity}>
              {headerActivity}
              {busy.length > 0 && <AnimatedDots />}
            </span>
          )}
        </div>
        <div className="row">
          <IconButton title="搜索聊天记录" onClick={() => open({ type: 'search' })}>
            <Search size={20} />
          </IconButton>
          <button
            type="button"
            className="icon-button command-fold-toggle"
            aria-label="折叠命令和思考摘要"
            aria-pressed={!!c.foldToolCalls}
            title={c.foldToolCalls ? '展开命令和思考摘要' : '折叠命令和思考摘要'}
            onClick={() => void act('conversation.foldTools', { id: c.id, enabled: !c.foldToolCalls })}
          >
            {c.foldToolCalls ? <EyeOff size={20} aria-hidden="true" /> : <ChevronsDownUp size={20} aria-hidden="true" />}
          </button>
          <IconButton
            title="执行过程"
            onClick={() => {
              const r = runs[0] ?? state.runs.filter((x) => x.conversationId === c.id).at(-1);
              if (r) open({ type: 'task', runId: r.id, taskId: r.taskId });
              else open({ type: 'search' });
            }}
          >
            <ListTodo size={21} />
          </IconButton>
          <button
            ref={membersTrigger}
            type="button"
            title="成员与会话详情"
            aria-label="成员与会话详情"
            aria-expanded={members}
            aria-controls="conversation-members"
            className={`icon-button ${members ? 'active' : ''}`}
            onClick={() => setMembers(!members)}
          >
            <MoreHorizontal size={25} />
          </button>
        </div>
      </header>
      <div className="chat-body">
        <div
          className="chat-main"
          onPointerDownCapture={() => {
            if (members) setMembers(false);
          }}
          onDragEnter={(e) => {
            if (e.dataTransfer.types.includes('Files')) {
              e.preventDefault();
              dragDepth.current++;
              setDraggingFiles(true);
            }
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            dragDepth.current = Math.max(0, dragDepth.current - 1);
            if (!dragDepth.current) setDraggingFiles(false);
          }}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('Files')) {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'copy';
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            dragDepth.current = 0;
            setDraggingFiles(false);
            void importFiles(Array.from(e.dataTransfer.files));
          }}
        >
          {!state.provider.hasKey && (
            <button className="config-banner" onClick={() => open({ type: 'settings', tab: 'provider' })}>
              先配置模型供应商，让伙伴开始工作 <ChevronRight size={16} />
            </button>
          )}
          {queues.length > 0 && (
            <div className="queue-banner">
              <strong>自动投递已暂停</strong>
              <small>{pending.length} 条消息等待处理</small>
              {pending.some((x) => x.state === 'uncertain') && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={uncertain}
                    onChange={(e) => setUncertain(e.target.checked)}
                  />
                  已核对外部操作，接受再次投递可能重复执行
                </label>
              )}
              <div className="queue-actions">
                {queues.map((q) => {
                  const agentId = q.id.slice(c.id.length + 1);
                  return (
                    <div className="row" key={q.id}>
                      <span>{state.agents.find((x) => x.id === agentId)?.name}</span>
                      <small className="queue-reason">{q.reason || '请查看执行详情后重试'}</small>
                      <button
                        onClick={() =>
                          void act('queue.resume', {
                            conversationId: c.id,
                            agentId,
                            mode: 'continue',
                            confirmUncertain: uncertain,
                          })
                        }
                      >
                        继续投递
                      </button>
                      <button
                        onClick={() =>
                          void act('queue.resume', {
                            conversationId: c.id,
                            agentId,
                            mode: 'new_task',
                            confirmUncertain: uncertain,
                          })
                        }
                      >
                        另建任务
                      </button>
                      <button
                        onClick={() =>
                          void act('queue.resume', { conversationId: c.id, agentId, mode: 'discard' })
                        }
                      >
                        丢弃待处理
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {idleTasks.length > 0 && (
            <div className="task-followup-banner">
              <span>本轮执行已结束 · {idleTasks.length} 项任务待核对</span>
              <button onClick={() => open({ type: 'task', taskId: idleTasks.at(-1)!.id })}>
                查看结果或继续任务 <ChevronRight size={14} />
              </button>
            </div>
          )}
          <div
            className="message-list"
            ref={history.list}
            onScroll={history.onScroll}
          >
            {history.start > 0 && <button className="history-page" onClick={() => history.page(-1)}>查看更早消息</button>}
            {timeline.length === 0 && !runs.length ? (
              <div className="conversation-welcome">
                {c.kind === 'direct' ? (
                  <button
                    className="avatar-button"
                    aria-label={`${c.name}头像`}
                    onClick={(e) => showAgentCard(c.members[0], e.currentTarget)}
                  >
                    <Avatar value={c.avatar} size={68} />
                  </button>
                ) : (
                  <button className="avatar-button" aria-label="查看群成员" onClick={() => setMembers(true)}>
                    <ConversationAvatar
                      conversation={c}
                      agents={state.agents}
                      userAvatar={state.settings.userProfile?.avatar}
                      size={68}
                    />
                  </button>
                )}
                <h3>和{c.name}聊点什么吧</h3>
                <p>你可以讨论想法，也可以交付一个具体目标。</p>
                <small>图片和文件留在本机；发送时所需内容交给你配置的模型服务。</small>
              </div>
            ) : (
              history.entries.map((entry) => {
                if ('trace' in entry) {
                  const run = conversationRuns.get(entry.trace.runId)!;
                  if (c.foldToolCalls && entry.trace.kind === 'tool') {
                    const agent = state.agents.find((a) => a.id === run.agentId);
                    const tool =
                      entry.trace.toolInfo?.kind === 'command'
                        ? '运行命令'
                        : entry.trace.toolInfo?.kind === 'files'
                          ? '修改文件'
                          : '调用工具';
                    const status =
                      entry.trace.status === 'failed'
                        ? '失败'
                        : entry.trace.status === 'started' && liveStatuses.includes(run.status)
                          ? '进行中'
                          : entry.trace.status === 'completed'
                            ? '已完成'
                            : '已结束';
                    return (
                      <button
                        key="latest-tool"
                        data-timeline-row
                        type="button"
                        className="latest-tool-summary"
                        title={chatTimestamp(entry.trace.at) + ' · 查看本次执行过程'}
                        onClick={() => open({ type: 'task', runId: run.id })}
                      >
                        <TerminalSquare size={14} />
                        <span>
                          {agent?.name ?? 'AI'} · {tool} · {status}
                        </span>
                        <ChevronRight size={14} />
                      </button>
                    );
                  }
                  return (
                    <ChatTrace
                      key={entry.trace.id}
                      trace={entry.trace}
                      summaries={entry.summaries}
                      run={run}
                      agent={state.agents.find((a) => a.id === run.agentId)}
                      showAgentCard={showAgentCard}
                    />
                  );
                }
                const m = entry.turn.message;
                const senderName =
                  m.sender === 'user' ? userName(c, state.settings.userProfile) : m.senderName;
                const delivery = state.deliveries.filter((x) => x.messageId === m.id);
                const taskIds = m.sender === 'user' && m.inlineMentions?.length
                  ? [...new Set(delivery.flatMap(item => item.taskId ? [item.taskId] : []))]
                  : m.taskId ? [m.taskId] : [];
                const badges = missingMentions(m.text, m.mentions, mentionName, m.inlineMentions);
                return (
                  <div
                    key={entry.turn.key}
                    data-timeline-row
                    id={`message-${m.id}`}
                    className="message-anchor"
                    title={chatTimestamp(m.createdAt)}
                    data-reply-run={m.sender === 'agent' && !m.interactionId ? m.runId : undefined}
                  >
                    {timeLabels.has(entry.turn.key) && (
                      <div className="message-time">
                        {new Date(m.createdAt).toLocaleString([], {
                          month: 'numeric',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </div>
                    )}
                    {m.sender === 'system' ? (
                      <div className="system-message">
                        {m.kind === 'pat' && <Hand size={14} />}
                        {resultReturns.has(m.id) ? (
                          <details className="result-return">
                            <summary>成员结果已回传，继续协作</summary>
                            <p>{m.text}</p>
                          </details>
                        ) : (
                          m.text
                        )}
                      </div>
                    ) : (
                      <div className={`message ${m.sender === 'user' ? 'mine' : ''}`}>
                        <button
                          className="avatar-button"
                          title={m.sender === 'agent' ? '查看资料 · 右键拍一拍' : senderName}
                          aria-label={`${senderName}头像`}
                          onClick={
                            m.sender === 'agent'
                              ? (e) => showAgentCard(m.senderId, e.currentTarget)
                              : undefined
                          }
                          onContextMenu={(e) => avatarContext(e, m.senderId)}
                        >
                          <Avatar
                            value={m.sender === 'user' ? userProfile(state.settings).avatar : m.avatar}
                          />
                        </button>
                        <div className="message-body">
                          <small className="sender-name">
                            {senderName}
                            {m.desktopCreator && ` · 来自桌面端 ${m.desktopCreator}`}
                            {m.source?.kind === 'weixin' ? ' · 来自微信' : m.source?.kind === 'feishu' ? ' · 来自飞书' : m.source?.kind === 'qqbot' ? ' · 来自 QQ' : ''}
                          </small>
                          {m.quote && (
                            <button
                              className="quote-preview"
                              onClick={() => locate(m.quote!.messageId)}
                            >
                              <Quote size={14} />
                              {state.messages.some((x) => x.id === m.quote?.messageId)
                                ? m.quote.summary
                                : '原消息已不存在'}
                            </button>
                          )}
                          <div className="bubble">
                            {(() => {
                              const extraCapabilities = missingCapabilityNames(m.capabilityNames, m.inlineCapabilities);
                              return !!extraCapabilities.length && (
                                <div className="message-mentions">
                                  {extraCapabilities.map((name, index) => <span key={index}>${name}</span>)}
                                </div>
                              );
                            })()}
                            {!!badges.length && (
                              <div className="message-mentions">
                                {badges.map((id) => (
                                  <span key={id}>@{mentionName(id)}</span>
                                ))}
                              </div>
                            )}
                            {m.taskAction && <TaskActionHeader action={m.taskAction} />}
                            <Markdown
                              inlineMentions={m.inlineMentions}
                              inlineCapabilities={m.inlineCapabilities}
                              remarkPlugins={[remarkGfm]}
                              components={{
                                pre: CopyableCode,
                                img: ({ alt }) => <span>[外部图片：{alt || '未加载'}]</span>,
                              }}
                            >
                              {m.text || (!m.attachments.length ? '…' : '')}
                            </Markdown>
                            {m.attachments.map((x) => {
                              const a = state.attachments.find((a) => a.id === x);
                              return a ? (
                                <AttachmentView key={x} attachment={a} act={act} />
                              ) : (
                                <small key={x}>附件记录不存在</small>
                              );
                            })}
                            {m.interactionId &&
                              (() => {
                                const interaction = state.interactions.find((i) => i.id === m.interactionId);
                                if (!interaction) return null;
                                return interaction.state === 'pending' ? (
                                  <>
                                    <InteractionView interaction={interaction} act={act} embedded />
                                    {!(
                                      interaction.payload.questions as { isSecret?: boolean }[] | undefined
                                    )?.some((q) => q.isSecret) && (
                                      <button
                                        className="reply-request"
                                        onClick={() => {
                                          draftEntry.edit({
                                            replyTo: interaction.id,
                                            quote: m,
                                            text: '',
                                            mentions: [],
                                            agentMentions: [],
                                            capabilityMentions: [],
                                            attachments: [],
                                          });
                                          resetEditor(value => value + 1);
                                          input.current?.focus();
                                        }}
                                      >
                                        在输入框回复此请求
                                      </button>
                                    )}
                                  </>
                                ) : (
                                  <small className="interaction-state">
                                    {interaction.state === 'answered' ? '已回复' : '请求已结束'}
                                  </small>
                                );
                              })()}
                          </div>
                          <TurnHistory messages={entry.turn.earlier} mentionName={mentionName}
                            reveal={!!targetId && entry.turn.earlier.some(item => item.id === targetId)} />
                          {taskIds.map(taskId => (
                            <button
                              key={taskId}
                              className="inline-task"
                              onClick={() => open({ type: 'task', taskId, runId: m.runId })}
                            >
                              <ListTodo size={15} />
                              {taskIds.length > 1 && `@${mentionName(delivery.find(item => item.taskId === taskId)!.agentId)} `}查看任务与计划{' '}
                              <Badge
                                status={state.tasks.find((x) => x.id === taskId)?.status ?? 'pending'}
                              />
                            </button>
                          ))}
                          <div className="message-actions">
                            {m.sender !== 'user' && <CopyButton value={m.text} label="复制消息" />}
                            {m.sender === 'user' && <IconButton title="修改并重发此输入" disabled={sending || importingFiles} onClick={() => {
                              const subsequent = state.messages.filter(message => message.conversationId === c.id && message.seq > m.seq);
                              setRewind({ message: m, lastSeq: subsequent.reduce((last, message) => Math.max(last, message.seq), m.seq), count: subsequent.length });
                            }}><Undo2 size={14} aria-hidden="true" /></IconButton>}
                            <IconButton
                              title="引用消息"
                              onClick={() => {
                                draftEntry.edit({ quote: m });
                                resetEditor(value => value + 1);
                              }}
                            >
                              <Quote size={14} />
                            </IconButton>
                            {m.sender === 'agent' && (
                              <>
                                <IconButton
                                  title="记住此消息"
                                  onClick={() =>
                                    open({ type: 'memory', agentId: m.senderId, conversationId: c.id })
                                  }
                                >
                                  <Brain size={14} />
                                </IconButton>
                                {m.runId && (
                                  <IconButton
                                    title="查看此回复的执行过程"
                                    onClick={() => open({ type: 'task', runId: m.runId, taskId: m.taskId })}
                                  >
                                    <ListTodo size={14} />
                                  </IconButton>
                                )}
                              </>
                            )}
                            <small>
                              {delivery
                                .map(
                                  (d) =>
                                    `${c.kind === 'group' ? `${state.agents.find((a) => a.id === d.agentId)?.name}：` : ''}${statusLabels[d.state] ?? d.state}`,
                                )
                                .join(' · ')}
                            </small>
                            {m.sender === 'user' && <CopyButton value={m.text} label="复制消息" />}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
            {!history.atLatest && <button className="history-page" onClick={() => history.page(1)}>查看更新消息</button>}
            {history.atLatest && runs
              .filter((run) => needsRunPlaceholder(run, state.messages, scopedTraces, interactions))
              .map((run) => (
                <RunActivity
                  key={run.id}
                  run={run}
                  agent={state.agents.find((a) => a.id === run.agentId)}
                  showAgentCard={showAgentCard}
                />
              ))}
            {history.atLatest && interactions
              .filter((i) => !messages.some((m) => m.interactionId === i.id))
              .map((i) => (
                <InteractionView key={i.id} interaction={i} act={act} />
              ))}
          </div>
          {!history.following && (
            <button
              className="jump-bottom"
              style={{ bottom: composerHeight + (hasDraftFiles ? 96 : 0) + 24 }}
              onClick={history.scrollBottom}
            >
              <ArrowDown size={16} />
              回到最新消息
            </button>
          )}
          <Splitter
            axis="height"
            size={composerHeight}
            onChange={setComposerHeight}
            onSave={(composerHeight) => void act('layout.save', { composerHeight })}
          />
          <ChatComposer key={pluginKey} pluginKey={pluginKey} draftEntry={draftEntry} conversation={c} input={input} contacts={contacts}
            provider={state.provider}
            height={composerHeight} hasKey={state.provider.hasKey} running={runs.length > 0}
            interactions={state.interactions} act={act} importingFiles={importingFiles} draggingFiles={draggingFiles}
            attachmentError={attachmentError} importFiles={importFiles} pasteClipboard={pasteClipboard}
            pickFiles={pickFiles} onSent={history.scrollBottom} openSettings={() => open({ type: 'settings', tab: 'provider' })}
            editorReset={editorReset} />
        </div>
        <aside
          id="conversation-members"
          className="members-panel"
          style={{ width: membersWidth.width, minWidth: membersWidth.width }}
          hidden={!members}
          inert={!members}
          aria-hidden={!members}
          aria-label={c.kind === 'group' ? '群成员' : '会话详情'}
        >
          <Splitter {...membersWidth.splitter} reverse label="调整会话详情宽度" />
          <div className="row between">
            <h3>{c.kind === 'group' ? '群成员' : '会话详情'}</h3>
            <IconButton
              title="关闭成员面板"
              onClick={() => {
                membersTrigger.current?.focus();
                setMembers(false);
              }}
            >
              <X size={17} />
            </IconButton>
          </div>
          <label className="search-box member-search">
            <Search size={16} />
            <input
              aria-label="搜索群成员"
              placeholder="搜索群成员"
              value={memberQuery}
              onChange={(e) => setMemberQuery(e.target.value)}
            />
          </label>
          <div className="member-grid">
            <div>
              <Avatar value={userProfile(state.settings).avatar} />
              <small title={userName(c, state.settings.userProfile)}>
                {userName(c, state.settings.userProfile)}
              </small>
            </div>
            {contacts
              .filter((a) => a.name.toLowerCase().includes(memberQuery.toLowerCase()))
              .map((a) => {
                const { percent } = memberContext(a, state.provider, contextSamples?.get(a.id));
                return (
                  <div key={a.id}>
                    <button
                      className="avatar-button"
                      aria-label={`${a.name}头像`}
                      onContextMenu={(e) => avatarContext(e, a.id)}
                      onClick={(e) => showAgentCard(a.id, e.currentTarget)}
                    >
                      <Avatar value={a.avatar} />
                    </button>
                    <small>
                      {a.name}
                      {a.id === c.leaderId && c.kind === 'group' ? ' · 负责人' : ''}
                    </small>
                    {percent !== undefined && (
                      <small title="最近一次上报的上下文预估占比">
                        约 {percent.toLocaleString(undefined, { maximumFractionDigits: 1 })}%
                      </small>
                    )}
                  </div>
                );
              })}
            {c.kind === 'group' && (
              <>
                <button
                  className="member-add"
                  aria-label="新增群成员"
                  onClick={() => open({ type: 'group', id: c.id, mode: 'add' })}
                >
                  <Plus size={25} />
                  <small>新增成员</small>
                </button>
                <button
                  className="member-add"
                  aria-label="移除群成员"
                  onClick={() => open({ type: 'group', id: c.id, mode: 'remove' })}
                >
                  <Minus size={25} />
                  <small>移除成员</small>
                </button>
              </>
            )}
          </div>
          <hr />
          {(c.kind === 'group' || c.workspace) && (
            <div className="conversation-workspace">
              <small>{c.kind === 'group' && !c.scheduleId ? '主工作目录' : '工作空间'}</small>
              <p>{c.workspace || '使用各成员的工作目录'}</p>
              <button onClick={() => void act('conversation.workspace', c.id)}>
                <FolderOpen size={14} />
                更换工作空间
              </button>
              {c.kind === 'group' && c.workspace && !c.scheduleId && (
                <>
                  <button
                    title="清除主目录及附加目录，文件不会删除"
                    onClick={() => void act('conversation.restoreMemberWorkspaces', c.id)}
                  >
                    <RotateCcw size={14} />
                    恢复各成员工作目录
                  </button>
                  <AdditionalWorkspaces
                    paths={c.additionalWorkspaces ?? []}
                    onAdd={async () => {
                      const path = await act('directory.pick');
                      if (path) await act('conversation.additionalWorkspace', { id: c.id, path });
                    }}
                    onRemove={(path) => void act('conversation.additionalWorkspace', { id: c.id, path, remove: true })}
                  />
                </>
              )}
            </div>
          )}
          {c.kind === 'group' && (
            <>
              <GroupProfile key={c.id} conversation={c} act={act} profile={state.settings.userProfile} />
              <hr />
            </>
          )}
          {contacts.map((a) => {
            const r = state.runs.filter((x) => x.conversationId === c.id && x.agentId === a.id).at(-1);
            const waiting = pending.filter((x) => x.agentId === a.id);
            return (
              <div className="member-status" key={a.id}>
                <div className="member-status-heading">
                  <strong>{a.name}</strong>
                  <small title={a.description}>{a.description}</small>
                  <Badge
                    status={
                      r && liveStatuses.includes(r.status) ? r.status : waiting.length ? 'queued' : '空闲'
                    }
                  />
                  {waiting.length > 0 && <small>{waiting.length} 条待处理</small>}
                </div>
                <div className="member-status-actions">
                  {r && (
                    <button onClick={() => open({ type: 'task', runId: r.id, taskId: r.taskId })}>
                      执行过程
                    </button>
                  )}
                  {r && liveStatuses.includes(r.status) && (
                    <button
                      className="danger"
                      onClick={() => void act('run.stop', { conversationId: c.id, agentId: a.id })}
                    >
                      停止此成员
                    </button>
                  )}
                  <button
                    className="text-button"
                    onClick={() => open({ type: 'memory', agentId: a.id, conversationId: c.id })}
                  >
                    查看长期记忆
                  </button>
                </div>
              </div>
            );
          })}
          <hr />
          <div className="conversation-actions">
            <button
              disabled={exporting || !messages.length}
              title={messages.length ? '导出为 Markdown，附件仅包含文件名' : '暂无可导出的消息'}
              onClick={async () => {
                setExporting(true);
                try {
                  await act('conversation.exportMarkdown', c.id);
                } finally {
                  setExporting(false);
                }
              }}
            >
              <Download size={17} />
              {exporting ? '正在导出…' : '导出会话'}
            </button>
            <button className="archive-conversation" onClick={() => void act('conversation.archive', c.id)}>
              <Archive size={17} />
              归档此会话
            </button>
          </div>
          <p className="muted">归档后可在设置 → 数据管理 → 归档数据恢复。</p>
          <h4>会话规则</h4>
          <p className="muted">
            输入 @ 选择成员或所有人。未选择时由主 Agent 回复；群内公告、备注和昵称对本群 Agent 公开。
          </p>
        </aside>
      </div>
      {avatarMenu && (
        <div role="menu" className="avatar-menu" style={{ left: avatarMenu.x, top: avatarMenu.y }}>
          <button
            role="menuitem"
            onClick={() => {
              void act('pat', { conversationId: c.id, agentId: avatarMenu.id });
              setAvatarMenu(undefined);
            }}
          >
            拍一拍
          </button>
        </div>
      )}
    </div>
  );
}

function SearchPanel({
  state,
  conversations,
  conversationId,
  onLocate,
  showAgentCard,
}: {
  state: Snapshot;
  conversations: Conversation[];
  conversationId?: string;
  onLocate: (message: Message) => void;
  showAgentCard: OpenAgentCard;
}) {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState(conversationId ?? '');
  const [type, setType] = useState('all');
  const [sender, setSender] = useState('');
  const [date, setDate] = useState('');
  const results = state.messages
    .filter(
      (m) =>
        conversations.some((c) => c.id === m.conversationId) &&
        (!scope || m.conversationId === scope) &&
        (!query ||
          m.text.toLowerCase().includes(query.toLowerCase()) ||
          m.attachments.some((x) =>
            state.attachments
              .find((a) => a.id === x)
              ?.name.toLowerCase()
              .includes(query.toLowerCase()),
          )) &&
        (!sender || m.senderId === sender) &&
        (!date || new Date(m.createdAt).toLocaleDateString('en-CA') === date) &&
        (type === 'all' ||
          (type === 'files' && m.attachments.length > 0) ||
          (type === 'images' &&
            m.attachments.some((x) => state.attachments.find((a) => a.id === x)?.kind === 'image'))),
    )
    .slice()
    .reverse();
  return (
    <div className="search-panel">
      <label className="large-search search-box">
        <Search size={23} />
        <input
          aria-label="搜索聊天记录"
          autoFocus
          placeholder="搜索消息、文件名…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <div className="search-filters">
        <select aria-label="搜索范围" value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value="">全部会话</option>
          {conversations
            .map((c) => (
              <option value={c.id} key={c.id}>
                {c.name}
              </option>
            ))}
        </select>
        <select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="all">全部消息</option>
          <option value="files">文件</option>
          <option value="images">图片</option>
        </select>
        <select value={sender} onChange={(e) => setSender(e.target.value)}>
          <option value="">全部发送者</option>
          <option value="user">我</option>
          {state.agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
              {a.deleted ? '（已删除）' : ''}
            </option>
          ))}
        </select>
        <input aria-label="消息日期" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </div>
      <small className="muted">
        找到 {results.length} 条消息{results.length > 200 ? '，显示最新 200 条' : ''}
      </small>
      <div className="search-results">
        {results.slice(0, 200).map((m) => (
          <article key={m.id}>
            {m.sender === 'agent' ? (
              <button
                className="avatar-button"
                aria-label={`${m.senderName}头像`}
                onClick={(e) => showAgentCard(m.senderId, e.currentTarget, m.conversationId)}
              >
                <Avatar value={m.avatar} />
              </button>
            ) : (
              <Avatar value={m.avatar} />
            )}
            <div>
              <div className="row between">
                <strong>{m.senderName}</strong>
                <time>{new Date(m.createdAt).toLocaleString()}</time>
              </div>
              <p>{m.text || '[附件]'}</p>
              <button className="text-button" onClick={() => onLocate(m)}>
                定位到聊天位置
              </button>
            </div>
          </article>
        ))}
        {!results.length && <Empty title="没有找到相关消息" detail="试试其他关键词或搜索范围。" />}
      </div>
    </div>
  );
}
