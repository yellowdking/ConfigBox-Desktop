import React, { useEffect, useRef, useState } from 'react';
import {
  Copy,
  FilePlus2,
  FileUp,
  GitMerge,
  Globe,
  Link2,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Rss,
  Trash2,
  Edit3,
} from 'lucide-react';
import type { PoolSnapshot, ProfileMeta, WorkspaceSection } from '../types';

export interface LeftSidebarProps {
  snapshot: PoolSnapshot;
  section: WorkspaceSection;
  onChangeSection: (section: WorkspaceSection) => void;
  onSelectProfile: (profileId: string) => Promise<void>;
  onCreateBlank: (name: string) => Promise<void>;
  onImportYaml: (name: string, rawYaml: string) => Promise<void>;
  onImportUrl: (url: string, name?: string) => Promise<void>;
  onRenameProfile: (profileId: string, newName: string) => Promise<void>;
  onDuplicateProfile: (profileId: string) => Promise<void>;
  onDeleteProfile: (profileId: string) => Promise<void>;
  onRefreshSubscription: (profileId: string) => Promise<void>;
  onSyncFromPool: (profileId: string) => Promise<void>;
  onComposeWithBase: (profileId: string) => void;
  onCopyProfileLink: (profile: ProfileMeta) => void;
  onDropNodesToProfile: (
    nodeIds: string[],
    targetProfileId: string,
    moveNodes: boolean,
    targetGroups: string[],
  ) => Promise<void>;
}

type AddMode = null | 'menu' | 'blank' | 'url';

interface ContextMenuState {
  x: number;
  y: number;
  profile: ProfileMeta;
}

export const LeftSidebar: React.FC<LeftSidebarProps> = ({
  snapshot,
  section,
  onChangeSection,
  onSelectProfile,
  onCreateBlank,
  onImportYaml,
  onImportUrl,
  onRenameProfile,
  onDuplicateProfile,
  onDeleteProfile,
  onRefreshSubscription,
  onSyncFromPool,
  onComposeWithBase,
  onCopyProfileLink,
  onDropNodesToProfile,
}) => {
  const [addMode, setAddMode] = useState<AddMode>(null);
  const [blankName, setBlankName] = useState('');
  const [urlInput, setUrlInput] = useState('');
  const [urlName, setUrlName] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [dragOverProfileId, setDragOverProfileId] = useState<string | null>(null);
  const [dragOverGroup, setDragOverGroup] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const addRef = useRef<HTMLDivElement>(null);
  const ctxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (addMode === 'menu' && addRef.current && !addRef.current.contains(e.target as Node)) {
        setAddMode(null);
      }
      if (ctxMenu && ctxRef.current && !ctxRef.current.contains(e.target as Node)) {
        setCtxMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setAddMode(null);
        setCtxMenu(null);
        setRenamingId(null);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [addMode, ctxMenu]);

  const activeId = snapshot.activeProfile?.meta.id ?? '';
  const totalSubs = snapshot.activeProfile?.nodeSubscriptions.length ?? 0;

  const handleCreateBlank = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = blankName.trim() || `新配置 ${snapshot.profiles.length + 1}`;
    setAddMode(null);
    setBlankName('');
    await onCreateBlank(name);
    onChangeSection('profile');
  };

  const handleImportUrlSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = urlInput.trim();
    if (!url) return;
    const name = urlName.trim() || undefined;
    setAddMode(null);
    setUrlInput('');
    setUrlName('');
    await onImportUrl(url, name);
    onChangeSection('profile');
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const text = await file.text();
    const baseName = file.name.replace(/\.(ya?ml|txt|conf)$/i, '') || '导入配置';
    setAddMode(null);
    await onImportYaml(baseName, text);
    onChangeSection('profile');
  };

  const commitRename = async (profileId: string) => {
    const next = renameDraft.trim();
    setRenamingId(null);
    if (!next) return;
    const current = snapshot.profiles.find((p) => p.id === profileId);
    if (current && current.name !== next) {
      await onRenameProfile(profileId, next);
    }
  };

  const parseDraggedNodeIds = (e: React.DragEvent): string[] | null => {
    const raw = e.dataTransfer.getData('application/configbox-nodes');
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map(String);
      }
    } catch {
      return null;
    }
    return null;
  };

  const hasNodePayload = (e: React.DragEvent): boolean =>
    Array.from(e.dataTransfer.types).includes('application/configbox-nodes');

  return (
    <aside className="w-[210px] shrink-0 h-full flex flex-col bg-app-panel border-r border-app-border select-none">
      {/* Global Views */}
      <div className="p-2 space-y-0.5">
        <button
          type="button"
          onClick={() => onChangeSection('pool')}
          className={`w-full h-8 px-2.5 rounded flex items-center justify-between text-[13px] transition-colors ${
            section === 'pool'
              ? 'bg-app-active text-blue-600 dark:text-blue-400 font-medium'
              : 'text-app-text hover:bg-app-hover'
          }`}
        >
          <span className="flex items-center gap-2">
            <Globe className="w-3.5 h-3.5 shrink-0" />
            <span>节点池</span>
          </span>
          <span className="text-[11px] tabular-nums text-app-muted">
            {snapshot.globalNodePool.length}
          </span>
        </button>

        <button
          type="button"
          onClick={() => onChangeSection('composer')}
          className={`w-full h-8 px-2.5 rounded flex items-center justify-between text-[13px] transition-colors ${
            section === 'composer'
              ? 'bg-app-active text-blue-600 dark:text-blue-400 font-medium'
              : 'text-app-text hover:bg-app-hover'
          }`}
        >
          <span className="flex items-center gap-2">
            <GitMerge className="w-3.5 h-3.5 shrink-0" />
            <span>撮合</span>
          </span>
        </button>

        <button
          type="button"
          onClick={() => onChangeSection('subs')}
          className={`w-full h-8 px-2.5 rounded flex items-center justify-between text-[13px] transition-colors ${
            section === 'subs'
              ? 'bg-app-active text-blue-600 dark:text-blue-400 font-medium'
              : 'text-app-text hover:bg-app-hover'
          }`}
        >
          <span className="flex items-center gap-2">
            <Rss className="w-3.5 h-3.5 shrink-0" />
            <span>订阅源</span>
          </span>
          <span className="text-[11px] tabular-nums text-app-muted">{totalSubs}</span>
        </button>
      </div>

      <div className="border-t border-app-border mx-2" />

      {/* Profile Pool Header */}
      <div className="px-3 pt-2.5 pb-1 flex items-center justify-between relative" ref={addRef}>
        <span className="text-[11px] font-semibold text-app-muted tracking-wide">配置池</span>
        <button
          type="button"
          onClick={() => setAddMode((m) => (m === 'menu' ? null : 'menu'))}
          title="新建配置"
          className="h-6 w-6 inline-flex items-center justify-center rounded text-app-muted hover:text-app-text hover:bg-app-hover"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>

        <input
          ref={fileInputRef}
          type="file"
          accept=".yaml,.yml,.txt,.conf"
          onChange={handleFileChange}
          className="hidden"
        />

        {addMode === 'menu' && (
          <div className="absolute right-2 top-8 w-28 py-1 rounded-md bg-app-panel border border-app-borderStrong shadow-lg z-40">
            <button
              type="button"
              onClick={() => {
                setBlankName('');
                setAddMode('blank');
              }}
              className="w-full px-2.5 py-1.5 text-left text-[12px] flex items-center gap-2 text-app-text hover:bg-app-hover"
            >
              <FilePlus2 className="w-3.5 h-3.5 text-app-muted" />
              <span>空白</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setAddMode(null);
                fileInputRef.current?.click();
              }}
              className="w-full px-2.5 py-1.5 text-left text-[12px] flex items-center gap-2 text-app-text hover:bg-app-hover"
            >
              <FileUp className="w-3.5 h-3.5 text-app-muted" />
              <span>文件</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setUrlInput('');
                setUrlName('');
                setAddMode('url');
              }}
              className="w-full px-2.5 py-1.5 text-left text-[12px] flex items-center gap-2 text-app-text hover:bg-app-hover"
            >
              <Link2 className="w-3.5 h-3.5 text-app-muted" />
              <span>链接</span>
            </button>
          </div>
        )}
      </div>

      {/* Inline Blank or URL Input */}
      {addMode === 'blank' && (
        <form onSubmit={handleCreateBlank} className="px-2 pb-1.5 flex items-center gap-1">
          <input
            type="text"
            value={blankName}
            autoFocus
            onChange={(e) => setBlankName(e.target.value)}
            placeholder="配置名称"
            className="flex-1 min-w-0 h-7 px-2 text-[12px] rounded bg-app-elevated border border-blue-500 text-app-text outline-none"
          />
          <button
            type="submit"
            className="h-7 px-2 rounded text-[12px] bg-blue-600 text-white shrink-0"
          >
            新建
          </button>
        </form>
      )}

      {addMode === 'url' && (
        <form onSubmit={handleImportUrlSubmit} className="px-2 pb-1.5 space-y-1">
          <input
            type="text"
            value={urlInput}
            autoFocus
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="https://..."
            className="w-full h-7 px-2 text-[12px] rounded bg-app-elevated border border-blue-500 text-app-text outline-none"
          />
          <div className="flex items-center gap-1">
            <input
              type="text"
              value={urlName}
              onChange={(e) => setUrlName(e.target.value)}
              placeholder="名称 (可选)"
              className="flex-1 min-w-0 h-7 px-2 text-[12px] rounded bg-app-elevated border border-app-border text-app-text outline-none"
            />
            <button
              type="submit"
              className="h-7 px-2 rounded text-[12px] bg-blue-600 text-white shrink-0"
            >
              拉取
            </button>
          </div>
        </form>
      )}

      {/* Profile List */}
      <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-0.5">
        {snapshot.profiles.map((p) => {
          const isSelected = section === 'profile' && p.id === activeId;
          const isActiveSub = p.id === activeId;
          const isDragTarget = dragOverProfileId === p.id;
          const fullProfile = isDragTarget
            ? snapshot.allProfiles.find((sp) => sp.meta.id === p.id)
            : undefined;

          return (
            <div
              key={p.id}
              onDragOver={(e) => {
                if (!hasNodePayload(e)) return;
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = e.altKey || e.shiftKey ? 'move' : 'copy';
                if (dragOverProfileId !== p.id) {
                  setDragOverProfileId(p.id);
                }
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                  setDragOverProfileId((prev) => (prev === p.id ? null : prev));
                  setDragOverGroup(null);
                }
              }}
              onDrop={async (e) => {
                if (!hasNodePayload(e)) return;
                e.preventDefault();
                e.stopPropagation();
                const ids = parseDraggedNodeIds(e);
                const moveNodes = e.altKey || e.shiftKey;
                setDragOverProfileId(null);
                setDragOverGroup(null);
                if (ids && ids.length > 0 && p.id !== activeId) {
                  await onDropNodesToProfile(ids, p.id, moveNodes, []);
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setCtxMenu({
                  x: Math.min(e.clientX, window.innerWidth - 156),
                  y: Math.min(e.clientY, window.innerHeight - 240),
                  profile: p,
                });
              }}
              className={`group rounded transition-colors ${
                isDragTarget
                  ? 'ring-1 ring-blue-500 bg-app-active'
                  : isSelected
                    ? 'bg-app-active'
                    : 'hover:bg-app-hover'
              }`}
            >
              <div
                onClick={async () => {
                  if (p.id !== activeId) {
                    await onSelectProfile(p.id);
                  }
                  onChangeSection('profile');
                }}
                onDoubleClick={() => {
                  setRenamingId(p.id);
                  setRenameDraft(p.name);
                }}
                className="h-8 px-2 flex items-center justify-between gap-1.5 cursor-pointer"
              >
                <div className="flex items-center gap-1.5 min-w-0 flex-1">
                  <span
                    className={`w-1 h-4 rounded-full shrink-0 ${
                      isActiveSub ? 'bg-blue-600 dark:bg-blue-400' : 'bg-transparent'
                    }`}
                  />
                  {renamingId === p.id ? (
                    <input
                      type="text"
                      value={renameDraft}
                      autoFocus
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onBlur={() => commitRename(p.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitRename(p.id);
                        if (e.key === 'Escape') setRenamingId(null);
                      }}
                      className="h-6 w-full px-1 text-[12px] rounded bg-app-panel border border-blue-500 text-app-text outline-none"
                    />
                  ) : (
                    <span
                      className={`text-[13px] truncate ${
                        isSelected
                          ? 'text-blue-600 dark:text-blue-400 font-medium'
                          : 'text-app-text'
                      }`}
                    >
                      {p.name}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {p.subscriptionUrl && (
                    <button
                      type="button"
                      onClick={async (e) => {
                        e.stopPropagation();
                        setBusyId(p.id);
                        try {
                          await onRefreshSubscription(p.id);
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      title="更新订阅"
                      className="opacity-0 group-hover:opacity-100 h-5 w-5 inline-flex items-center justify-center rounded text-app-muted hover:text-app-text"
                    >
                      <RefreshCw
                        className={`w-3 h-3 ${busyId === p.id ? 'animate-spin text-blue-500' : ''}`}
                      />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      const rect = e.currentTarget.getBoundingClientRect();
                      setCtxMenu({
                        x: Math.min(rect.left, window.innerWidth - 156),
                        y: Math.min(rect.bottom + 2, window.innerHeight - 240),
                        profile: p,
                      });
                    }}
                    className="opacity-0 group-hover:opacity-100 h-5 w-5 inline-flex items-center justify-center rounded text-app-muted hover:text-app-text"
                  >
                    <MoreHorizontal className="w-3.5 h-3.5" />
                  </button>

                  <span className="text-[11px] tabular-nums text-app-muted min-w-[18px] text-right">
                    {p.nodeCount}
                  </span>
                </div>
              </div>

              {/* Hover-expanded target groups during HTML5 drag */}
              {isDragTarget && fullProfile && fullProfile.proxyGroups.length > 0 && (
                <div className="px-2 pb-1.5 pt-0.5 flex flex-wrap gap-1 border-t border-app-border/60">
                  {fullProfile.proxyGroups
                    .filter((g) => g.enabled)
                    .slice(0, 8)
                    .map((g) => (
                      <span
                        key={g.id}
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setDragOverGroup(g.name);
                        }}
                        onDrop={async (e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          const ids = parseDraggedNodeIds(e);
                          const moveNodes = e.altKey || e.shiftKey;
                          setDragOverProfileId(null);
                          setDragOverGroup(null);
                          if (ids && ids.length > 0) {
                            await onDropNodesToProfile(ids, p.id, moveNodes, [g.name]);
                          }
                        }}
                        className={`px-1.5 py-0.5 rounded text-[11px] truncate max-w-[90px] ${
                          dragOverGroup === g.name
                            ? 'bg-blue-600 text-white'
                            : 'bg-app-panel text-app-muted border border-app-border'
                        }`}
                      >
                        {g.name}
                      </span>
                    ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Profile Right-Click Context Menu */}
      {ctxMenu && (
        <div
          ref={ctxRef}
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          className="fixed w-36 py-1 rounded-md bg-app-panel border border-app-borderStrong shadow-xl z-50 text-[12px]"
        >
          <button
            type="button"
            onClick={() => {
              const target = ctxMenu.profile;
              setCtxMenu(null);
              setRenamingId(target.id);
              setRenameDraft(target.name);
            }}
            className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 text-app-text hover:bg-app-hover"
          >
            <Edit3 className="w-3.5 h-3.5 text-app-muted" />
            <span>重命名</span>
          </button>

          <button
            type="button"
            onClick={async () => {
              const id = ctxMenu.profile.id;
              setCtxMenu(null);
              await onDuplicateProfile(id);
            }}
            className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 text-app-text hover:bg-app-hover"
          >
            <Copy className="w-3.5 h-3.5 text-app-muted" />
            <span>复制副本</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const id = ctxMenu.profile.id;
              setCtxMenu(null);
              onComposeWithBase(id);
            }}
            className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 text-app-text hover:bg-app-hover"
          >
            <GitMerge className="w-3.5 h-3.5 text-app-muted" />
            <span>以此撮合</span>
          </button>

          <button
            type="button"
            onClick={async () => {
              const id = ctxMenu.profile.id;
              setCtxMenu(null);
              await onSyncFromPool(id);
            }}
            className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 text-app-text hover:bg-app-hover"
          >
            <RefreshCw className="w-3.5 h-3.5 text-app-muted" />
            <span>同步节点池</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const target = ctxMenu.profile;
              setCtxMenu(null);
              onCopyProfileLink(target);
            }}
            className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 text-app-text hover:bg-app-hover"
          >
            <Link2 className="w-3.5 h-3.5 text-app-muted" />
            <span>复制链接</span>
          </button>

          <div className="my-1 border-t border-app-border" />

          <button
            type="button"
            onClick={async () => {
              const id = ctxMenu.profile.id;
              setCtxMenu(null);
              await onDeleteProfile(id);
            }}
            className="w-full px-2.5 py-1.5 text-left flex items-center gap-2 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>删除</span>
          </button>
        </div>
      )}
    </aside>
  );
};
