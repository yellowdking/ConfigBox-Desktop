import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  Layers,
  Plus,
  QrCode,
  Search,
  Settings2,
  Trash2,
} from 'lucide-react';
import type {
  NodeSelectionMode,
  OutputSubscription,
  WorkspaceSnapshot,
} from '../../types';
import { ModalShell } from '../common/ModalShell';
import { GroupBoardModal } from './GroupBoardModal';
import {
  ImportClashModal,
  OutputEditModal,
  OutputQrModal,
  OutputYamlModal,
} from './OutputModals';

interface NodeScopeModalProps {
  output: OutputSubscription;
  snapshot: WorkspaceSnapshot;
  onSave: (next: OutputSubscription) => Promise<boolean>;
  onClose: () => void;
}

const NodeScopeModal: React.FC<NodeScopeModalProps> = ({
  output,
  snapshot,
  onSave,
  onClose,
}) => {
  const [mode, setMode] = useState<NodeSelectionMode>(output.nodeSelectionMode);
  const [selectedTags, setSelectedTags] = useState<string[]>(output.selectedTags);
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>(
    output.selectedNodeIds,
  );
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);

  const tagCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const n of snapshot.nodes) {
      for (const t of n.tags) {
        const clean = t.trim();
        if (clean) map.set(clean, (map.get(clean) ?? 0) + 1);
      }
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [snapshot.nodes]);

  const filteredNodes = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return snapshot.nodes;
    return snapshot.nodes.filter((n) =>
      `${n.name} ${n.server} ${n.type} ${n.tags.join(' ')}`
        .toLowerCase()
        .includes(q),
    );
  }, [snapshot.nodes, search]);

  const toggleTag = (tag: string) => {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((x) => x !== tag) : [...prev, tag],
    );
  };

  const toggleNode = (id: string) => {
    setSelectedNodeIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const ok = await onSave({
        ...output,
        nodeSelectionMode: mode,
        selectedTags,
        selectedNodeIds,
      });
      if (ok) onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell
      title={`${output.name} · 节点范围`}
      onClose={onClose}
      disabled={saving}
      maxWidthClass="max-w-md"
      footer={
        <>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="h-8 px-3.5 cb-btn-secondary text-[13px] font-medium"
          >
            取消
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="h-8 px-4 cb-btn-primary text-[13px] font-medium"
          >
            {saving ? '保存中...' : '确定'}
          </button>
        </>
      }
    >
      <div className="space-y-3.5">
        <div className="inline-flex p-1 rounded-lg bg-[#EDF4F3] border border-[#DCE7E5] w-full">
          {(
            [
              { key: 'all', label: `全部 (${snapshot.nodes.length})` },
              { key: 'tags', label: '按标签' },
              { key: 'manual', label: '手动勾选' },
            ] as const
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setMode(item.key)}
              className={`flex-1 py-1.5 rounded-md text-[12.5px] font-medium transition-colors ${
                mode === item.key
                  ? 'bg-white text-[#0D615A] shadow-sm'
                  : 'text-[#4C6467] hover:text-[#132628]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {mode === 'all' && (
          <div className="cb-panel p-4 text-center text-[13px] text-[#4C6467]">
            使用节点库全部 {snapshot.nodes.length} 个节点
          </div>
        )}

        {mode === 'tags' && (
          <div className="space-y-2 max-h-[300px] overflow-y-auto">
            {tagCounts.length === 0 ? (
              <div className="cb-panel p-6 text-center text-[12.5px] text-[#7F979A]">
                暂无节点标签
              </div>
            ) : (
              tagCounts.map(([tag, count]) => {
                const checked = selectedTags.includes(tag);
                return (
                  <label
                    key={tag}
                    className={`flex items-center justify-between px-3 py-2 rounded-lg border cursor-pointer transition-colors ${
                      checked
                        ? 'bg-[#E4F3F0]/65 border-[#B2DCD5] text-[#0D615A]'
                        : 'bg-[#F7FAFA] border-[#DCE7E5] text-[#132628] hover:border-[#BCD1CE]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 text-[13px] font-medium">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleTag(tag)}
                        className="w-4 h-4 accent-[#0F766E]"
                      />
                      <span>{tag}</span>
                    </span>
                    <span className="font-mono text-[12px] text-[#7F979A]">
                      {count}
                    </span>
                  </label>
                );
              })
            )}
          </div>
        )}

        {mode === 'manual' && (
          <div className="space-y-2.5">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-[#7F979A] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索节点"
                  className="cb-input w-full h-8 pl-8 pr-2.5 text-[12.5px]"
                />
              </div>
              <button
                type="button"
                onClick={() =>
                  setSelectedNodeIds(filteredNodes.map((n) => n.id))
                }
                className="h-8 px-2.5 cb-btn-secondary text-[12px]"
              >
                全选
              </button>
              <button
                type="button"
                onClick={() => setSelectedNodeIds([])}
                className="h-8 px-2.5 cb-btn-secondary text-[12px]"
              >
                清空
              </button>
            </div>

            <div className="max-h-[260px] overflow-y-auto space-y-1">
              {filteredNodes.map((n) => {
                const checked = selectedNodeIds.includes(n.id);
                return (
                  <label
                    key={n.id}
                    className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border cursor-pointer text-[12.5px] ${
                      checked
                        ? 'bg-[#E4F3F0]/60 border-[#B2DCD5] text-[#0D615A]'
                        : 'bg-[#F7FAFA] border-[#DCE7E5] text-[#132628]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleNode(n.id)}
                        className="w-3.5 h-3.5 accent-[#0F766E] shrink-0"
                      />
                      <span className="truncate font-medium">{n.name}</span>
                    </span>
                    <span className="font-mono text-[10.5px] text-[#7F979A] uppercase shrink-0">
                      {n.type}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </ModalShell>
  );
};

export interface OutputsViewProps {
  snapshot: WorkspaceSnapshot;
  onSelectOutput: (outputId: string) => Promise<boolean>;
  onCreateOutput: (output: OutputSubscription) => Promise<boolean>;
  onUpdateOutput: (output: OutputSubscription) => Promise<boolean>;
  onDeleteOutput: (outputId: string) => Promise<boolean>;
  onImportFullClashUrl: (
    url: string,
    name: string | undefined,
    alsoCreateTemplate: boolean,
    alsoCreateOutput: boolean,
  ) => Promise<boolean>;
  onImportTemplateYaml: (
    name: string,
    rawYaml: string,
    alsoImportNodes: boolean,
    nodeTag?: string,
  ) => Promise<boolean>;
  onToggleSubServer: (running: boolean, port?: number) => Promise<number | null>;
  onOpenClashImport: (subUrl: string) => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export const OutputsView: React.FC<OutputsViewProps> = ({
  snapshot,
  onSelectOutput,
  onCreateOutput,
  onUpdateOutput,
  onDeleteOutput,
  onImportFullClashUrl,
  onImportTemplateYaml,
  onToggleSubServer,
  onOpenClashImport,
  onNotify,
}) => {
  const effectivePort = snapshot.subPort || snapshot.settings.subPort || 17890;
  const [portDraft, setPortDraft] = useState(String(effectivePort));
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [editingOutput, setEditingOutput] = useState<OutputSubscription | null>(
    null,
  );
  const [scopeOutput, setScopeOutput] = useState<OutputSubscription | null>(null);
  const [boardOutput, setBoardOutput] = useState<OutputSubscription | null>(null);
  const [yamlOutput, setYamlOutput] = useState<OutputSubscription | null>(null);
  const [qrTarget, setQrTarget] = useState<{
    name: string;
    url: string;
  } | null>(null);

  useEffect(() => {
    setPortDraft(String(effectivePort));
  }, [effectivePort]);

  const templateById = useMemo(
    () => new Map(snapshot.templates.map((t) => [t.id, t] as const)),
    [snapshot.templates],
  );

  const activeUrl = `http://127.0.0.1:${effectivePort}/sub/active.yaml`;

  const buildOutputUrl = (out: OutputSubscription): string => {
    const key = (out.alias || out.id).trim();
    return `http://127.0.0.1:${effectivePort}/sub/${encodeURIComponent(key)}.yaml`;
  };

  const handleCopyUrl = async (url: string, key: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedKey(key);
      onNotify('订阅链接已复制');
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1500);
    } catch {
      onNotify('复制失败', true);
    }
  };

  const handlePortCommit = async () => {
    const parsed = Number(portDraft.trim());
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      onNotify('端口需在 1-65535 之间', true);
      setPortDraft(String(effectivePort));
      return;
    }
    if (parsed !== effectivePort || !snapshot.subServerRunning) {
      await onToggleSubServer(true, parsed);
    }
  };

  const handleClashImportForUrl = async (url: string) => {
    if (!snapshot.subServerRunning) {
      const bound = await onToggleSubServer(true);
      if (!bound) return;
    }
    await onOpenClashImport(url);
  };

  const describeScope = (out: OutputSubscription): string => {
    const count = snapshot.compiledNodeCounts[out.id] ?? 0;
    if (out.nodeSelectionMode === 'tags') {
      const label =
        out.selectedTags.length > 0 ? out.selectedTags.join(', ') : '未选标签';
      return `标签 · ${label} (${count})`;
    }
    if (out.nodeSelectionMode === 'manual') {
      return `手动 (${count})`;
    }
    return `全部 (${count})`;
  };

  return (
    <div className="space-y-4">
      {/* Top Local Subscription Service Bar */}
      <div className="cb-card px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => void onToggleSubServer(!snapshot.subServerRunning)}
            className={`h-8 px-3 rounded-lg border text-[12.5px] font-medium inline-flex items-center gap-1.5 transition-colors ${
              snapshot.subServerRunning
                ? 'cb-badge-emerald'
                : 'bg-[#F7FAFA] border-[#DCE7E5] text-[#4C6467] hover:text-[#132628]'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                snapshot.subServerRunning ? 'bg-[#14724B]' : 'bg-[#7F979A]'
              }`}
            />
            <span>{snapshot.subServerRunning ? '运行中' : '已停止'}</span>
          </button>

          <div className="flex items-center gap-1">
            <span className="text-[12px] text-[#7F979A]">端口</span>
            <input
              type="text"
              inputMode="numeric"
              value={portDraft}
              onChange={(e) => setPortDraft(e.target.value.replace(/\D/g, ''))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handlePortCommit();
              }}
              onBlur={() => {
                if (Number(portDraft) !== effectivePort) {
                  void handlePortCommit();
                }
              }}
              className="cb-input w-20 h-8 px-2 font-mono text-[12.5px] text-center"
            />
          </div>

          <div className="cb-panel h-8 px-2.5 inline-flex items-center gap-2 max-w-[340px]">
            <span className="font-mono text-[12px] text-[#4C6467] truncate select-all">
              {activeUrl}
            </span>
            <button
              type="button"
              onClick={() => void handleCopyUrl(activeUrl, 'active')}
              title="复制当前激活订阅链接"
              className="text-[#4C6467] hover:text-[#0F766E] shrink-0"
            >
              {copiedKey === 'active' ? (
                <Check className="w-3.5 h-3.5 text-[#14724B]" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          <button
            type="button"
            onClick={() => void handleClashImportForUrl(activeUrl)}
            className="h-8 px-3 cb-btn-secondary text-[12.5px] font-medium inline-flex items-center gap-1"
          >
            <ExternalLink className="w-3.5 h-3.5 text-[#0F766E]" />
            <span>导入 Clash</span>
          </button>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="h-8 px-3 cb-btn-secondary text-[12.5px] font-medium inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5 text-[#0F766E]" />
            <span>导入订阅</span>
          </button>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="h-8 px-3.5 cb-btn-primary text-[12.5px] font-medium inline-flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新建订阅</span>
          </button>
        </div>
      </div>

      {/* Output Subscription Matrix */}
      <div className="cb-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#DCE7E5] bg-[#F7FAFA] text-[12px] font-semibold text-[#4C6467]">
                <th className="py-2.5 px-4">订阅</th>
                <th className="py-2.5 px-3 w-[180px]">模板</th>
                <th className="py-2.5 px-3">节点范围</th>
                <th className="py-2.5 px-3">策略组</th>
                <th className="py-2.5 px-4 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#DCE7E5]/80">
              {snapshot.outputs.map((out) => {
                const isActive = out.id === snapshot.activeOutputId;
                const subUrl = buildOutputUrl(out);
                const tpl = templateById.get(out.templateId);
                const isConfirmDelete = confirmDeleteId === out.id;

                return (
                  <tr
                    key={out.id}
                    className={`transition-colors ${
                      isActive
                        ? 'border-l-2 border-l-[#0F766E] bg-[#F7FAFA]/75'
                        : 'hover:bg-[#F7FAFA]/60'
                    }`}
                  >
                    {/* Output Name + Path */}
                    <td className="py-2.5 px-4">
                      <button
                        type="button"
                        onClick={() => {
                          if (!isActive) void onSelectOutput(out.id);
                        }}
                        className="flex items-center gap-2.5 text-left group min-w-0"
                        title={isActive ? '当前激活订阅' : '设为激活订阅'}
                      >
                        <span
                          className={`w-2.5 h-2.5 rounded-full shrink-0 transition-colors ${
                            isActive
                              ? 'bg-[#0F766E] ring-4 ring-[#E4F3F0]'
                              : 'bg-[#DCE7E5] group-hover:bg-[#0F766E]/60'
                          }`}
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[13.5px] font-semibold text-[#132628] truncate">
                              {out.name}
                            </span>
                            {isActive && (
                              <span className="px-1.5 py-[1px] rounded cb-badge-jade text-[10.5px] font-medium">
                                当前
                              </span>
                            )}
                          </div>
                          <div className="text-[11.5px] font-mono text-[#7F979A] truncate">
                            /sub/{out.alias || out.id}.yaml
                          </div>
                        </div>
                      </button>
                    </td>

                    {/* Inline Template Picker */}
                    <td className="py-2.5 px-3">
                      <select
                        value={out.templateId}
                        onChange={(e) =>
                          void onUpdateOutput({
                            ...out,
                            templateId: e.target.value,
                          })
                        }
                        className="cb-input h-8 px-2 text-[12.5px] w-full max-w-[175px]"
                      >
                        {snapshot.templates.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                        {!tpl && out.templateId && (
                          <option value={out.templateId}>未知模板</option>
                        )}
                      </select>
                    </td>

                    {/* Node Scope Chip */}
                    <td className="py-2.5 px-3">
                      <button
                        type="button"
                        onClick={() => setScopeOutput(out)}
                        className="h-7 px-2.5 rounded-lg bg-[#F7FAFA] border border-[#DCE7E5] hover:border-[#0F766E] text-[12px] font-medium text-[#132628] inline-flex items-center gap-1.5 max-w-[230px] transition-colors"
                      >
                        <span className="truncate">{describeScope(out)}</span>
                      </button>
                    </td>

                    {/* Strategy Group Mode & Board Button */}
                    <td className="py-2.5 px-3">
                      <div className="inline-flex items-center gap-1.5">
                        <span
                          className={`px-2 py-0.5 rounded-md text-[11px] font-medium ${
                            out.groupMode === 'board'
                              ? 'cb-badge-jade'
                              : 'cb-badge-ice'
                          }`}
                        >
                          {out.groupMode === 'board'
                            ? `手动 · ${out.customGroups.length}组`
                            : '跟随模板'}
                        </span>
                        <button
                          type="button"
                          onClick={() => setBoardOutput(out)}
                          className="h-7 px-2.5 cb-btn-secondary text-[12px] font-medium text-[#0D615A] inline-flex items-center gap-1"
                        >
                          <Layers className="w-3.5 h-3.5 text-[#0F766E]" />
                          <span>编排节点</span>
                        </button>
                      </div>
                    </td>

                    {/* Inline Actions */}
                    <td className="py-2.5 px-4">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => void handleCopyUrl(subUrl, out.id)}
                          title="复制链接"
                          className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-[#4C6467] hover:text-[#0F766E] hover:bg-[#E4F3F0] transition-colors"
                        >
                          {copiedKey === out.id ? (
                            <Check className="w-3.5 h-3.5 text-[#14724B]" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setQrTarget({ name: out.name, url: subUrl })
                          }
                          title="二维码"
                          className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-[#4C6467] hover:text-[#0F766E] hover:bg-[#E4F3F0] transition-colors"
                        >
                          <QrCode className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleClashImportForUrl(subUrl)}
                          title="导入 Clash"
                          className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-[#4C6467] hover:text-[#0F766E] hover:bg-[#E4F3F0] transition-colors"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setYamlOutput(out)}
                          title="预览 YAML"
                          className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-[#4C6467] hover:text-[#0F766E] hover:bg-[#E4F3F0] transition-colors"
                        >
                          <FileCode2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingOutput(out)}
                          title="设置"
                          className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-[#4C6467] hover:text-[#132628] hover:bg-[#EDF4F3] transition-colors"
                        >
                          <Settings2 className="w-3.5 h-3.5" />
                        </button>

                        {isConfirmDelete ? (
                          <div className="inline-flex items-center gap-1 ml-1">
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmDeleteId(null);
                                void onDeleteOutput(out.id);
                              }}
                              className="h-7 px-2 rounded-lg bg-[#B83742] text-white text-[11.5px] font-medium"
                            >
                              确认
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="h-7 px-2 cb-btn-secondary text-[11.5px]"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={snapshot.outputs.length <= 1}
                            onClick={() => setConfirmDeleteId(out.id)}
                            title={
                              snapshot.outputs.length <= 1
                                ? '至少保留一个订阅'
                                : '删除订阅'
                            }
                            className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-[#7F979A] hover:text-[#B83742] hover:bg-[#FDEFEF] disabled:opacity-35 disabled:pointer-events-none transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modals */}
      {createOpen && (
        <OutputEditModal
          templates={snapshot.templates}
          onSave={(out) => onCreateOutput(out)}
          onClose={() => setCreateOpen(false)}
        />
      )}

      {editingOutput && (
        <OutputEditModal
          initial={editingOutput}
          templates={snapshot.templates}
          onSave={(out) => onUpdateOutput(out)}
          onClose={() => setEditingOutput(null)}
        />
      )}

      {scopeOutput && (
        <NodeScopeModal
          output={scopeOutput}
          snapshot={snapshot}
          onSave={onUpdateOutput}
          onClose={() => setScopeOutput(null)}
        />
      )}

      {boardOutput && (
        <GroupBoardModal
          output={boardOutput}
          template={templateById.get(boardOutput.templateId)}
          allNodes={snapshot.nodes}
          onSave={onUpdateOutput}
          onClose={() => setBoardOutput(null)}
          onNotify={onNotify}
        />
      )}

      {yamlOutput && (
        <OutputYamlModal
          output={yamlOutput}
          onClose={() => setYamlOutput(null)}
          onNotify={onNotify}
        />
      )}

      {qrTarget && (
        <OutputQrModal
          outputName={qrTarget.name}
          subUrl={qrTarget.url}
          subServerRunning={snapshot.subServerRunning}
          onStartServer={async () => {
            await onToggleSubServer(true);
          }}
          onOpenClash={() => handleClashImportForUrl(qrTarget.url)}
          onClose={() => setQrTarget(null)}
          onNotify={onNotify}
        />
      )}

      {importOpen && (
        <ImportClashModal
          onImportUrl={onImportFullClashUrl}
          onImportYaml={onImportTemplateYaml}
          onClose={() => setImportOpen(false)}
        />
      )}
    </div>
  );
};
