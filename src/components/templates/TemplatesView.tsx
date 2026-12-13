import React, { useMemo, useState } from 'react';
import {
  Copy,
  Edit3,
  FileCode2,
  ListFilter,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { ConfigTemplate, WorkspaceSnapshot } from '../../types';
import { ModalShell } from '../common/ModalShell';
import { TemplateEditorModal } from './TemplateEditorModal';

export interface TemplatesViewProps {
  snapshot: WorkspaceSnapshot;
  onCreateFromPreset: (presetId: string, name?: string) => Promise<boolean>;
  onImportTemplateYaml: (
    name: string,
    rawYaml: string,
    alsoImportNodes: boolean,
    nodeTag?: string,
  ) => Promise<boolean>;
  onSaveTemplate: (template: ConfigTemplate) => Promise<boolean>;
  onDuplicateTemplate: (templateId: string, newName?: string) => Promise<boolean>;
  onDeleteTemplate: (templateId: string) => Promise<boolean>;
  onOpenRulesForTemplate: (templateId: string) => void;
}

export const TemplatesView: React.FC<TemplatesViewProps> = ({
  snapshot,
  onCreateFromPreset,
  onImportTemplateYaml,
  onSaveTemplate,
  onDuplicateTemplate,
  onDeleteTemplate,
  onOpenRulesForTemplate,
}) => {
  const templates = snapshot.templates;
  const [editingTpl, setEditingTpl] = useState<ConfigTemplate | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importName, setImportName] = useState('');
  const [importYaml, setImportYaml] = useState('');
  const [alsoNodes, setAlsoNodes] = useState(true);
  const [nodeTag, setNodeTag] = useState('');
  const [importing, setImporting] = useState(false);

  const outputCountByTpl = useMemo(() => {
    const map = new Map<string, number>();
    for (const out of snapshot.outputs) {
      map.set(out.templateId, (map.get(out.templateId) ?? 0) + 1);
    }
    return map;
  }, [snapshot.outputs]);

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importYaml.trim() || importing) return;
    setImporting(true);
    try {
      const ok = await onImportTemplateYaml(
        importName.trim() || '导入模板',
        importYaml,
        alsoNodes,
        nodeTag.trim() || undefined,
      );
      if (ok) {
        setImportOpen(false);
        setImportName('');
        setImportYaml('');
        setNodeTag('');
      }
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Top Toolbar */}
      <div className="cb-card px-4 py-3 flex flex-wrap items-center justify-between gap-2.5">
        <span className="text-[13px] font-medium text-[#4C6467]">
          共 {templates.length} 套模板
        </span>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void onCreateFromPreset('tpl_balanced', '均衡分流')}
            className="h-8 px-3 cb-btn-secondary text-[12.5px] font-medium inline-flex items-center gap-1.5"
          >
            <Sparkles className="w-3.5 h-3.5 text-[#0F766E]" />
            <span>均衡模板</span>
          </button>
          <button
            type="button"
            onClick={() => void onCreateFromPreset('tpl_minimal', '极简分流')}
            className="h-8 px-3 cb-btn-secondary text-[12.5px] font-medium inline-flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5 text-[#0F766E]" />
            <span>极简模板</span>
          </button>
          <button
            type="button"
            onClick={() => void onCreateFromPreset('blank', '空白模板')}
            className="h-8 px-3 cb-btn-secondary text-[12.5px] font-medium inline-flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>空白模板</span>
          </button>
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="h-8 px-3.5 cb-btn-primary text-[12.5px] font-medium inline-flex items-center gap-1.5"
          >
            <FileCode2 className="w-3.5 h-3.5" />
            <span>导入 YAML</span>
          </button>
        </div>
      </div>

      {/* Templates Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
        {templates.map((tpl) => {
          const boundCount = outputCountByTpl.get(tpl.id) ?? 0;
          return (
            <div
              key={tpl.id}
              className="cb-card p-4 flex flex-col justify-between gap-3 hover:border-[#BCD1CE] transition-colors"
            >
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <h4 className="text-[15px] font-semibold text-[#132628] truncate">
                    {tpl.name}
                  </h4>
                  {boundCount > 0 && (
                    <span className="px-2 py-0.5 rounded-md cb-badge-jade font-mono text-[11px] font-semibold shrink-0">
                      {boundCount} 订阅使用
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap gap-1.5">
                  <span className="px-2 py-0.5 rounded-md bg-[#EDF4F3] border border-[#DCE7E5] text-[#4C6467] font-mono text-[11.5px]">
                    {tpl.proxyGroups.length} 策略组
                  </span>
                  <span className="px-2 py-0.5 rounded-md bg-[#EDF4F3] border border-[#DCE7E5] text-[#4C6467] font-mono text-[11.5px]">
                    {tpl.rules.length} 规则
                  </span>
                </div>

                <div className="flex flex-wrap gap-1 pt-0.5">
                  {tpl.proxyGroups.slice(0, 5).map((g) => (
                    <span
                      key={g.id}
                      className="px-2 py-0.5 rounded bg-[#F7FAFA] border border-[#DCE7E5] text-[11.5px] text-[#132628] truncate max-w-[140px]"
                    >
                      {g.name}
                    </span>
                  ))}
                  {tpl.proxyGroups.length > 5 && (
                    <span className="text-[11.5px] text-[#7F979A] px-1">
                      +{tpl.proxyGroups.length - 5}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-1.5 pt-2 border-t border-[#DCE7E5]">
                <button
                  type="button"
                  onClick={() => setEditingTpl(tpl)}
                  className="h-8 flex-1 cb-btn-primary text-[12px] font-medium inline-flex items-center justify-center gap-1.5"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  <span>编辑</span>
                </button>
                <button
                  type="button"
                  onClick={() => onOpenRulesForTemplate(tpl.id)}
                  className="h-8 px-2.5 cb-btn-secondary text-[12px] font-medium inline-flex items-center gap-1"
                >
                  <ListFilter className="w-3.5 h-3.5 text-[#0F766E]" />
                  <span>规则</span>
                </button>
                <button
                  type="button"
                  onClick={() => void onDuplicateTemplate(tpl.id)}
                  title="复制模板"
                  className="h-8 w-8 cb-btn-secondary inline-flex items-center justify-center"
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={templates.length <= 1}
                  onClick={() => void onDeleteTemplate(tpl.id)}
                  title="删除模板"
                  className="h-8 w-8 rounded-lg border border-[#DCE7E5] bg-white hover:bg-[#FDEFEF] hover:text-[#B83742] text-[#7F979A] disabled:opacity-35 inline-flex items-center justify-center transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {editingTpl && (
        <TemplateEditorModal
          initial={editingTpl}
          onClose={() => setEditingTpl(null)}
          onSave={onSaveTemplate}
        />
      )}

      {importOpen && (
        <ModalShell
          title="导入 Clash YAML 为模板"
          onClose={() => setImportOpen(false)}
          disabled={importing}
          maxWidthClass="max-w-lg"
          footer={
            <>
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="h-9 px-4 cb-btn-ghost text-[13px] font-medium"
              >
                取消
              </button>
              <button
                type="submit"
                form="import-tpl-form"
                disabled={!importYaml.trim() || importing}
                className="h-9 px-4 cb-btn-primary text-[13px] font-medium"
              >
                {importing ? '导入中...' : '导入'}
              </button>
            </>
          }
        >
          <form id="import-tpl-form" onSubmit={handleImportSubmit} className="space-y-3">
            <div>
              <label className="block text-[12px] font-medium text-[#4C6467] mb-1">
                模板名称
              </label>
              <input
                type="text"
                value={importName}
                onChange={(e) => setImportName(e.target.value)}
                placeholder="例如：自用规则模板"
                className="w-full h-9 px-3 cb-input text-[13px]"
              />
            </div>
            <div>
              <label className="block text-[12px] font-medium text-[#4C6467] mb-1">
                Clash YAML 内容
              </label>
              <textarea
                rows={8}
                autoFocus
                value={importYaml}
                onChange={(e) => setImportYaml(e.target.value)}
                placeholder="粘贴完整 Clash YAML（自动分离策略组、规则与基础配置）..."
                className="w-full p-3 cb-input font-mono text-[12px] resize-y"
              />
            </div>
            <label className="flex items-center justify-between px-3 py-2 cb-panel cursor-pointer">
              <span className="text-[12.5px] text-[#132628]">
                同时提取其中的节点入库
              </span>
              <input
                type="checkbox"
                checked={alsoNodes}
                onChange={(e) => setAlsoNodes(e.target.checked)}
                className="accent-[#0F766E]"
              />
            </label>
            {alsoNodes && (
              <div>
                <label className="block text-[12px] font-medium text-[#4C6467] mb-1">
                  提取节点标签
                </label>
                <input
                  type="text"
                  value={nodeTag}
                  onChange={(e) => setNodeTag(e.target.value)}
                  placeholder="默认同模板名称"
                  className="w-full h-9 px-3 cb-input text-[13px]"
                />
              </div>
            )}
          </form>
        </ModalShell>
      )}
    </div>
  );
};
