import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  Tray,
  nativeImage,
  dialog,
  Notification,
  session,
  shell,
} from 'electron';
import { join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { Service } from './service';
import { disposeSshDrags, sshFiles } from './ssh-files';
import { SshMonitorManager } from './ssh-monitor';
import { resolveDataRoot } from './data-paths';
import { Diagnostics, errorContext } from './diagnostics';
import { CLIENT_USER_AGENT, clientRequestHeaders, configureClientUserAgent } from '../shared/client-identity';
import { isYiSpaceCallback } from './yxai-auth';
import { needsAdministratorInstall } from './windows-install';
import { releasePage } from './release-source';
import { HostManager } from './remote/host-manager';
import { parseYiSpaceDeepLink } from '../shared/remote-host';
import { normalizeLocale, setLocale, t } from '../shared/i18n';

let window: BrowserWindow | null = null;
let tray: Tray | null = null;
let service: Service;
let hostManager: HostManager | undefined;
let sshMonitor: SshMonitorManager | undefined;
let quitting = false;
let noticed = false;
let changedTimer: NodeJS.Timeout | undefined;
let pendingDeepLink: string | undefined = process.argv.find((arg) => Boolean(parseYiSpaceDeepLink(arg)));
let rendererDeepLinkReady = false;
const dataRoot = resolveDataRoot(app.getPath('home'));
app.setName('YiSpace');
app.setAppUserModelId('cn.yispace.desktop');
app.userAgentFallback = configureClientUserAgent(app.userAgentFallback);
// Cover Chromium requests and every Electron session, including the updater's session.
app.on('session-created', (clientSession) => {
  clientSession.setUserAgent(CLIENT_USER_AGENT);
  clientSession.webRequest.onBeforeSendHeaders(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (details, callback) => callback({ requestHeaders: clientRequestHeaders(details.requestHeaders) }),
  );
});
// Tests/dev can use an isolated data directory; packaged user data is never placed under the installation.
app.setPath('userData', join(dataRoot, 'config', 'electron'));
const showMainWindow = () => {
  if (window?.isMinimized()) window.restore();
  window?.show();
  window?.focus();
};
const receiveAuthCallback = (url: string) => {
  if (!isYiSpaceCallback(url)) return;
  showMainWindow();
  // A callback is only valid while this running instance owns the matching private key.
  if (service) void service.authorization.receive(url).catch(() => {});
};
const receiveProtocolUrl = (url: string) => {
  if (isYiSpaceCallback(url)) {
    receiveAuthCallback(url);
    return;
  }
  if (!parseYiSpaceDeepLink(url)) return;
  showMainWindow();
  if (rendererDeepLinkReady && window && !window.isDestroyed()) {
    window.webContents.send('yispace:deep-link', url);
  } else {
    pendingDeepLink = url;
  }
};
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    showMainWindow();
    const protocolUrl = argv.find((arg) => isYiSpaceCallback(arg) || Boolean(parseYiSpaceDeepLink(arg)));
    if (protocolUrl) receiveProtocolUrl(protocolUrl);
  });
  app.on('open-url', (event, url) => {
    event.preventDefault();
    receiveProtocolUrl(url);
  });
  app
    .whenReady()
    .then(async () => {
      if (process.platform === 'win32' && app.isPackaged && await needsAdministratorInstall(process.execPath)) {
        const { response } = await dialog.showMessageBox({
          type: 'warning',
          title: t('app.startup.adminTitle'),
          message: t('app.startup.adminMessage'),
          detail: t('app.startup.adminDetail'),
          buttons: [t('app.startup.adminOpenDownload'), t('app.startup.adminQuit')],
          defaultId: 0,
          cancelId: 1,
        });
        quitting = true;
        try {
          if (response === 0) await shell.openExternal(releasePage('default'));
        } finally {
          app.quit();
        }
        return;
      }
      if (app.isPackaged) app.setAsDefaultProtocolClient('yispace');
      else if (process.defaultApp && process.argv[1])
        app.setAsDefaultProtocolClient('yispace', process.execPath, [resolve(process.argv[1])]);
      const runtime = app.isPackaged
        ? join(process.resourcesPath, 'codex', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe')
        : resolve('node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe');
      if (!existsSync(runtime)) throw new Error('缺少打包的 Codex 运行时，请重新安装或运行 npm ci');
      service = new Service(dataRoot, runtime);
      sshMonitor = new SshMonitorManager(service.store);
      setLocale(normalizeLocale(service.store.state.settings.locale));
      hostManager = new HostManager(service, dataRoot, (event, data) => {
        if (!window || window.isDestroyed()) return;
        if (event === 'changed') window.webContents.send('yispace:changed');
        else if (event === 'work') window.webContents.send('yispace:work', data);
        else if (event === 'terminal') window.webContents.send('yispace:terminal', data);
        else if (event === 'host-status') {
          if (hostManager?.isRemote) sshMonitor?.dispose();
          window.webContents.send('yispace:host-status', data);
        }
      });
      void hostManager.start();
      Menu.setApplicationMenu(null);
      const iconPath = app.isPackaged ? join(process.resourcesPath, 'icon.ico') : resolve('assets/icon.ico');
      const windowIcon = nativeImage.createFromPath(iconPath);
      if (windowIcon.isEmpty()) throw new Error(`无法加载 YiSpace 窗口图标：${iconPath}`);
      window = new BrowserWindow({
        width: 1280,
        height: 820,
        minWidth: 940,
        minHeight: 620,
        frame: false,
        backgroundColor: '#0a0a0a',
        title: t('app.windowTitle'),
        icon: windowIcon,
        show: false,
        webPreferences: {
          preload: join(__dirname, 'preload.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
        },
      });
      window.setIcon(windowIcon);
      session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      window.webContents.on('will-navigate', (event) => event.preventDefault());
      window.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) rendererDeepLinkReady = false;
      });
      window.on('closed', () => {
        sshMonitor?.dispose();
        rendererDeepLinkReady = false;
      });
      window.once('ready-to-show', () => window?.show());
      const isWindowActive = () =>
        !!window &&
        !window.isDestroyed() &&
        window.isVisible() &&
        window.isFocused() &&
        !window.isMinimized();
      const sendWindowActive = (active: boolean) => {
        if (window && !window.isDestroyed()) window.webContents.send('yispace:window-active', active);
      };
      // Use native window events: Chromium can remain "visible" while Electron is hidden in the tray.
      const inactiveWindow = () => sendWindowActive(false);
      const checkWindowActive = () => sendWindowActive(isWindowActive());
      window.on('blur', inactiveWindow);
      window.on('hide', inactiveWindow);
      window.on('minimize', inactiveWindow);
      window.on('focus', checkWindowActive);
      window.on('show', checkWindowActive);
      window.on('restore', checkWindowActive);
      window.on('close', (event) => {
        if (quitting) return;
        event.preventDefault();
        window?.hide();
        if (!noticed) {
          noticed = true;
          new Notification({
            title: t('app.tray.runningTitle'),
            body: t('app.tray.runningBody'),
          }).show();
        }
      });
      const notify = () => {
        if (hostManager?.isRemote) return;
        if (changedTimer) return;
        changedTimer = setTimeout(() => {
          changedTimer = undefined;
          if (window && !window.isDestroyed()) window.webContents.send('yispace:changed');
        }, 40);
      };
      service.store.on('changed', notify);
      service.terminals.on('changed', notify);
      service.terminals.on('work-update', (id: string, config?: import('../shared/workbench').AcpConfigUpdate) => {
        if (!hostManager?.isRemote && window && !window.isDestroyed()) window.webContents.send('yispace:work', id, config);
      });
      service.connections.on('changed', notify);
      const syncMonitorSessions = () => {
        if (!sshMonitor) return;
        const ids = sshMonitor.activeIds();
        if (!ids.length) return;
        const processes = service.terminals.states();
        for (const id of ids) {
          const record = service.store.state.terminals.find((item) => item.id === id && !item.archivedAt);
          if (record?.target?.kind !== 'ssh') {
            sshMonitor.markOffline(id);
            continue;
          }
          const proc = processes.find((item) => item.id === id);
          if (proc?.status === 'exited' && proc.error) {
            sshMonitor.markOffline(id);
          }
        }
      };
      service.store.on('changed', syncMonitorSessions);
      service.terminals.on('changed', syncMonitorSessions);
      sshMonitor.on('snapshot', (snapshot) => {
        if (!hostManager?.isRemote && window && !window.isDestroyed()) {
          window.webContents.send('yispace:ssh-monitor', snapshot);
        }
      });
      service.terminals.on('data', (event) => {
        if (!hostManager?.isRemote && window && !window.isDestroyed()) window.webContents.send('yispace:terminal', event);
      });
      service.updater.on('changed', notify);
      let updateNotification: Notification | undefined;
      service.updater.on('reminder', (version: string) => {
        if (!window || window.isDestroyed() || (window.isVisible() && !window.isMinimized()) || !Notification.isSupported()) return;
        updateNotification?.close();
        updateNotification = new Notification({ title: t('app.update.newVersionTitle'), body: t('app.update.newVersionBody', { version }) });
        updateNotification.on('click', () => {
          if (window?.isMinimized()) window.restore();
          window?.show();
          window?.focus();
        });
        updateNotification.show();
      });
      service.updater.on('changed', () => {
        if (!service.updater.state.reminder && updateNotification) {
          updateNotification.close();
          updateNotification = undefined;
        }
      });
      service.authorization.on('changed', notify);
      service.updater.on('installing', () => {
        quitting = true;
        void hostManager?.stop();
        service.connections.stop();
        service.plugins.cancel();
        service.scheduler.dispose();
        sshMonitor?.dispose();
        service.terminals.dispose();
        service.codexImport.dispose();
        service.performance.dispose();
      });
      service.updater.on('install-failed', () => {
        quitting = false;
        if (!service.store.state.settings.signedOut) service.scheduler.enable();
      });
      service.store.on('fatal', (error: Error) => {
        service.logs.write('error', 'storage.failed', errorContext(error));
        dialog.showErrorBox(t('app.storage.saveFailedTitle'), t('app.storage.saveFailedBody', { message: error.message }));
        void service.scheduler.stopAll();
      });
      ipcMain.handle('yispace:call', async (event, method, input) => {
        if (event.sender !== window?.webContents || event.senderFrame !== window.webContents.mainFrame)
          return { ok: false, error: 'IPC 来源不允许' };
        if (typeof method !== 'string' || method.length > 80) return { ok: false, error: '无效操作' };
        try {
          if (method === 'deepLink.consume') {
            rendererDeepLinkReady = true;
            const next = pendingDeepLink ?? null;
            pendingDeepLink = undefined;
            return { ok: true, value: next };
          }
          if (method === 'window.active') return { ok: true, value: isWindowActive() };
          if (method === 'notification.send') {
            const payload = (input && typeof input === 'object' ? input : {}) as {
              title?: unknown;
              body?: unknown;
              forceSystem?: unknown;
            };
            const forceSystem = payload.forceSystem === true;
            if (isWindowActive() && !forceSystem) {
              return { ok: true, value: { delivered: 'in-app' as const } };
            }
            if (Notification.isSupported()) {
              const title =
                typeof payload.title === 'string' && payload.title.trim()
                  ? payload.title.trim().slice(0, 120)
                  : t('app.notification.defaultTitle');
              const body =
                typeof payload.body === 'string' ? payload.body.trim().slice(0, 300) : '';
              const systemNotice = new Notification({ title, body });
              systemNotice.on('click', () => showMainWindow());
              systemNotice.show();
              setTimeout(() => systemNotice.close(), 6000);
            }
            return { ok: true, value: { delivered: 'system' as const } };
          }
          if (method === 'conversation.read' && !isWindowActive()) return { ok: true, value: true };
          if (method === 'window.minimize') {
            window.minimize();
            return { ok: true };
          }
          if (method === 'window.maximize') {
            window.isMaximized() ? window.unmaximize() : window.maximize();
            return { ok: true };
          }
          if (method === 'window.close') {
            window.close();
            return { ok: true };
          }
          if (method === 'app.quit') {
            void requestQuit();
            return { ok: true };
          }
          if (method === 'ssh.monitor.start' || method === 'ssh.monitor.refresh' || method === 'ssh.monitor.stop') {
            if (hostManager?.isRemote) throw new Error('请从本地 SSH 会话查看服务器监控');
            const id = typeof input?.id === 'string' ? input.id : '';
            if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
              throw new Error('无效的 SSH 会话 ID');
            }
            if (method === 'ssh.monitor.stop') {
              sshMonitor?.stop(id);
              return { ok: true, value: true };
            }
            const value = method === 'ssh.monitor.refresh' ? sshMonitor!.refresh(id) : sshMonitor!.start(id);
            return { ok: true, value };
          }
          if (method === 'ssh.files') {
            if (hostManager?.isRemote) throw new Error('请从本地 SSH 会话操作文件');
            const owner = window;
            const value = await service.terminals.withSshFiles(input?.id, () =>
              sshFiles(service.store, owner, windowIcon, input),
            );
            return { ok: true, value };
          }
          const value = await hostManager!.call(method, input);
          return { ok: true, value };
        } catch (error) {
          service.logs.write('error', 'operation.failed', {
            method,
            ...errorContext(error),
          });
          return { ok: false, error: error instanceof Error ? error.message : '操作失败' };
        }
      });
      const applyMainLocale = () => {
        setLocale(normalizeLocale(service.store.state.settings.locale));
        if (window && !window.isDestroyed()) window.setTitle(t('app.windowTitle'));
        tray?.setToolTip(t('app.tray.tooltip'));
        tray?.setContextMenu(
          Menu.buildFromTemplate([
            { label: t('app.tray.open'), click: () => window?.show() },
            { type: 'separator' },
            { label: t('app.tray.quit'), click: () => app.exit(0) },
          ]),
        );
      };
      tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 32, height: 32 }));
      tray.on('click', () => {
        window?.show();
        window?.focus();
      });
      applyMainLocale();
      service.store.on('changed', applyMainLocale);
      const devUrl = process.env.YISPACE_DEV_URL || process.env.YIBOT_DEV_URL;
      if (devUrl && !app.isPackaged) await window.loadURL(devUrl);
      else await window.loadFile(join(__dirname, '../renderer/index.html'));
      service.updater.startPolling();
    })
    .catch((error) => {
      new Diagnostics(join(dataRoot, 'logs')).write('error', 'app.start_failed', errorContext(error));
      dialog.showErrorBox(t('app.startup.failedTitle'), String(error));
      quitting = true;
      app.quit();
    });
}
async function requestQuit() {
  if (quitting) return;
  if (service?.git.busy || service?.codexImport.busy) {
    await dialog.showMessageBox({
      type: 'info',
      title: service.codexImport.busy ? t('app.quit.importingTitle') : t('app.quit.gitBusyTitle'),
      message: t('app.quit.waitMessage'),
      buttons: [t('common.gotIt')],
    });
    return;
  }
  if (service?.scheduler.busy || service?.terminals.busy) {
    const result = await dialog.showMessageBox({
      type: 'question',
      title: t('app.quit.tasksRunningTitle'),
      message: t('app.quit.tasksRunningMessage'),
      buttons: [t('app.quit.keepRunning'), t('app.quit.stopAndQuit')],
      defaultId: 0,
      cancelId: 0,
    });
    if (result.response === 0) {
      window?.hide();
      return;
    }
  }
  service?.connections.stop();
  service?.plugins.cancel();
  await service?.plugins.dispose();
  await service?.scheduler.stopAll();
  service?.logs.write('info', 'app.stopped');
  service?.scheduler.dispose();
  await service?.terminals.dispose();
  service?.codexImport.dispose();
  service?.performance.dispose();
  await hostManager?.stop();
  quitting = true;
  app.quit();
}
app.on('before-quit', (event) => {
  if (quitting) return;
  event.preventDefault();
  void requestQuit();
});
app.on('will-quit', () => {
  sshMonitor?.dispose();
  disposeSshDrags();
  void hostManager?.stop();
  service?.updater.stopPolling();
  service?.authorization.cancel();
  service?.connections.stop();
  service?.performance.dispose();
  void service?.plugins.dispose();
  service?.store.close();
  tray?.destroy();
});
process.on('uncaughtException', (error) => {
  (service?.logs ?? new Diagnostics(join(dataRoot, 'logs'))).write(
    'error',
    'app.uncaught_exception',
    errorContext(error),
  );
  if (service) void service.scheduler.stopAll();
});
process.on('unhandledRejection', (reason) => {
  (service?.logs ?? new Diagnostics(join(dataRoot, 'logs'))).write(
    'error',
    'app.unhandled_rejection',
    errorContext(reason),
  );
});
