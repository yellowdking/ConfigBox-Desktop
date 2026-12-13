import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Download,
  Edit3,
  ListFilter,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  ConfigTemplate,
  ProxyGroupEntry,
  WorkspaceSnapshot,
} from '../../types';
import { ModalShell } from '../common/ModalShell';
import { ImportClashModal } from '../outputs/OutputModals';
import { GROUP_TYPES, GroupItemModal } from './GroupItemModal';

function groupTypeLabel(key: string): string {
  return GROUP_TYPES.find((t) => t.key === key)?.label ?? key;
}

export interface GroupPoolViewProps {
  snapshot: WorkspaceSnapshot;
  onSaveTemplate: (template: ConfigTemplate) => Promise<boolean>;
  onDeleteTemplate: (templateId: string) => Promise<boolean>;
  onCreateFromPreset: (presetId: string, name?: string) => Promise<boolean>;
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
  onOpenRulesForTemplate: (templateId: string) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

export const GroupPoolView: React.FC<GroupPoolViewProps> = ({
  snapshot,
  onSaveTemplate,
  onDeleteTemplate,
  onCreateFromPreset,
  onImportFullClashUrl,
  onImportTemplateYaml,
  onOpenRulesForTemplate,
  onNotify,
}) => {
  const templates = snapshot.templates;
  const [sourceFilter, setSourceFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [presetMenuOpen, setPresetMenuOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const [editingEntry, setEditingEntry] = useState<{
    template: ConfigTemplate;
    group: ProxyGroupEntry | null;
  } | null>(null);

  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [sourceSettingsOpen, setSourceSettingsOpen] = useState(false);
  const [sourceNameDraft, setSourceNameDraft] = useState('');
  const [sourceBaseDraft, setSourceBaseDraft] = useState('');
  const [savingSource, setSavingSource] = useState(false);

  const activeSourceTemplate = useMemo(
    () =>
      sourceFilter === 'ALL'
        ? templates[0] ?? null
        : templates.find((t) => t.id === sourceFilter) ?? templates[0] ?? null,
    [sourceFilter, templates],
  );

  const totalGroups = useMemo(
    () => templates.reduce((acc, t) => acc + t.proxyGroups.length, 0),
    [templates],
  );

  const poolItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list: Array<{
      key: string;
      template: ConfigTemplate;
      group: ProxyGroupEntry;
      indexInTemplate: number;
      ruleCount: number;
    }> = [];

    for (const tpl of templates) {
      if (sourceFilter !== 'ALL' && tpl.id !== sourceFilter) continue;
      tpl.proxyGroups.forEach((group, idx) => {
        if (q) {
          const hay = `${group.name} ${group.type} ${tpl.name}`.toLowerCase();
          if (!hay.includes(q)) return;
        }
        const ruleCount = tpl.rules.filter(
          (r) => r.enabled && r.target === group.name,
        ).length;
        list.push({
          key: `${tpl.id}::${group.id}`,
          template: tpl,
          group,
          indexInTemplate: idx,
          ruleCount,
        });
      });
    }
    return list;
  }, [templates, sourceFilter, searchQuery]);

  const isSingleSource = sourceFilter !== 'ALL' && Boolean(activeSourceTemplate);
  const canReorder = isSingleSource && !searchQuery.trim();

  const handleToggleEnabled = async (
    tpl: ConfigTemplate,
    groupId: string,
  ) => {
    const nextGroups = tpl.proxyGroups.map((g) =>
      g.id === groupId ? { ...g, enabled: !g.enabled } : g,
    );
    await onSaveTemplate({ ...tpl, proxyGroups: nextGroups });
  };

  const handleMoveGroup = async (
    tpl: ConfigTemplate,
    index: number,
    delta: -1 | 1,
  ) => {
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= tpl.proxyGroups.length) return;
    const next = [...tpl.proxyGroups];
    const [moved] = next.splice(index, 1);
    next.splice(targetIdx, 0, moved);
    await onSaveTemplate({ ...tpl, proxyGroups: next });
  };

  const handleDeleteGroup = async (
    tpl: ConfigTemplate,
    group: ProxyGroupEntry,
  ) => {
    const nextGroups = tpl.proxyGroups
      .filter((g) => g.id !== group.id)
      .map((g) => ({
        ...g,
        proxies: g.proxies.filter((p) => p !== group.name),
        dialerProxyGroup:
          g.dialerProxyGroup === group.name ? null : g.dialerProxyGroup,
      }));
    const ok = await onSaveTemplate({ ...tpl, proxyGroups: nextGroups });
    if (ok) onNotify('已删除策略组');
  };

  const handleSaveGroupEntry = async (
    tpl: ConfigTemplate,
    original: ProxyGroupEntry | null,
    saved: ProxyGroupEntry,
  ): Promise<boolean> => {
    const otherNames = new Set(
      tpl.proxyGroups
        .filter((g) => !original || g.id !== original.id)
        .map((g) => g.name),
    );
    let finalName = saved.name;
    if (otherNames.has(finalName)) {
      let n = 2;
      while (otherNames.has(`${finalName} (${n})`)) n += 1;
      finalName = `${finalName} (${n})`;
    }
    const finalGroup: ProxyGroupEntry = { ...saved, name: finalName };

    if (!original) {
      const ok = await onSaveTemplate({
        ...tpl,
        proxyGroups: [...tpl.proxyGroups, finalGroup],
      });
      if (ok) onNotify(`已新增 ${finalName}`);
      return ok;
    }

    const renamed = original.name !== finalName;
    const nextGroups = tpl.proxyGroups.map((g) => {
      if (g.id === original.id) return finalGroup;
      if (!renamed) return g;
      return {
        ...g,
        proxies: g.proxies.map((p) => (p === original.name ? finalName : p)),
        dialerProxyGroup:
          g.dialerProxyGroup === original.name ? finalName : g.dialerProxyGroup,
      };
    });
    const nextRules = renamed
      ? tpl.rules.map((r) =>
          r.target === original.name ? { ...r, target: finalName } : r,
        )
      : tpl.rules;

    const ok = await onSaveTemplate({
      ...tpl,
      proxyGroups: nextGroups,
      rules: nextRules,
    });
    if (ok) onNotify('已保存策略组');
    return ok;
  };

  const openSourceSettings = () => {
    if (!activeSourceTemplate) return;
    setSourceNameDraft(activeSourceTemplate.name);
    setSourceBaseDraft(activeSourceTemplate.baseConfigYaml);
    setSourceSettingsOpen(true);
  };

  const handleSaveSourceSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSourceTemplate || !sourceNameDraft.trim() || savingSource) return;
    setSavingSource(true);
    try {
      const ok = await onSaveTemplate({
        ...activeSourceTemplate,
        name: sourceNameDraft.trim(),
        baseConfigYaml: sourceBaseDraft,
      });
      if (ok) {
        setSourceSettingsOpen(false);
        onNotify('来源设置已保存');
      }
    } finally {
      setSavingSource(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Top Toolbar */}
      <div className="cb-card px-4 py-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
            <div className="relative flex-1 min-w-[180px] max-w-[280px]">
              <Search className="w-3.5 h-3.5 text-[#6F8588] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索策略组"
                className="cb-input w-full h-8 pl-8 pr-2.5 text-[12.5px]"
              />
            </div>

            {isSingleSource && activeSourceTemplate && (
              <button
                type="button"
                onClick={openSourceSettings}
                className="h-8 px-2.5 cb-btn-secondary text-[12px] font-medium inline-flex items-center gap-1"
              >
                <Settings2 className="w-3.5 h-3.5 text-[#4C6366]" />
                <span>来源设置</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="relative">
              <button
                type="button"
                onClick={() => setPresetMenuOpen((v) => !v)}
                className="h-8 px-3 cb-btn-secondary text-[12.5px] font-medium inline-flex items-center gap-1.5"
              >
                <Sparkles className="w-3.5 h-3.5 text-[#0F766E]" />
                <span>预设</span>
              </button>
              {presetMenuOpen && (
                <div
                  onMouseLeave={() => setPresetMenuOpen(false)}
                  className="absolute right-0 mt-1.5 w-36 cb-card p-1.5 z-30 shadow-lg space-y-1"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setPresetMenuOpen(false);
                      void onCreateFromPreset('tpl_balanced', '均衡分流');
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg text-left text-[12.5px] text-[#1B2C2E] hover:bg-[#DCE5E4]"
                  >
                    均衡分流
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPresetMenuOpen(false);
                      void onCreateFromPreset('tpl_minimal', '极简分流');
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg text-left text-[12.5px] text-[#1B2C2E] hover:bg-[#DCE5E4]"
                  >
                    极简分流
                  </button>
                </div>
              )}
            </div>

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
              disabled={!activeSourceTemplate}
              onClick={() => {
                if (activeSourceTemplate) {
                  setEditingEntry({
                    template: activeSourceTemplate,
                    group: null,
                  });
                }
              }}
              className="h-8 px-3.5 cb-btn-primary text-[12.5px] font-medium inline-flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>新建策略组</span>
            </button>
          </div>
        </div>

        {/* Source Filter Pills */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSourceFilter('ALL')}
            className={`h-7 px-3 rounded-lg border text-[12px] font-medium transition-colors ${
              sourceFilter === 'ALL'
                ? 'cb-badge-jade font-semibold'
                : 'bg-[#E8EEED] border-[#C4D2D0] text-[#4C6366] hover:text-[#1B2C2E]'
            }`}
          >
            全部 ({totalGroups})
          </button>
          {templates.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              onClick={() => setSourceFilter(tpl.id)}
              className={`h-7 px-3 rounded-lg border text-[12px] font-medium transition-colors ${
                sourceFilter === tpl.id
                  ? 'cb-badge-jade font-semibold'
                  : 'bg-[#E8EEED] border-[#C4D2D0] text-[#4C6366] hover:text-[#1B2C2E]'
              }`}
            >
              {tpl.name} ({tpl.proxyGroups.length})
            </button>
          ))}
        </div>
      </div>

      {/* Strategy Group Pool List */}
      {poolItems.length === 0 ? (
        <div className="cb-card p-10 text-center space-y-3">
          <div className="text-[13px] text-[#4C6366]">暂无策略组</div>
          {activeSourceTemplate && (
            <button
              type="button"
              onClick={() =>
                setEditingEntry({ template: activeSourceTemplate, group: null })
              }
              className="h-8 px-4 cb-btn-primary text-[12.5px] font-medium inline-flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>新建策略组</span>
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          {poolItems.map(({ key, template, group, indexInTemplate, ruleCount }) => {
            const isConfirmDelete = confirmDeleteKey === key;
            return (
              <div
                key={key}
                onClick={() => setEditingEntry({ template, group })}
                className={`cb-card px-4 py-2.5 flex items-center justify-between gap-3 cursor-pointer hover:border-[#A6B9B6] transition-colors ${
                  group.enabled ? '' : 'opacity-60'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
                  <span className="text-[14px] font-semibold text-[#1B2C2E] truncate max-w-[260px]">
                    {group.name}
                  </span>
                  <span className="px-2 py-0.5 rounded-md bg-[#DCE5E4] text-[#4C6366] text-[11.5px] font-mono">
                    {groupTypeLabel(group.type)}
                  </span>
                  {sourceFilter === 'ALL' && (
                    <span className="px-2 py-0.5 rounded-md cb-badge-ice text-[11px] font-medium">
                      {template.name}
                    </span>
                  )}
                  {ruleCount > 0 && (
                    <span className="px-2 py-0.5 rounded-md cb-badge-jade text-[11px] font-medium tabular-nums">
                      {ruleCount} 条规则
                    </span>
                  )}
                  {group.dialerProxyGroup && (
                    <span className="px-2 py-0.5 rounded-md cb-badge-amber text-[11px] font-medium">
                      前置: {group.dialerProxyGroup}
                    </span>
                  )}
                </div>

                <div
                  className="flex items-center gap-1.5 shrink-0"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    role="switch"
                    aria-checked={group.enabled}
                    onClick={() => void handleToggleEnabled(template, group.id)}
                    title={group.enabled ? '已启用' : '已停用'}
                    className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors mr-1 ${
                      group.enabled ? 'bg-[#0F766E]' : 'bg-[#A6B9B6]'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-[#F3F6F6] shadow transition-transform mt-0.5 ${
                        group.enabled ? 'translate-x-4' : 'translate-x-0.5'
                      }`}
                    />
                  </button>

                  {canReorder && (
                    <>
                      <button
                        type="button"
                        disabled={indexInTemplate === 0}
                        onClick={() =>
                          void handleMoveGroup(template, indexInTemplate, -1)
                        }
                        title="上移"
                        className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-[#4C6366] hover:text-[#1B2C2E] hover:bg-[#DCE5E4] disabled:opacity-30 disabled:pointer-events-none"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={
                          indexInTemplate === template.proxyGroups.length - 1
                        }
                        onClick={() =>
                          void handleMoveGroup(template, indexInTemplate, 1)
                        }
                        title="下移"
                        className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-[#4C6366] hover:text-[#1B2C2E] hover:bg-[#DCE5E4] disabled:opacity-30 disabled:pointer-events-none"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => setEditingEntry({ template, group })}
                    title="编辑"
                    className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-[#4C6366] hover:text-[#0F766E] hover:bg-[#D4E8E5]"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>

                  {isConfirmDelete ? (
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteKey(null);
                          void handleDeleteGroup(template, group);
                        }}
                        className="h-7 px-2 rounded-lg bg-[#AA303B] text-white text-[11.5px] font-medium"
                      >
                        确认
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteKey(null)}
                        className="h-7 px-2 cb-btn-secondary text-[11.5px]"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteKey(key)}
                      title="删除"
                      className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-[#6F8588] hover:text-[#AA303B] hover:bg-[#F4DFE0]"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Single Group Editor */}
      {editingEntry && (
        <GroupItemModal
          initial={editingEntry.group}
          otherGroupNames={editingEntry.template.proxyGroups
            .filter(
              (g) => !editingEntry.group || g.id !== editingEntry.group.id,
            )
            .map((g) => g.name)}
          nodeNames={snapshot.nodes.map((n) => n.name)}
          onSave={(saved) =>
            handleSaveGroupEntry(
              editingEntry.template,
              editingEntry.group,
              saved,
            )
          }
          onClose={() => setEditingEntry(null)}
        />
      )}

      {/* Source Settings Modal */}
      {sourceSettingsOpen && activeSourceTemplate && (
        <ModalShell
          title={activeSourceTemplate.name}
          onClose={() => setSourceSettingsOpen(false)}
          disabled={savingSource}
          maxWidthClass="max-w-lg"
          footer={
            <div className="w-full flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSourceSettingsOpen(false);
                    onOpenRulesForTemplate(activeSourceTemplate.id);
                  }}
                  className="h-8 px-3 cb-btn-secondary text-[12.5px] font-medium inline-flex items-center gap-1"
                >
                  <ListFilter className="w-3.5 h-3.5 text-[#0F766E]" />
                  <span>管理规则 ({activeSourceTemplate.rules.length})</span>
                </button>
                {templates.length > 1 && (
                  <button
                    type="button"
                    disabled={savingSource}
                    onClick={async () => {
                      const ok = await onDeleteTemplate(
                        activeSourceTemplate.id,
                      );
                      if (ok) {
                        setSourceSettingsOpen(false);
                        setSourceFilter('ALL');
                      }
                    }}
                    className="h-8 px-3 rounded-lg border border-[#E3B9BC] bg-[#F4DFE0] text-[#AA303B] text-[12.5px] font-medium"
                  >
                    删除来源
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={savingSource}
                  onClick={() => setSourceSettingsOpen(false)}
                  className="h-8 px-3.5 cb-btn-secondary text-[13px] font-medium"
                >
                  取消
                </button>
                <button
                  type="submit"
                  form="source-settings-form"
                  disabled={savingSource || !sourceNameDraft.trim()}
                  className="h-8 px-4 cb-btn-primary text-[13px] font-medium"
                >
                  保存
                </button>
              </div>
            </div>
          }
        >
          <form
            id="source-settings-form"
            onSubmit={handleSaveSourceSettings}
            className="space-y-3"
          >
            <div>
              <label className="block text-[12px] font-medium text-[#4C6366] mb-1">
                来源名称
              </label>
              <input
                type="text"
                value={sourceNameDraft}
                onChange={(e) => setSourceNameDraft(e.target.value)}
                className="cb-input w-full h-9 px-3 text-[13px]"
              />
            </div>
            <div>
              <label className="block text-[12px] font-medium text-[#4C6366] mb-1">
                基础 YAML
              </label>
              <textarea
                rows={7}
                value={sourceBaseDraft}
                onChange={(e) => setSourceBaseDraft(e.target.value)}
                className="cb-input w-full p-2.5 font-mono text-[12px] leading-relaxed"
              />
            </div>
          </form>
        </ModalShell>
      )}

      {/* Import Clash Config Into Pool */}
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
