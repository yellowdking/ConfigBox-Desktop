import React, { useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Play,
} from 'lucide-react';
import { api, formatError } from '../../api';
import {
  shortId,
  type ConfigTemplate,
  type NodeSelectionMode,
  type OutputSubscription,
} from '../../types';
import { ModalShell } from '../common/ModalShell';
import { QrCodeSvg } from '../common/QrCodeSvg';

export interface OutputEditModalProps {
  initial?: OutputSubscription | null;
  templates: ConfigTemplate[];
  onSave: (output: OutputSubscription, isCreate: boolean) => Promise<boolean>;
  onClose: () => void;
}

export const OutputEditModal: React.FC<OutputEditModalProps> = ({
  initial,
  templates,
  onSave,
  onClose,
}) => {
  const isCreate = !initial;
  const [name, setName] = useState(initial?.name ?? '');
  const [alias, setAlias] = useState(initial?.alias ?? '');
  const [templateId, setTemplateId] = useState(
    initial?.templateId || templates[0]?.id || '',
  );
  const [nodeSelectionMode, setNodeSelectionMode] = useState<NodeSelectionMode>(
    initial?.nodeSelectionMode ?? 'all',
  );
  const [overrideOpen, setOverrideOpen] = useState(
    Boolean(initial?.overrideBaseYaml?.trim()),
  );
  const [overrideBaseYaml, setOverrideBaseYaml] = useState(
    initial?.overrideBaseYaml ?? '',
  );
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || saving) return;
    setSaving(true);
    try {
      const now = Date.now();
      const next: OutputSubscription = initial
        ? {
            ...initial,
            name: name.trim(),
            alias: alias.trim().replace(/\.(ya?ml)$/i, ''),
            templateId,
            nodeSelectionMode,
            overrideBaseYaml,
            updatedAt: now,
          }
        : {
            id: shortId(),
            name: name.trim(),
            alias: alias.trim().replace(/\.(ya?ml)$/i, ''),
            templateId,
            nodeSelectionMode,
            selectedTags: [],
            selectedNodeIds: [],
            groupMode: 'auto',
            customGroups: [],
            overrideBaseYaml,
            extraRules: [],
            createdAt: now,
            updatedAt: now,
          };
      const ok = await onSave(next, isCreate);
      if (ok) onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell
      title={isCreate ? '新建订阅' : '订阅设置'}
      onClose={onClose}
      disabled={saving}
      maxWidthClass="max-w-lg"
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
            type="submit"
            form="output-edit-form"
            disabled={saving || !name.trim()}
            className="h-8 px-4 cb-btn-primary text-[13px] font-medium"
          >
            {saving ? '保存中...' : '保存'}
          </button>
        </>
      }
    >
      <form id="output-edit-form" onSubmit={handleSubmit} className="space-y-3.5">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[12px] font-medium text-[#4C6467] mb-1">
              订阅名称
            </label>
            <input
              type="text"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：主力订阅"
              className="cb-input w-full h-9 px-3 text-[13px]"
            />
          </div>

          <div>
            <label className="block text-[12px] font-medium text-[#4C6467] mb-1">
              路径别名
            </label>
            <input
              type="text"
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
              placeholder="可选，如 main"
              className="cb-input w-full h-9 px-3 font-mono text-[12.5px]"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[12px] font-medium text-[#4C6467] mb-1">
              绑定模板
            </label>
            <select
              value={templateId}
              onChange={(e) => setTemplateId(e.target.value)}
              className="cb-input w-full h-9 px-2.5 text-[13px]"
            >
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[12px] font-medium text-[#4C6467] mb-1">
              节点来源
            </label>
            <select
              value={nodeSelectionMode}
              onChange={(e) =>
                setNodeSelectionMode(e.target.value as NodeSelectionMode)
              }
              className="cb-input w-full h-9 px-2.5 text-[13px]"
            >
              <option value="all">全部节点</option>
              <option value="tags">按标签筛选</option>
              <option value="manual">手动勾选</option>
            </select>
          </div>
        </div>

        <div className="cb-panel p-3 space-y-2">
          <button
            type="button"
            onClick={() => setOverrideOpen((v) => !v)}
            className="w-full flex items-center justify-between text-[12.5px] font-medium text-[#4C6467] hover:text-[#132628]"
          >
            <span>覆盖基础 YAML</span>
            {overrideOpen ? (
              <ChevronUp className="w-4 h-4" />
            ) : (
              <ChevronDown className="w-4 h-4" />
            )}
          </button>
          {overrideOpen && (
            <textarea
              rows={6}
              value={overrideBaseYaml}
              onChange={(e) => setOverrideBaseYaml(e.target.value)}
              placeholder={'mixed-port: 7890\nallow-lan: true'}
              className="cb-input w-full p-2.5 font-mono text-[12px] leading-relaxed"
            />
          )}
        </div>
      </form>
    </ModalShell>
  );
};

export interface OutputQrModalProps {
  outputName: string;
  subUrl: string;
  subServerRunning: boolean;
  onStartServer: () => Promise<void>;
  onOpenClash: () => Promise<void>;
  onClose: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

export const OutputQrModal: React.FC<OutputQrModalProps> = ({
  outputName,
  subUrl,
  subServerRunning,
  onStartServer,
  onOpenClash,
  onClose,
  onNotify,
}) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(subUrl);
      setCopied(true);
      onNotify('订阅链接已复制');
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      onNotify('复制失败', true);
    }
  };

  return (
    <ModalShell
      title={outputName}
      onClose={onClose}
      maxWidthClass="max-w-sm"
      footer={
        <button
          type="button"
          onClick={onClose}
          className="h-8 px-4 cb-btn-secondary text-[13px] font-medium"
        >
          关闭
        </button>
      }
    >
      <div className="flex flex-col items-center gap-4">
        <QrCodeSvg value={subUrl} size={196} />

        <div className="w-full cb-panel px-3 py-2 flex items-center gap-2">
          <span className="font-mono text-[12px] text-[#132628] truncate flex-1 select-all">
            {subUrl}
          </span>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="h-7 px-2.5 cb-btn-secondary text-[12px] font-medium inline-flex items-center gap-1 shrink-0"
          >
            {copied ? (
              <Check className="w-3.5 h-3.5 text-[#14724B]" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            <span>复制</span>
          </button>
        </div>

        <div className="w-full flex items-center gap-2">
          {!subServerRunning && (
            <button
              type="button"
              onClick={() => void onStartServer()}
              className="flex-1 h-9 cb-btn-secondary text-[13px] font-medium inline-flex items-center justify-center gap-1.5"
            >
              <Play className="w-3.5 h-3.5 text-[#0F766E]" />
              <span>启动服务</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void onOpenClash()}
            className="flex-1 h-9 cb-btn-primary text-[13px] font-medium inline-flex items-center justify-center gap-1.5"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>导入 Clash</span>
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

export interface OutputYamlModalProps {
  output: OutputSubscription;
  onClose: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

export const OutputYamlModal: React.FC<OutputYamlModalProps> = ({
  output,
  onClose,
  onNotify,
}) => {
  const [yamlText, setYamlText] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    api
      .compileOutputPreview(output.id)
      .then((res) => {
        if (!cancelled) setYamlText(res);
      })
      .catch((err) => {
        if (!cancelled) setError(formatError(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [output.id]);

  const lineCount = yamlText ? yamlText.split('\n').length : 0;
  const byteSize = new Blob([yamlText]).size;
  const sizeLabel =
    byteSize >= 1024 ? `${(byteSize / 1024).toFixed(1)} KB` : `${byteSize} B`;

  const handleCopy = async () => {
    if (!yamlText) return;
    try {
      await navigator.clipboard.writeText(yamlText);
      setCopied(true);
      onNotify('YAML 已复制');
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      onNotify('复制失败', true);
    }
  };

  const handleDownload = () => {
    if (!yamlText) return;
    const fileStem = (output.alias || output.name || 'configbox').trim();
    const blob = new Blob([yamlText], { type: 'text/yaml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${fileStem}.yaml`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    onNotify(`已下载 ${fileStem}.yaml`);
  };

  return (
    <ModalShell
      title={`${output.name} · YAML`}
      subtitle={loading ? undefined : `${lineCount} 行 · ${sizeLabel}`}
      onClose={onClose}
      maxWidthClass="max-w-3xl"
      footer={
        <>
          <button
            type="button"
            disabled={!yamlText}
            onClick={handleDownload}
            className="h-8 px-3.5 cb-btn-secondary text-[13px] font-medium inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>下载 .yaml</span>
          </button>
          <button
            type="button"
            disabled={!yamlText}
            onClick={() => void handleCopy()}
            className="h-8 px-4 cb-btn-primary text-[13px] font-medium inline-flex items-center gap-1.5"
          >
            {copied ? (
              <Check className="w-3.5 h-3.5" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            <span>{copied ? '已复制' : '复制 YAML'}</span>
          </button>
        </>
      }
    >
      {loading ? (
        <div className="py-12 flex items-center justify-center gap-2 text-[13px] text-[#4C6467]">
          <Loader2 className="w-4 h-4 animate-spin text-[#0F766E]" />
          <span>编译中...</span>
        </div>
      ) : error ? (
        <div className="cb-panel p-4 text-[13px] text-[#B83742]">{error}</div>
      ) : (
        <pre className="cb-panel p-3.5 font-mono text-[12px] text-[#132628] leading-relaxed overflow-auto max-h-[60vh] select-all whitespace-pre">
          {yamlText}
        </pre>
      )}
    </ModalShell>
  );
};

export interface ImportClashModalProps {
  onImportUrl: (
    url: string,
    name: string | undefined,
    alsoCreateTemplate: boolean,
    alsoCreateOutput: boolean,
  ) => Promise<boolean>;
  onImportYaml: (
    name: string,
    rawYaml: string,
    alsoImportNodes: boolean,
    nodeTag?: string,
  ) => Promise<boolean>;
  onClose: () => void;
}

export const ImportClashModal: React.FC<ImportClashModalProps> = ({
  onImportUrl,
  onImportYaml,
  onClose,
}) => {
  const [tab, setTab] = useState<'url' | 'yaml'>('url');
  const [url, setUrl] = useState('');
  const [urlName, setUrlName] = useState('');
  const [alsoTpl, setAlsoTpl] = useState(true);
  const [alsoOutput, setAlsoOutput] = useState(true);

  const [yamlName, setYamlName] = useState('');
  const [rawYaml, setRawYaml] = useState('');
  const [alsoNodes, setAlsoNodes] = useState(true);
  const [nodeTag, setNodeTag] = useState('');

  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    try {
      if (tab === 'url') {
        if (!url.trim()) return;
        const ok = await onImportUrl(
          url.trim(),
          urlName.trim() || undefined,
          alsoTpl,
          alsoOutput,
        );
        if (ok) onClose();
      } else {
        if (!rawYaml.trim()) return;
        const ok = await onImportYaml(
          yamlName.trim() || '导入模板',
          rawYaml,
          alsoNodes,
          nodeTag.trim() || undefined,
        );
        if (ok) onClose();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const canSubmit =
    tab === 'url' ? url.trim().length > 0 : rawYaml.trim().length > 0;

  return (
    <ModalShell
      title="导入订阅"
      onClose={onClose}
      disabled={submitting}
      maxWidthClass="max-w-lg"
      footer={
        <>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="h-8 px-3.5 cb-btn-secondary text-[13px] font-medium"
          >
            取消
          </button>
          <button
            type="submit"
            form="import-clash-form"
            disabled={submitting || !canSubmit}
            className="h-8 px-4 cb-btn-primary text-[13px] font-medium inline-flex items-center gap-1.5"
          >
            {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>{submitting ? '导入中...' : '导入'}</span>
          </button>
        </>
      }
    >
      <form id="import-clash-form" onSubmit={handleSubmit} className="space-y-3.5">
        <div className="inline-flex p-1 rounded-lg bg-[#EDF4F3] border border-[#DCE7E5]">
          <button
            type="button"
            onClick={() => setTab('url')}
            className={`px-3 py-1 rounded-md text-[12.5px] font-medium transition-colors ${
              tab === 'url'
                ? 'bg-white text-[#0D615A] shadow-sm'
                : 'text-[#4C6467] hover:text-[#132628]'
            }`}
          >
            订阅链接
          </button>
          <button
            type="button"
            onClick={() => setTab('yaml')}
            className={`px-3 py-1 rounded-md text-[12.5px] font-medium transition-colors ${
              tab === 'yaml'
                ? 'bg-white text-[#0D615A] shadow-sm'
                : 'text-[#4C6467] hover:text-[#132628]'
            }`}
          >
            粘贴 YAML
          </button>
        </div>

        {tab === 'url' ? (
          <div className="space-y-3">
            <div>
              <label className="block text-[12px] font-medium text-[#4C6467] mb-1">
                Clash 订阅链接
              </label>
              <input
                type="url"
                autoFocus
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://..."
                className="cb-input w-full h-9 px-3 font-mono text-[12.5px]"
              />
            </div>

            <div>
              <label className="block text-[12px] font-medium text-[#4C6467] mb-1">
                名称
              </label>
              <input
                type="text"
                value={urlName}
                onChange={(e) => setUrlName(e.target.value)}
                placeholder="可选"
                className="cb-input w-full h-9 px-3 text-[13px]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-1">
              <label className="inline-flex items-center gap-2 text-[12.5px] text-[#132628] cursor-pointer">
                <input
                  type="checkbox"
                  checked={alsoTpl}
                  onChange={(e) => setAlsoTpl(e.target.checked)}
                  className="w-4 h-4 accent-[#0F766E]"
                />
                <span>提取为模板</span>
              </label>
              <label className="inline-flex items-center gap-2 text-[12.5px] text-[#132628] cursor-pointer">
                <input
                  type="checkbox"
                  checked={alsoOutput}
                  onChange={(e) => setAlsoOutput(e.target.checked)}
                  className="w-4 h-4 accent-[#0F766E]"
                />
                <span>创建输出订阅</span>
              </label>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[12px] font-medium text-[#4C6467] mb-1">
                  名称
                </label>
                <input
                  type="text"
                  autoFocus
                  value={yamlName}
                  onChange={(e) => setYamlName(e.target.value)}
                  placeholder="导入模板"
                  className="cb-input w-full h-9 px-3 text-[13px]"
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-[#4C6467] mb-1">
                  节点标签
                </label>
                <input
                  type="text"
                  value={nodeTag}
                  disabled={!alsoNodes}
                  onChange={(e) => setNodeTag(e.target.value)}
                  placeholder="可选，默认随名称"
                  className="cb-input w-full h-9 px-3 text-[13px] disabled:opacity-50"
                />
              </div>
            </div>

            <div>
              <label className="block text-[12px] font-medium text-[#4C6467] mb-1">
                YAML 内容
              </label>
              <textarea
                rows={8}
                value={rawYaml}
                onChange={(e) => setRawYaml(e.target.value)}
                placeholder="proxies: ..."
                className="cb-input w-full p-2.5 font-mono text-[12px] leading-relaxed"
              />
            </div>

            <label className="inline-flex items-center gap-2 text-[12.5px] text-[#132628] cursor-pointer">
              <input
                type="checkbox"
                checked={alsoNodes}
                onChange={(e) => setAlsoNodes(e.target.checked)}
                className="w-4 h-4 accent-[#0F766E]"
              />
              <span>提取节点到节点库</span>
            </label>
          </div>
        )}
      </form>
    </ModalShell>
  );
};
