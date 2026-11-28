import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Code2,
  Command,
  Download,
  Moon,
  PanelLeft,
  QrCode,
  Redo2,
  RefreshCw,
  Sun,
  Undo2,
  Zap,
} from 'lucide-react';
import type { PoolSnapshot } from '../types';

export interface TopBarProps {
  snapshot: PoolSnapshot;
  leftOpen: boolean;
  yamlOpen: boolean;
  reloadingMihomo: boolean;
  pendingUrlImport: string | null;
  onClearPendingUrl: () => void;
  onToggleLeft: () => void;
  onToggleYaml: () => void;
  onSelectProfile: (profileId: string) => Promise<void>;
  onRenameProfile: (profileId: string, newName: string) => Promise<void>;
  onUndo: () => Promise<void>;
  onRedo: () => Promise<void>;
  onSmartPaste: (text: string) => Promise<void>;
  onImportUrl: (url: string, name?: string) => Promise<void>;
  onReloadMihomo: () => Promise<void>;
  onToggleTheme: () => Promise<void>;
  onOpenQr: () => void;
  onOpenExport: (anchorRect: DOMRect) => void;
  onOpenCommandPalette: () => void;
  onOpenMihomoSettings: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  snapshot,
  leftOpen,
  yamlOpen,
  reloadingMihomo,
  pendingUrlImport,
  onClearPendingUrl,
  onToggleLeft,
  onToggleYaml,
  onSelectProfile,
  onRenameProfile,
  onUndo,
  onRedo,
  onSmartPaste,
  onImportUrl,
  onReloadMihomo,
  onToggleTheme,
  onOpenQr,
  onOpenExport,
  onOpenCommandPalette,
  onOpenMihomoSettings,
}) => {
  const active = snapshot.activeProfile;
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [quickInput, setQuickInput] = useState('');
  const [urlNameDraft, setUrlNameDraft] = useState('');
  const [submittingQuick, setSubmittingQuick] = useState(false);

  const menuRef = useRef<HTMLDivElement>(null);
  const exportBtnRef = useRef<HTMLButtonElement>(null);
  const quickInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (pendingUrlImport) {
      setQuickInput(pendingUrlImport);
      onClearPendingUrl();
      setTimeout(() => quickInputRef.current?.focus(), 20);
    }
  }, [pendingUrlImport, onClearPendingUrl]);

  useEffect(() => {
    if (!profileMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setProfileMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [profileMenuOpen]);

  const trimmedQuick = quickInput.trim();
  const isSingleUrl =
    /^https?:\/\/\S+$/i.test(trimmedQuick) && !trimmedQuick.includes('\n');

  const handleStartRename = () => {
    if (!active) return;
    setNameDraft(active.meta.name);
    setEditingName(true);
  };

  const handleCommitRename = async () => {
    if (!active) {
      setEditingName(false);
      return;
    }
    const next = nameDraft.trim();
    setEditingName(false);
    if (next && next !== active.meta.name) {
      await onRenameProfile(active.meta.id, next);
    }
  };

  const handleQuickSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmedQuick || submittingQuick) return;
    setSubmittingQuick(true);
    try {
      if (isSingleUrl) {
        await onImportUrl(trimmedQuick, urlNameDraft.trim() || undefined);
      } else {
        await onSmartPaste(trimmedQuick);
      }
      setQuickInput('');
      setUrlNameDraft('');
    } finally {
      setSubmittingQuick(false);
    }
  };

  const mihomoConfigured = Boolean(snapshot.settings.mihomoApiUrl.trim());
  const isDark = snapshot.settings.theme === 'dark';

  return (
    <header className="h-10 shrink-0 flex items-center justify-between gap-2 px-2.5 bg-app-panel border-b border-app-border select-none z-20">
      {/* Left: Sidebar Toggle + Brand + Active Profile + Undo/Redo */}
      <div className="flex items-center gap-1.5 min-w-0">
        <button
          type="button"
          onClick={onToggleLeft}
          title="侧栏 (Ctrl+B)"
          className={`h-7 w-7 inline-flex items-center justify-center rounded transition-colors ${
            leftOpen
              ? 'text-app-text bg-app-hover'
              : 'text-app-muted hover:text-app-text hover:bg-app-hover'
          }`}
        >
          <PanelLeft className="w-4 h-4" />
        </button>

        <span className="font-semibold text-[13px] text-app-text px-1 tracking-normal">
          ConfigBox
        </span>

        <span className="text-app-borderStrong">/</span>

        {active ? (
          <div className="relative flex items-center gap-0.5" ref={menuRef}>
            {editingName ? (
              <input
                type="text"
                value={nameDraft}
                autoFocus
                onChange={(e) => setNameDraft(e.target.value)}
                onBlur={handleCommitRename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleCommitRename();
                  if (e.key === 'Escape') setEditingName(false);
                }}
                className="h-6 w-36 px-1.5 text-[13px] font-medium rounded bg-app-elevated border border-blue-500 text-app-text outline-none"
              />
            ) : (
              <button
                type="button"
                onClick={handleStartRename}
                title="点击改名"
                className="h-7 max-w-[160px] truncate px-1.5 text-[13px] font-medium text-app-text hover:bg-app-hover rounded transition-colors"
              >
                {active.meta.name}
              </button>
            )}

            <button
              type="button"
              onClick={() => setProfileMenuOpen((v) => !v)}
              title="切换配置"
              className="h-7 w-5 inline-flex items-center justify-center rounded text-app-muted hover:text-app-text hover:bg-app-hover"
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>

            {profileMenuOpen && (
              <div className="absolute left-0 top-8 w-52 py-1 rounded-md bg-app-panel border border-app-borderStrong shadow-lg z-50 max-h-72 overflow-y-auto">
                {snapshot.profiles.map((p) => {
                  const isCurrent = p.id === active.meta.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setProfileMenuOpen(false);
                        onSelectProfile(p.id);
                      }}
                      className={`w-full px-2.5 py-1.5 text-left flex items-center justify-between gap-2 text-[12px] hover:bg-app-hover ${
                        isCurrent ? 'text-blue-600 dark:text-blue-400 font-medium' : 'text-app-text'
                      }`}
                    >
                      <span className="truncate">{p.name}</span>
                      <span className="flex items-center gap-1 shrink-0 tabular-nums text-app-muted">
                        {p.nodeCount}
                        {isCurrent && <Check className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <span className="text-[12px] text-app-muted px-1">无配置</span>
        )}

        <div className="flex items-center gap-0.5 ml-1">
          <button
            type="button"
            disabled={!snapshot.canUndo}
            onClick={onUndo}
            title="撤销 (Ctrl+Z)"
            className="h-7 w-7 inline-flex items-center justify-center rounded text-app-muted hover:text-app-text hover:bg-app-hover disabled:opacity-35 disabled:pointer-events-none"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!snapshot.canRedo}
            onClick={onRedo}
            title="重做 (Ctrl+Y)"
            className="h-7 w-7 inline-flex items-center justify-center rounded text-app-muted hover:text-app-text hover:bg-app-hover disabled:opacity-35 disabled:pointer-events-none"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Center: Smart Paste / URL Import / Quick Command Bar */}
      <form
        onSubmit={handleQuickSubmit}
        className="flex-1 max-w-md flex items-center gap-1.5 min-w-[200px]"
      >
        <div className="relative flex-1 flex items-center">
          <input
            ref={quickInputRef}
            type="text"
            value={quickInput}
            onChange={(e) => setQuickInput(e.target.value)}
            placeholder="粘贴节点 / 订阅链接..."
            className="w-full h-7 pl-2.5 pr-14 text-[12px] rounded bg-app-elevated border border-app-border focus:border-blue-500 text-app-text placeholder:text-app-faint outline-none transition-colors"
          />
          {!trimmedQuick && (
            <button
              type="button"
              onClick={onOpenCommandPalette}
              title="快捷命令 (Ctrl+K)"
              className="absolute right-1.5 h-5 px-1.5 inline-flex items-center gap-0.5 rounded text-[11px] font-mono text-app-muted bg-app-panel border border-app-border hover:text-app-text"
            >
              <Command className="w-2.5 h-2.5" />K
            </button>
          )}
        </div>

        {isSingleUrl && (
          <input
            type="text"
            value={urlNameDraft}
            onChange={(e) => setUrlNameDraft(e.target.value)}
            placeholder="名称"
            className="w-24 h-7 px-2 text-[12px] rounded bg-app-elevated border border-app-border focus:border-blue-500 text-app-text placeholder:text-app-faint outline-none"
          />
        )}

        {trimmedQuick && (
          <button
            type="submit"
            disabled={submittingQuick}
            className="h-7 px-2.5 rounded text-[12px] font-medium bg-blue-600 hover:bg-blue-700 text-white shrink-0 disabled:opacity-50"
          >
            {submittingQuick ? '导入中' : '导入'}
          </button>
        )}
      </form>

      {/* Right: Status + Hot Reload + QR + Export + Theme + YAML */}
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={onOpenMihomoSettings}
          className="h-7 px-2 inline-flex items-center gap-1.5 rounded text-[12px] text-app-muted hover:text-app-text hover:bg-app-hover transition-colors"
        >
          <span
            className={`w-2 h-2 rounded-full ${
              mihomoConfigured ? 'bg-emerald-500' : 'bg-slate-400 dark:bg-slate-600'
            }`}
          />
          <span>{mihomoConfigured ? '核心已连' : '未连接'}</span>
        </button>

        <button
          type="button"
          onClick={onReloadMihomo}
          disabled={reloadingMihomo}
          title="热重载 (Ctrl+S)"
          className="h-7 px-2.5 inline-flex items-center gap-1 rounded text-[12px] font-medium bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60 transition-colors"
        >
          {reloadingMihomo ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Zap className="w-3.5 h-3.5" />
          )}
          <span>热重载</span>
        </button>

        <button
          type="button"
          onClick={onOpenQr}
          title="局域网扫码"
          className="h-7 w-7 inline-flex items-center justify-center rounded text-app-muted hover:text-app-text hover:bg-app-hover"
        >
          <QrCode className="w-3.5 h-3.5" />
        </button>

        <button
          ref={exportBtnRef}
          type="button"
          onClick={() => {
            if (exportBtnRef.current) {
              onOpenExport(exportBtnRef.current.getBoundingClientRect());
            }
          }}
          className="h-7 px-2 inline-flex items-center gap-1 rounded text-[12px] text-app-text bg-app-elevated hover:bg-app-hover border border-app-border transition-colors"
        >
          <Download className="w-3.5 h-3.5 text-app-muted" />
          <span>导出</span>
          <ChevronDown className="w-3 h-3 text-app-muted" />
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          title={isDark ? '浅色' : '深色'}
          className="h-7 w-7 inline-flex items-center justify-center rounded text-app-muted hover:text-app-text hover:bg-app-hover"
        >
          {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
        </button>

        <button
          type="button"
          onClick={onToggleYaml}
          title={'YAML (Ctrl+\\)'}
          className={`h-7 px-2 inline-flex items-center gap-1 rounded text-[12px] font-medium border transition-colors ${
            yamlOpen
              ? 'bg-app-active border-blue-500/40 text-blue-600 dark:text-blue-400'
              : 'bg-app-elevated border-app-border text-app-muted hover:text-app-text'
          }`}
        >
          <Code2 className="w-3.5 h-3.5" />
          <span>YAML</span>
        </button>
      </div>
    </header>
  );
};
