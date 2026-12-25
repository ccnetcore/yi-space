import { autoUpdater, type UpdateInfo } from 'electron-updater';
import { app, autoUpdater as nativeUpdater } from 'electron';
import { EventEmitter } from 'node:events';
import type { UpdateState } from '../shared/types';
import { clientRequestHeaders } from '../shared/client-identity';
import { normalizeUpdateSource, type UpdateSource } from '../shared/update-source';
import { defaultRelease } from './release-source';
export class Updater extends EventEmitter {
  state: UpdateState = { status: 'idle' };
  private checking?: Promise<UpdateState>;
  private downloading?: Promise<UpdateState>;
  private pollTimer?: NodeJS.Timeout;
  private checkingDownloaded?: UpdateState;
  private operation: 'check' | 'download' | 'install' = 'check';
  private lastFailure?: unknown;
  private source: UpdateSource;
  private releaseMetadata?: Awaited<ReturnType<typeof defaultRelease>>;
  constructor(source: UpdateSource = 'default', private ignoresVersion: (version: string) => boolean = () => false) {
    super();
    this.source = normalizeUpdateSource(source);
    this.state = { status: 'idle', source: this.source };
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.allowPrerelease = false;
    autoUpdater.allowDowngrade = false;
    autoUpdater.fullChangelog = false;
    autoUpdater.logger = null;
    // Shared by the feed, installer and differential downloads.
    autoUpdater.requestHeaders = clientRequestHeaders();
    if (this.source === 'github') this.githubFeed();
    autoUpdater.on('update-available', (info) => {
      const release = this.release(info);
      const ready = this.checkingDownloaded;
      this.set({
        ...(ready && ready.version === info.version ? ready : { status: 'available' as const }),
        ...release, checkedAt: Date.now(),
      });
    });
    autoUpdater.on('update-not-available', () => this.set({ status: 'idle', checkedAt: Date.now() }));
    autoUpdater.on('download-progress', (p) => {
      this.set({
        ...this.state,
        status: 'downloading',
        percent: Math.max(0, Math.min(100, p.percent)),
        transferred: p.transferred,
        total: p.total,
        bytesPerSecond: p.bytesPerSecond,
      });
    });
    autoUpdater.on('update-downloaded', (info) =>
      this.set({
        ...this.state,
        ...this.release(info),
        status: 'downloaded',
        percent: 100,
        error: undefined,
      }),
    );
    autoUpdater.on('error', (error) => this.fail(error));
    // Stop background services only after the installer has actually started.
    nativeUpdater.on('before-quit-for-update', () => this.emit('installing'));
  }
  startPolling() {
    if (!app.isPackaged || this.pollTimer) return;
    const poll = async () => {
      if (this.checking || this.downloading || this.state.status === 'installing') return;
      const result = await this.check(true);
      if (!this.pollTimer || this.lastFailure || result !== this.state || !result.version || this.ignoresVersion(result.version) ||
          (result.status !== 'available' && result.status !== 'downloaded')) return;
      this.set({ ...result, reminder: true });
      this.emit('reminder', result.version);
    };
    this.pollTimer = setInterval(() => void poll(), 60 * 60 * 1000);
    this.pollTimer.unref();
    void poll();
  }
  stopPolling() {
    clearInterval(this.pollTimer);
    this.pollTimer = undefined;
  }
  dismissReminder(version: string) {
    if (this.state.version === version && this.state.reminder)
      this.set({ ...this.state, reminder: false });
  }
  private githubFeed() {
    autoUpdater.disableDifferentialDownload = false;
    autoUpdater.setFeedURL({ provider: 'github', owner: 'ccnetcore', repo: 'yi-space', private: false });
  }
  changeSource(source: UpdateSource) {
    if (source !== 'default' && source !== 'github') throw new Error('请选择内置下载线路');
    if (
      this.checking ||
      this.downloading ||
      ['checking', 'downloading', 'installing'].includes(this.state.status)
    )
      throw new Error('请等待当前更新操作结束后切换线路');
    if (source === this.source) return;
    this.source = source;
    this.releaseMetadata = undefined;
    this.lastFailure = undefined;
    this.set({ status: 'idle' });
  }
  private release(info: UpdateInfo): Partial<UpdateState> {
    if (this.source === 'default' && this.releaseMetadata && info.version !== this.releaseMetadata.version)
      throw new Error('更新清单与发布版本不一致');
    return {
      version: info.version,
      releaseNotes:
        typeof info.releaseNotes === 'string'
          ? info.releaseNotes
          : (info.releaseNotes?.map((entry) => `### ${entry.version}\n\n${entry.note ?? ''}`).join('\n\n') ??
            this.releaseMetadata?.releaseNotes ??
            this.state.releaseNotes),
      releaseDate: info.releaseDate ?? this.releaseMetadata?.releaseDate ?? this.state.releaseDate,
      total: info.files.find((file) => file.url.endsWith('.exe'))?.size ?? this.state.total,
    };
  }
  private fail(error: unknown) {
    if (this.lastFailure === error) return;
    this.lastFailure = error;
    this.emit('failed', this.operation, error);
    // Provider errors can include full download URLs. Keep them out of the user interface.
    const message =
      this.operation === 'install'
        ? '安装未能启动，请稍后重试。'
        : this.operation === 'download'
          ? '下载未完成，请重试或切换下载线路。'
          : '暂时无法获取更新，请重试或切换下载线路。';
    this.set({
      ...this.state,
      status: this.operation === 'install' ? 'downloaded' : 'error',
      retry: this.operation === 'install' ? undefined : this.operation,
      error: message,
    });
    if (this.operation === 'install') this.emit('install-failed');
  }
  private set(state: UpdateState) {
    this.state = { ...state, source: this.source };
    this.emit('changed');
  }
  check(refreshDownloaded = false): Promise<UpdateState> {
    if (this.checking) return this.checking;
    if (this.downloading || ['downloading', 'installing'].includes(this.state.status) ||
        (this.state.status === 'downloaded' && !refreshDownloaded))
      return Promise.resolve(this.state);
    if (!app.isPackaged) return Promise.reject(new Error('请在安装版中检查更新。'));
    this.operation = 'check';
    this.lastFailure = undefined;
    this.checkingDownloaded = this.state.status === 'downloaded' ? this.state : undefined;
    this.set({ status: 'checking' });
    this.checking = (async () => {
      try {
        this.releaseMetadata = undefined;
        if (this.source === 'default') {
          this.releaseMetadata = await defaultRelease();
          // CNB serves the installer and blockmaps through the generic provider. Use
          // differential downloads by default, with electron-updater's full-download fallback.
          autoUpdater.disableDifferentialDownload = false;
          autoUpdater.setFeedURL({
            provider: 'generic',
            url: this.releaseMetadata.feedUrl,
            useMultipleRangeRequest: false,
          });
        } else this.githubFeed();
        await autoUpdater.checkForUpdates();
      } catch (error) {
        this.fail(error);
      }
      if (this.state.status === 'error' && this.checkingDownloaded) this.set(this.checkingDownloaded);
      return this.state;
    })().finally(() => {
      this.checking = undefined;
      this.checkingDownloaded = undefined;
    });
    return this.checking;
  }
  download(full = false): Promise<UpdateState> {
    if (this.downloading) return this.downloading;
    if (
      this.state.status !== 'available' &&
      !(this.state.status === 'error' && this.state.retry === 'download')
    )
      return Promise.reject(new Error('请先检查是否有新版本。'));
    this.operation = 'download';
    this.lastFailure = undefined;
    autoUpdater.disableDifferentialDownload = full;
    this.set({
      ...this.state,
      status: 'downloading',
      percent: 0,
      transferred: 0,
      bytesPerSecond: 0,
      error: undefined,
      retry: undefined,
    });
    this.downloading = (async () => {
      try {
        await autoUpdater.downloadUpdate();
      } catch (error) {
        this.fail(error);
      }
      return this.state;
    })().finally(() => {
      this.downloading = undefined;
    });
    return this.downloading;
  }
  install() {
    if (this.state.status !== 'downloaded') throw new Error('更新尚未完整下载并校验');
    this.operation = 'install';
    this.lastFailure = undefined;
    this.set({ ...this.state, status: 'installing', error: undefined });
    try {
      autoUpdater.quitAndInstall(true, true);
    } catch (error) {
      this.fail(error);
    }
  }
}
