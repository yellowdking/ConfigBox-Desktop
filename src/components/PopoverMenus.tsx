import React, { useEffect, useMemo, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  Archive,
  Check,
  Copy,
  Download,
  ExternalLink,
  FolderUp,
  GitMerge,
  Globe,
  Link2,
  Moon,
  QrCode,
  Redo2,
  RefreshCw,
  Rss,
  Search,
  Settings,
  Sun,
  Undo2,
  X,
  Zap,
} from 'lucide-react';
import type { DesktopSettings, PoolSnapshot, ProfileTab, WorkspaceSection } from '../types';

function buildSubUrl(
  host: string,
  port: number,
  targetSlug: string,
  token: string,
): string {
  const isLoopback = host === '127.0.0.1' || host === 'localhost';
  const base = `http://${host}:${port}/sub/${encodeURIComponent(targetSlug)}`;
  if (isLoopback || !token) return base;
  return `${base}?token=${encodeURIComponent(token)}`;
}

/* ===========================
 * 1. LAN / Tailscale QR Popover
 * =========================== */
export interface QrSharePopoverProps {
  open: boolean;
  snapshot: PoolSnapshot;
  onClose: () => void;
  onUpdateSettings: (settings: DesktopSettings) => Promise<void>;
  onResetLanToken: () => Promise<void>;
  onNotify: (msg: string) => void;
}

export const QrSharePopover: React.FC<QrSharePopoverProps> = ({
  open,
  snapshot,
  onClose,
  onUpdateSettings,
  onResetLanToken,
  onNotify,
}) => {
  const { settings, lanIps, profiles, activeProfile } = snapshot;
  const availableHosts = useMemo(() => {
    const list = [...lanIps];
    if (!list.includes('127.0.0.1')) list.push('127.0.0.1');
    return list;
  }, [lanIps]);

  const [selectedHost, setSelectedHost] = useState<string>(
    () => lanIps[0] || '127.0.0.1',
  );
  const [targetSlug, setTargetSlug] = useState<string>('active.yaml');
  const [qrMode, setQrMode] = useState<'sub' | 'clash'>('sub');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (lanIps.length > 0 && selectedHost === '127.0.0.1') {
      setSelectedHost(lanIps[0]);
    }
  }, [lanIps, selectedHost]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const effectiveHost = settings.lanShare ? selectedHost : '127.0.0.1';
  const rawSubUrl = buildSubUrl(
    effectiveHost,
    settings.subPort,
    targetSlug,
    settings.lanToken,
  );
  const profileTitle =
    targetSlug === 'active.yaml'
      ? activeProfile?.meta.name || 'ConfigBox'
      : profiles.find((p) => `${p.alias || p.id}.yaml` === targetSlug)?.name || 'ConfigBox';

  const qrValue =
    qrMode === 'sub'
      ? rawSubUrl
      : `clash://install-config?url=${encodeURIComponent(rawSubUrl)}&name=${encodeURIComponent(
          profileTitle,
        )}`;

  const handleCopy = async () => {
    await navigator.clipboard.writeText(rawSubUrl);
    setCopied(true);
    onNotify('已复制链接');
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/35 flex items-center justify-center p-4 select-none"
    >
      <div className="w-[320px] rounded-lg bg-app-panel border border-app-borderStrong shadow-2xl p-3.5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 bg-app-elevated p-0.5 rounded border border-app-border">
            <button
              type="button"
              onClick={() => setQrMode('sub')}
              className={`h-6 px-2.5 rounded text-[12px] font-medium ${
                qrMode === 'sub'
                  ? 'bg-app-panel text-app-text shadow-sm'
                  : 'text-app-muted hover:text-app-text'
              }`}
            >
              订阅码
            </button>
            <button
              type="button"
              onClick={() => setQrMode('clash')}
              className={`h-6 px-2.5 rounded text-[12px] font-medium ${
                qrMode === 'clash'
                  ? 'bg-app-panel text-app-text shadow-sm'
                  : 'text-app-muted hover:text-app-text'
              }`}
            >
              直装码
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="h-6 w-6 inline-flex items-center justify-center rounded text-app-muted hover:text-app-text hover:bg-app-hover"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* LAN Share Toggle + IP & Target Selectors */}
        <div className="space-y-2 text-[12px]">
          <div className="flex items-center justify-between">
            <span className="text-app-muted">局域网共享</span>
            <div className="flex items-center gap-2">
              {settings.lanShare && (
                <button
                  type="button"
                  onClick={onResetLanToken}
                  className="text-[11px] text-app-muted hover:text-app-text"
                >
                  重置口令
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  onUpdateSettings({ ...settings, lanShare: !settings.lanShare })
                }
                className={`w-8 h-[18px] rounded-full transition-colors relative ${
                  settings.lanShare ? 'bg-blue-600' : 'bg-slate-300 dark:bg-slate-600'
                }`}
              >
                <span
                  className={`block w-3.5 h-3.5 rounded-full bg-white transition-transform ${
                    settings.lanShare ? 'translate-x-4' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <select
              value={effectiveHost}
              disabled={!settings.lanShare}
              onChange={(e) => setSelectedHost(e.target.value)}
              className="h-7 px-2 rounded bg-app-elevated border border-app-border text-app-text text-[12px] font-mono outline-none disabled:opacity-60"
            >
              {availableHosts.map((ip) => (
                <option key={ip} value={ip}>
                  {ip}
                </option>
              ))}
            </select>

            <select
              value={targetSlug}
              onChange={(e) => setTargetSlug(e.target.value)}
              className="h-7 px-2 rounded bg-app-elevated border border-app-border text-app-text text-[12px] outline-none"
            >
              <option value="active.yaml">当前激活</option>
              {profiles.map((p) => {
                const slug = `${p.alias || p.id}.yaml`;
                return (
                  <option key={p.id} value={slug}>
                    {p.name}
                  </option>
                );
              })}
            </select>
          </div>
        </div>

        {/* Crisp QR Code */}
        <div className="flex justify-center py-2">
          <div className="p-3 rounded-lg bg-white border border-slate-200 shadow-sm">
            <QRCodeSVG value={qrValue} size={184} level="M" />
          </div>
        </div>

        {/* URL Copy Bar */}
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            readOnly
            value={rawSubUrl}
            className="flex-1 min-w-0 h-7 px-2 rounded bg-app-elevated border border-app-border font-mono text-[11px] text-app-muted outline-none"
          />
          <button
            type="button"
            onClick={handleCopy}
            className="h-7 px-2.5 inline-flex items-center gap-1 rounded text-[12px] bg-blue-600 hover:bg-blue-700 text-white shrink-0"
          >
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            <span>复制</span>
          </button>
        </div>
      </div>
    </div>
  );
};

/* ===========================
 * 2. Export Dropdown Popover
 * =========================== */
export interface ExportMenuPopoverProps {
  anchorRect: DOMRect | null;
  snapshot: PoolSnapshot;
  onClose: () => void;
  onOpenQr: () => void;
  onExportBackup: () => Promise<void>;
  onImportBackup: (dataB64: string, merge: boolean) => Promise<void>;
  onNotify: (msg: string) => void;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export const ExportMenuPopover: React.FC<ExportMenuPopoverProps> = ({
  anchorRect,
  snapshot,
  onClose,
  onOpenQr,
  onExportBackup,
  onImportBackup,
  onNotify,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const backupInputRef = useRef<HTMLInputElement>(null);
  const [pendingBackupB64, setPendingBackupB64] = useState<string | null>(null);

  useEffect(() => {
    if (!anchorRect) {
      setPendingBackupB64(null);
      return;
    }
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [anchorRect, onClose]);

  if (!anchorRect) return null;

  const localUrl = `http://127.0.0.1:${snapshot.settings.subPort}/sub/active.yaml`;
  const profileName = snapshot.activeProfile?.meta.name || 'configbox';

  const handleCopyLink = async () => {
    await navigator.clipboard.writeText(localUrl);
    onNotify('已复制链接');
    onClose();
  };

  const handleInstallClient = () => {
    const uri = `clash://install-config?url=${encodeURIComponent(
      localUrl,
    )}&name=${encodeURIComponent(profileName)}`;
    window.open(uri, '_self');
    onClose();
  };

  const handleDownloadYaml = () => {
    if (!snapshot.compiledYaml) return;
    const blob = new Blob([snapshot.compiledYaml], { type: 'text/yaml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${profileName}.yaml`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify('已导出 YAML');
    onClose();
  };

  const handleBackupFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const buf = await file.arrayBuffer();
    setPendingBackupB64(arrayBufferToBase64(buf));
  };

  const left = Math.min(anchorRect.right - 188, window.innerWidth - 196);
  const top = anchorRect.bottom + 4;

  return (
    <div
      ref={menuRef}
      style={{ left: Math.max(8, left), top }}
      className="fixed w-[188px] py-1 rounded-md bg-app-panel border border-app-borderStrong shadow-xl z-50 text-[12px] select-none"
    >
      <input
        ref={backupInputRef}
        type="file"
        accept=".configbox,.zip"
        onChange={handleBackupFilePick}
        className="hidden"
      />

      <button
        type="button"
        onClick={handleCopyLink}
        className="w-full px-3 py-1.5 text-left flex items-center gap-2 text-app-text hover:bg-app-hover"
      >
        <Link2 className="w-3.5 h-3.5 text-app-muted" />
        <span>复制链接</span>
      </button>

      <button
        type="button"
        onClick={handleInstallClient}
        className="w-full px-3 py-1.5 text-left flex items-center gap-2 text-app-text hover:bg-app-hover"
      >
        <ExternalLink className="w-3.5 h-3.5 text-app-muted" />
        <span>导入客户端</span>
      </button>

      <button
        type="button"
        onClick={() => {
          onClose();
          onOpenQr();
        }}
        className="w-full px-3 py-1.5 text-left flex items-center gap-2 text-app-text hover:bg-app-hover"
      >
        <QrCode className="w-3.5 h-3.5 text-app-muted" />
        <span>局域网扫码</span>
      </button>

      <button
        type="button"
        onClick={handleDownloadYaml}
        className="w-full px-3 py-1.5 text-left flex items-center gap-2 text-app-text hover:bg-app-hover"
      >
        <Download className="w-3.5 h-3.5 text-app-muted" />
        <span>导出 YAML</span>
      </button>

      <div className="my-1 border-t border-app-border" />

      <button
        type="button"
        onClick={async () => {
          onClose();
          await onExportBackup();
        }}
        className="w-full px-3 py-1.5 text-left flex items-center gap-2 text-app-text hover:bg-app-hover"
      >
        <Archive className="w-3.5 h-3.5 text-app-muted" />
        <span>备份导出 (.configbox)</span>
      </button>

      {!pendingBackupB64 ? (
        <button
          type="button"
          onClick={() => backupInputRef.current?.click()}
          className="w-full px-3 py-1.5 text-left flex items-center gap-2 text-app-text hover:bg-app-hover"
        >
          <FolderUp className="w-3.5 h-3.5 text-app-muted" />
          <span>备份恢复</span>
        </button>
      ) : (
        <div className="px-2.5 py-1.5 flex items-center justify-between gap-1 bg-app-elevated">
          <span className="text-[11px] text-app-muted">恢复方式:</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={async () => {
                const b64 = pendingBackupB64;
                setPendingBackupB64(null);
                onClose();
                await onImportBackup(b64, true);
              }}
              className="px-2 py-0.5 rounded bg-blue-600 text-white text-[11px]"
            >
              合并
            </button>
            <button
              type="button"
              onClick={async () => {
                const b64 = pendingBackupB64;
                setPendingBackupB64(null);
                onClose();
                await onImportBackup(b64, false);
              }}
              className="px-2 py-0.5 rounded bg-rose-600 text-white text-[11px]"
            >
              覆盖
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

/* ===========================
 * 3. Quick Command Palette (Ctrl+K)
 * =========================== */
export interface CommandPaletteProps {
  open: boolean;
  snapshot: PoolSnapshot;
  onClose: () => void;
  onNavigate: (section: WorkspaceSection, tab?: ProfileTab) => void;
  onSelectProfile: (profileId: string) => Promise<void>;
  onReloadMihomo: () => Promise<void>;
  onUndo: () => Promise<void>;
  onRedo: () => Promise<void>;
  onToggleTheme: () => Promise<void>;
  onOpenQr: () => void;
  onExportBackup: () => Promise<void>;
  onRefreshAllSubs: () => Promise<void>;
}

interface CommandItem {
  id: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  run: () => void | Promise<void>;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  snapshot,
  onClose,
  onNavigate,
  onSelectProfile,
  onReloadMihomo,
  onUndo,
  onRedo,
  onToggleTheme,
  onOpenQr,
  onExportBackup,
  onRefreshAllSubs,
}) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  const items: CommandItem[] = useMemo(() => {
    const list: CommandItem[] = [
      {
        id: 'nav-nodes',
        label: '节点',
        hint: '当前配置',
        icon: <Globe className="w-3.5 h-3.5" />,
        run: () => onNavigate('profile', 'nodes'),
      },
      {
        id: 'nav-groups',
        label: '策略组',
        hint: '当前配置',
        icon: <GitMerge className="w-3.5 h-3.5" />,
        run: () => onNavigate('profile', 'groups'),
      },
      {
        id: 'nav-rules',
        label: '规则',
        hint: '当前配置',
        icon: <Search className="w-3.5 h-3.5" />,
        run: () => onNavigate('profile', 'rules'),
      },
      {
        id: 'nav-settings',
        label: '设置',
        hint: '基础与系统',
        icon: <Settings className="w-3.5 h-3.5" />,
        run: () => onNavigate('profile', 'settings'),
      },
      {
        id: 'nav-pool',
        label: '节点池',
        hint: `${snapshot.globalNodePool.length}`,
        icon: <Globe className="w-3.5 h-3.5" />,
        run: () => onNavigate('pool'),
      },
      {
        id: 'nav-composer',
        label: '撮合',
        icon: <GitMerge className="w-3.5 h-3.5" />,
        run: () => onNavigate('composer'),
      },
      {
        id: 'nav-subs',
        label: '订阅源',
        icon: <Rss className="w-3.5 h-3.5" />,
        run: () => onNavigate('subs'),
      },
      {
        id: 'act-reload',
        label: '热重载',
        hint: 'Ctrl+S',
        icon: <Zap className="w-3.5 h-3.5" />,
        run: () => onReloadMihomo(),
      },
      {
        id: 'act-subs-refresh',
        label: '全部更新订阅源',
        icon: <RefreshCw className="w-3.5 h-3.5" />,
        run: () => onRefreshAllSubs(),
      },
      {
        id: 'act-qr',
        label: '局域网扫码',
        icon: <QrCode className="w-3.5 h-3.5" />,
        run: () => onOpenQr(),
      },
      {
        id: 'act-theme',
        label: snapshot.settings.theme === 'dark' ? '切换浅色' : '切换深色',
        icon:
          snapshot.settings.theme === 'dark' ? (
            <Sun className="w-3.5 h-3.5" />
          ) : (
            <Moon className="w-3.5 h-3.5" />
          ),
        run: () => onToggleTheme(),
      },
      {
        id: 'act-backup',
        label: '备份导出 (.configbox)',
        icon: <Archive className="w-3.5 h-3.5" />,
        run: () => onExportBackup(),
      },
    ];

    if (snapshot.canUndo) {
      list.push({
        id: 'act-undo',
        label: '撤销',
        hint: 'Ctrl+Z',
        icon: <Undo2 className="w-3.5 h-3.5" />,
        run: () => onUndo(),
      });
    }
    if (snapshot.canRedo) {
      list.push({
        id: 'act-redo',
        label: '重做',
        hint: 'Ctrl+Y',
        icon: <Redo2 className="w-3.5 h-3.5" />,
        run: () => onRedo(),
      });
    }

    for (const p of snapshot.profiles) {
      list.push({
        id: `prof-${p.id}`,
        label: `切换配置: ${p.name}`,
        hint: `${p.nodeCount} 节点`,
        icon: <Check className="w-3.5 h-3.5" />,
        run: async () => {
          await onSelectProfile(p.id);
          onNavigate('profile', 'nodes');
        },
      });
    }

    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        (item.hint && item.hint.toLowerCase().includes(q)),
    );
  }, [
    snapshot,
    query,
    onNavigate,
    onSelectProfile,
    onReloadMihomo,
    onUndo,
    onRedo,
    onToggleTheme,
    onOpenQr,
    onExportBackup,
    onRefreshAllSubs,
  ]);

  if (!open) return null;

  const safeIdx = Math.min(activeIndex, Math.max(0, items.length - 1));

  const executeItem = async (item: CommandItem | undefined) => {
    if (!item) return;
    onClose();
    await item.run();
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/35 flex items-start justify-center pt-20 p-4 select-none"
    >
      <div className="w-[440px] rounded-lg bg-app-panel border border-app-borderStrong shadow-2xl overflow-hidden">
        <div className="h-10 px-3 border-b border-app-border flex items-center gap-2">
          <Search className="w-4 h-4 text-app-muted shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIndex((i) => Math.min(i + 1, Math.max(0, items.length - 1)));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIndex((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                executeItem(items[safeIdx]);
              }
            }}
            placeholder="跳转配置或执行动作..."
            className="flex-1 bg-transparent text-[13px] text-app-text outline-none placeholder:text-app-faint"
          />
        </div>

        <div className="max-h-72 overflow-y-auto py-1">
          {items.length === 0 ? (
            <div className="py-6 text-center text-[12px] text-app-muted">无匹配命令</div>
          ) : (
            items.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => executeItem(item)}
                className={`w-full h-8 px-3 flex items-center justify-between text-[12px] ${
                  idx === safeIdx
                    ? 'bg-app-active text-blue-600 dark:text-blue-400 font-medium'
                    : 'text-app-text hover:bg-app-hover'
                }`}
              >
                <span className="flex items-center gap-2 truncate">
                  <span className="text-app-muted">{item.icon}</span>
                  <span className="truncate">{item.label}</span>
                </span>
                {item.hint && (
                  <span className="text-[11px] text-app-muted font-mono shrink-0 ml-2">
                    {item.hint}
                  </span>
                )}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
