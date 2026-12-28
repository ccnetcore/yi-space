import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Calculator, Check, Copy, LoaderCircle, Lock } from 'lucide-react';
import type { SshDirUsage, SshFileRequest, SshFileStat, SshFileType } from '../shared/ssh-files';
import { fileSize } from './file-card';
import { IconButton, Modal } from './ui';
import { WorkspaceFileIcon } from './workspace-file-icon';

const typeLabels: Record<SshFileType, string> = {
  file: '普通文件',
  directory: '文件夹',
  symlink: '符号链接',
  fifo: '命名管道',
  socket: '套接字',
  block: '块设备',
  character: '字符设备',
  other: '特殊文件',
};

const permGroups = [
  { label: '所有者', shift: 6 },
  { label: '所属组', shift: 3 },
  { label: '其他用户', shift: 0 },
] as const;

const permBits = [
  { label: '读 (r)', bit: 4 },
  { label: '写 (w)', bit: 2 },
  { label: '执行 (x)', bit: 1 },
] as const;

function formatTime(ms?: number) {
  if (!ms || !Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString();
}

function formatOctalInput(mode: number) {
  return (mode & 0o7777).toString(8).padStart(4, '0');
}

function parseOctalInput(value: string) {
  const trimmed = value.trim();
  if (!/^[0-7]{3,4}$/.test(trimmed)) return undefined;
  return parseInt(trimmed, 8);
}

type Operation = Omit<SshFileRequest, 'id'>;

export function SshFileProperties({
  stat,
  call,
  onClose,
  onUpdated,
}: {
  stat: SshFileStat;
  call: <T>(op: Operation) => Promise<T>;
  onClose: () => void;
  onUpdated: (next: SshFileStat) => void;
}) {
  const [usage, setUsage] = useState<SshDirUsage>();
  const [calculating, setCalculating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [editingMode, setEditingMode] = useState(false);
  const [modeValue, setModeValue] = useState(stat.mode);
  const [octalText, setOctalText] = useState(stat.octal);
  const [savingMode, setSavingMode] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setUsage(undefined);
    setCalculating(false);
    setEditingMode(false);
    setModeValue(stat.mode);
    setOctalText(stat.octal);
    setError('');
  }, [stat.path, stat.mode, stat.octal]);

  const canChmod = !stat.link && stat.path !== '/';
  const parsedMode = parseOctalInput(octalText);
  const modeChanged = parsedMode !== undefined && parsedMode !== stat.mode;

  async function copyPath() {
    try {
      await window.yispace.call('clipboard.write', stat.path);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function calculateUsage() {
    if (calculating) return;
    setError('');
    setCalculating(true);
    try {
      const result = await call<SshDirUsage>({ action: 'usage', path: stat.path });
      setUsage(result);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setCalculating(false);
    }
  }

  function toggleBit(shift: number, bit: number) {
    const mask = bit << shift;
    const next = modeValue ^ mask;
    setModeValue(next);
    setOctalText(formatOctalInput(next));
  }

  async function savePermissions() {
    if (savingMode || parsedMode === undefined) return;
    setError('');
    setSavingMode(true);
    try {
      const updated = await call<SshFileStat>({
        action: 'chmod',
        path: stat.path,
        mode: parsedMode,
      });
      setEditingMode(false);
      onUpdated(updated);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSavingMode(false);
    }
  }

  return createPortal(
    <Modal title="属性" className="ssh-props-modal" onClose={() => { if (!savingMode) onClose(); }}>
      <div className="ssh-props">
        <div className="ssh-props-hero">
          <div className="ssh-props-icon">
            <WorkspaceFileIcon entry={{ name: stat.name, directory: stat.directory }} />
          </div>
          <div className="ssh-props-title">
            <strong title={stat.name}>{stat.name}</strong>
            <span className="ssh-props-badge">{typeLabels[stat.type]}</span>
          </div>
        </div>

        <dl className="ssh-props-grid">
          <dt>完整路径</dt>
          <dd className="ssh-props-path-row">
            <code title={stat.path}>{stat.path}</code>
            <IconButton title={copied ? '已复制' : '复制路径'} onClick={() => void copyPath()}>
              {copied ? <Check size={14} /> : <Copy size={14} />}
            </IconButton>
          </dd>

          {stat.link && (
            <>
              <dt>链接目标</dt>
              <dd>
                <code title={stat.linkTarget || ''}>{stat.linkTarget || '（无法读取）'}</code>
              </dd>
            </>
          )}

          <dt>大小</dt>
          <dd className="ssh-props-size">
            {stat.directory && !stat.link ? (
              usage ? (
                <div className="ssh-props-usage">
                  <span>
                    {fileSize(usage.bytes)} ({usage.bytes.toLocaleString()} 字节)
                  </span>
                  <small>
                    共 {usage.files.toLocaleString()} 个文件，{usage.directories.toLocaleString()} 个文件夹
                    {usage.truncated ? '（已达统计上限）' : ''}
                  </small>
                </div>
              ) : (
                <div className="ssh-props-usage-action">
                  <span>{fileSize(stat.size)}（目录项）</span>
                  <button
                    type="button"
                    className="ssh-props-inline-btn"
                    disabled={calculating}
                    onClick={() => void calculateUsage()}
                  >
                    {calculating ? <LoaderCircle className="spin" size={13} /> : <Calculator size={13} />}
                    {calculating ? '统计中…' : '计算大小'}
                  </button>
                </div>
              )
            ) : (
              <span>
                {fileSize(stat.size)} ({stat.size.toLocaleString()} 字节)
              </span>
            )}
          </dd>

          <dt>权限</dt>
          <dd className="ssh-props-perm-row">
            <code>{stat.permissions}</code>
            <span className="ssh-props-octal">{stat.octal}</span>
            {canChmod && (
              <button
                type="button"
                className="ssh-props-inline-btn"
                disabled={savingMode}
                onClick={() => {
                  setEditingMode((value) => !value);
                  setModeValue(stat.mode);
                  setOctalText(stat.octal);
                  setError('');
                }}
              >
                <Lock size={12} />
                {editingMode ? '取消修改' : '修改权限'}
              </button>
            )}
          </dd>

          {editingMode && canChmod && (
            <div className="ssh-props-chmod" role="group" aria-label="修改权限">
              <div className="ssh-props-chmod-matrix">
                <span />
                {permBits.map((item) => (
                  <span key={item.bit} className="ssh-props-chmod-head">
                    {item.label}
                  </span>
                ))}
                {permGroups.map((group) => (
                  <div className="ssh-props-chmod-row" key={group.label}>
                    <span className="ssh-props-chmod-group">{group.label}</span>
                    {permBits.map((item) => {
                      const checked = Boolean((modeValue >> group.shift) & item.bit);
                      return (
                        <label key={item.bit} className="ssh-props-chmod-cell">
                          <input
                            type="checkbox"
                            aria-label={`${group.label} ${item.label}`}
                            checked={checked}
                            onChange={() => toggleBit(group.shift, item.bit)}
                          />
                        </label>
                      );
                    })}
                  </div>
                ))}
              </div>
              <div className="ssh-props-chmod-bar">
                <label>
                  八进制
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={4}
                    aria-label="八进制权限"
                    value={octalText}
                    onChange={(event) => {
                      const raw = event.target.value;
                      setOctalText(raw);
                      const parsed = parseOctalInput(raw);
                      if (parsed !== undefined) setModeValue(parsed);
                    }}
                  />
                </label>
                <button
                  type="button"
                  className="primary"
                  disabled={savingMode || !modeChanged}
                  onClick={() => void savePermissions()}
                >
                  {savingMode ? '应用中…' : '应用权限'}
                </button>
              </div>
            </div>
          )}

          <dt>所有者</dt>
          <dd>
            {stat.owner ? `${stat.owner} (${stat.uid})` : `UID ${stat.uid}`}
          </dd>

          <dt>所属组</dt>
          <dd>
            {stat.group ? `${stat.group} (${stat.gid})` : `GID ${stat.gid}`}
          </dd>

          <dt>修改时间</dt>
          <dd>{formatTime(stat.mtime)}</dd>

          <dt>访问时间</dt>
          <dd>{formatTime(stat.atime)}</dd>

          {stat.ctime !== undefined && (
            <>
              <dt>状态变更</dt>
              <dd>{formatTime(stat.ctime)}</dd>
            </>
          )}

          {stat.inode !== undefined && (
            <>
              <dt>Inode</dt>
              <dd>
                <code>{stat.inode}</code>
                {stat.links !== undefined ? ` · 硬链接 ${stat.links}` : ''}
              </dd>
            </>
          )}
        </dl>

        {error && (
          <p className="ssh-props-error" role="alert">
            {error}
          </p>
        )}

        <div className="button-row">
          <button type="button" disabled={savingMode} onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </Modal>,
    document.body,
  );
}