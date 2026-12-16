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
  Trash2,
} from 'lucide-react';
import type {
  LatencyState,
  OutputSubscription,
  WorkspaceSnapshot,
} from '../../types';
import { IS_TAURI, getSubscriptionOrigin } from '../../platform';
import { copyToClipboard } from '../../utils/clipboard';
import { ConfigWorkbenchModal } from './ConfigWorkbenchModal';
import {
  ImportClashModal,
  OutputQrModal,
  OutputYamlModal,
} from './OutputModals';

export interface OutputsViewProps {
  snapshot: WorkspaceSnapshot;
  latencies: Record<string, LatencyState>;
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
  latencies,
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

  const [importOpen, setImportOpen] = useState(false);
  const [workbenchState, setWorkbenchState] = useState<{
    output: OutputSubscription | null;
    step: 0 | 1 | 2 | 3;
  } | null>(null);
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

  const subOrigin = getSubscriptionOrigin(effectivePort);
  const activeUrl = `${subOrigin}/sub/active.yaml`;

  const buildOutputUrl = (out: OutputSubscription): string => {
    const key = (out.alias || out.id).trim();
    return `${subOrigin}/sub/${encodeURIComponent(key)}.yaml`;
  };

  const handleCopyUrl = async (url: string, key: string) => {
    try {
      await copyToClipboard(url);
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

  const getEffectiveGroupNames = (out: OutputSubscription): string[] => {
    if (out.groupMode === 'board' && out.customGroups.length > 0) {
      return out.customGroups.filter((g) => g.enabled).map((g) => g.name);
    }
    const tpl = templateById.get(out.templateId);
    return tpl
      ? tpl.proxyGroups.filter((g) => g.enabled).map((g) => g.name)
      : [];
  };

  const describeNodeScope = (out: OutputSubscription): string => {
    const count = snapshot.compiledNodeCounts[out.id] ?? 0;
    if (out.nodeSelectionMode === 'tags') {
      const label =
        out.selectedTags.length > 0 ? out.selectedTags.join(', ') : '未选标签';
      return `${count} 个 (${label})`;
    }
    if (out.nodeSelectionMode === 'manual') {
      return `${count} 个`;
    }
    return `全部 (${count})`;
  };

  return (
    <div className="space-y-4">
      {/* Top Local Subscription Service Bar */}
      <div className="cb-card px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          {IS_TAURI ? (
            <>
              <button
                type="button"
                onClick={() => void onToggleSubServer(!snapshot.subServerRunning)}
                className={`h-8 px-3 rounded-lg border text-[12.5px] font-medium inline-flex items-center gap-1.5 transition-colors ${
                  snapshot.subServerRunning
                    ? 'cb-badge-emerald'
                    : 'bg-[#E8EEED] border-[#C4D2D0] text-[#4C6366] hover:text-[#1B2C2E]'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    snapshot.subServerRunning ? 'bg-[#136643]' : 'bg-[#6F8588]'
                  }`}
                />
                <span>{snapshot.subServerRunning ? '运行中' : '已停止'}</span>
              </button>

              <div className="flex items-center gap-1">
                <span className="text-[12px] text-[#6F8588]">端口</span>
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
            </>
          ) : (
            <span className="h-8 px-3 rounded-lg border cb-badge-emerald text-[12.5px] font-medium inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[#136643]" />
              <span>运行中</span>
            </span>
          )}

          <div className="cb-panel h-8 px-2.5 inline-flex items-center gap-2 max-w-[340px]">
            <span className="font-mono text-[12px] text-[#4C6366] truncate select-all">
              {activeUrl}
            </span>
            <button
              type="button"
              onClick={() => void handleCopyUrl(activeUrl, 'active')}
              title="复制当前激活订阅链接"
              className="text-[#4C6366] hover:text-[#0F766E] shrink-0"
            >
              {copiedKey === 'active' ? (
                <Check className="w-3.5 h-3.5 text-[#136643]" />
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
            <span>导入配置</span>
          </button>
          <button
            type="button"
            onClick={() => setWorkbenchState({ output: null, step: 0 })}
            className="h-8 px-3.5 cb-btn-primary text-[12.5px] font-medium inline-flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新建配置</span>
          </button>
        </div>
      </div>

      {/* Config List Table */}
      <div className="cb-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#C4D2D0] bg-[#E8EEED] text-[12px] font-semibold text-[#4C6366]">
                <th className="py-2.5 px-4">配置</th>
                <th className="py-2.5 px-3">已选策略组</th>
                <th className="py-2.5 px-3 w-[160px]">已选节点</th>
                <th className="py-2.5 px-4 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#C4D2D0]/80">
              {snapshot.outputs.map((out) => {
                const isActive = out.id === snapshot.activeOutputId;
                const subUrl = buildOutputUrl(out);
                const groupNames = getEffectiveGroupNames(out);
                const isConfirmDelete = confirmDeleteId === out.id;

                return (
                  <tr
                    key={out.id}
                    className={`transition-colors ${
                      isActive
                        ? 'border-l-2 border-l-[#0F766E] bg-[#E8EEED]/75'
                        : 'hover:bg-[#E8EEED]/60'
                    }`}
                  >
                    {/* Name + URL path */}
                    <td className="py-2.5 px-4">
                      <button
                        type="button"
                        onClick={() => {
                          if (!isActive) void onSelectOutput(out.id);
                        }}
                        className="flex items-center gap-2.5 text-left group min-w-0"
                        title={isActive ? '当前激活配置' : '设为当前配置'}
                      >
                        <span
                          className={`w-2.5 h-2.5 rounded-full shrink-0 transition-colors ${
                            isActive
                              ? 'bg-[#0F766E] ring-4 ring-[#D4E8E5]'
                              : 'bg-[#C4D2D0] group-hover:bg-[#0F766E]/60'
                          }`}
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[13.5px] font-semibold text-[#1B2C2E] truncate">
                              {out.name}
                            </span>
                            {isActive && (
                              <span className="px-1.5 py-[1px] rounded cb-badge-jade text-[10.5px] font-medium">
                                当前
                              </span>
                            )}
                          </div>
                          <div className="text-[11.5px] font-mono text-[#6F8588] truncate">
                            /sub/{out.alias || out.id}.yaml
                          </div>
                        </div>
                      </button>
                    </td>

                    {/* Selected Strategy Groups */}
                    <td className="py-2.5 px-3">
                      <button
                        type="button"
                        onClick={() =>
                          setWorkbenchState({ output: out, step: 0 })
                        }
                        className="inline-flex items-center gap-1.5 flex-wrap text-left hover:opacity-85"
                      >
                        <span className="px-2 py-0.5 rounded-md cb-badge-jade text-[11.5px] font-semibold tabular-nums">
                          {groupNames.length} 组
                        </span>
                        {groupNames.slice(0, 3).map((gn) => (
                          <span
                            key={gn}
                            className="px-2 py-0.5 rounded-md bg-[#E8EEED] border border-[#C4D2D0] text-[11.5px] text-[#4C6366] truncate max-w-[120px]"
                          >
                            {gn}
                          </span>
                        ))}
                        {groupNames.length > 3 && (
                          <span className="text-[11px] font-mono text-[#6F8588]">
                            +{groupNames.length - 3}
                          </span>
                        )}
                      </button>
                    </td>

                    {/* Selected Nodes */}
                    <td className="py-2.5 px-3">
                      <button
                        type="button"
                        onClick={() =>
                          setWorkbenchState({ output: out, step: 1 })
                        }
                        className="h-7 px-2.5 rounded-lg bg-[#E8EEED] border border-[#C4D2D0] hover:border-[#0F766E] text-[12px] font-medium text-[#1B2C2E] inline-flex items-center max-w-[160px] transition-colors"
                      >
                        <span className="truncate">{describeNodeScope(out)}</span>
                      </button>
                    </td>

                    {/* Actions */}
                    <td className="py-2.5 px-4">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            setWorkbenchState({
                              output: out,
                              step: groupNames.length > 0 ? 2 : 0,
                            })
                          }
                          className="h-7 px-2.5 rounded-lg cb-badge-jade text-[12px] font-semibold inline-flex items-center gap-1 mr-1 hover:brightness-95 transition-all"
                        >
                          <Layers className="w-3.5 h-3.5" />
                          <span>编排配置</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleCopyUrl(subUrl, out.id)}
                          title="复制链接"
                          className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-[#4C6366] hover:text-[#0F766E] hover:bg-[#D4E8E5] transition-colors"
                        >
                          {copiedKey === out.id ? (
                            <Check className="w-3.5 h-3.5 text-[#136643]" />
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
                          className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-[#4C6366] hover:text-[#0F766E] hover:bg-[#D4E8E5] transition-colors"
                        >
                          <QrCode className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleClashImportForUrl(subUrl)}
                          title="导入 Clash"
                          className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-[#4C6366] hover:text-[#0F766E] hover:bg-[#D4E8E5] transition-colors"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setYamlOutput(out)}
                          title="预览 YAML"
                          className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-[#4C6366] hover:text-[#0F766E] hover:bg-[#D4E8E5] transition-colors"
                        >
                          <FileCode2 className="w-3.5 h-3.5" />
                        </button>

                        {isConfirmDelete ? (
                          <div className="inline-flex items-center gap-1 ml-1">
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmDeleteId(null);
                                void onDeleteOutput(out.id);
                              }}
                              className="h-7 px-2 rounded-lg bg-[#AA303B] text-white text-[11.5px] font-medium"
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
                                ? '至少保留一个配置'
                                : '删除配置'
                            }
                            className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-[#6F8588] hover:text-[#AA303B] hover:bg-[#F4DFE0] disabled:opacity-35 disabled:pointer-events-none transition-colors"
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

      {/* 4-Step Guided Workbench */}
      {workbenchState && (
        <ConfigWorkbenchModal
          initial={workbenchState.output}
          initialStep={workbenchState.step}
          snapshot={snapshot}
          latencies={latencies}
          onSave={(out, isCreate) =>
            isCreate ? onCreateOutput(out) : onUpdateOutput(out)
          }
          onToggleSubServer={onToggleSubServer}
          onOpenClashImport={onOpenClashImport}
          onClose={() => setWorkbenchState(null)}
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
