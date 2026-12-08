import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Link2,
  Plus,
} from 'lucide-react';
import type { ExportTabProps } from '../types';
import { formatError } from '../api';

const MAX_PREVIEW_LINES = 450;

export const ExportTab: React.FC<ExportTabProps> = ({
  snapshot,
  onToggleSubServer,
  onOpenClashImport,
  onCreateBlankProfile,
  onNotify,
}) => {
  const active = snapshot.activeProfile;
  const subPort = snapshot.subPort || snapshot.settings.subPort || 17890;

  const [portDraft, setPortDraft] = useState(String(subPort));
  const [selectedMode, setSelectedMode] = useState<'profile' | 'active'>('profile');
  const [showFullYaml, setShowFullYaml] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [toggling, setToggling] = useState(false);
  const [importingClash, setImportingClash] = useState(false);

  useEffect(() => {
    setPortDraft(String(subPort));
  }, [subPort]);

  const profileUrl = active
    ? `http://127.0.0.1:${subPort}/sub/${encodeURIComponent(active.meta.id)}.yaml`
    : `http://127.0.0.1:${subPort}/sub/active.yaml`;
  const activePointerUrl = `http://127.0.0.1:${subPort}/sub/active.yaml`;
  const chosenUrl = selectedMode === 'profile' ? profileUrl : activePointerUrl;

  const { totalLines, previewText, isTruncated } = useMemo(() => {
    const raw = snapshot.compiledYaml || '';
    if (!raw) {
      return { totalLines: 0, previewText: '', isTruncated: false };
    }
    const lines = raw.split('\n');
    if (showFullYaml || lines.length <= MAX_PREVIEW_LINES) {
      return { totalLines: lines.length, previewText: raw, isTruncated: false };
    }
    return {
      totalLines: lines.length,
      previewText: lines.slice(0, MAX_PREVIEW_LINES).join('\n'),
      isTruncated: true,
    };
  }, [snapshot.compiledYaml, showFullYaml]);

  const markCopied = (key: string) => {
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((cur) => (cur === key ? null : cur));
    }, 1500);
  };

  const copyText = async (text: string, key: string, msg: string) => {
    try {
      await navigator.clipboard.writeText(text);
      markCopied(key);
      onNotify(msg);
    } catch {
      onNotify('复制失败', true);
    }
  };

  const handleCommitPort = async () => {
    const parsed = Number(portDraft.trim());
    if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
      setPortDraft(String(subPort));
      onNotify('端口范围 1024 - 65535', true);
      return;
    }
    if (parsed !== subPort) {
      setToggling(true);
      try {
        const bound = await onToggleSubServer(snapshot.subServerRunning, parsed);
        if (bound === null) {
          setPortDraft(String(subPort));
        } else {
          setPortDraft(String(bound));
        }
      } finally {
        setToggling(false);
      }
    }
  };

  const handleToggleServer = async () => {
    if (toggling) return;
    setToggling(true);
    try {
      await onToggleSubServer(!snapshot.subServerRunning, subPort);
    } finally {
      setToggling(false);
    }
  };

  const handleClashImport = async () => {
    if (importingClash) return;
    setImportingClash(true);
    try {
      let targetPort = subPort;
      if (!snapshot.subServerRunning) {
        const bound = await onToggleSubServer(true, subPort);
        if (bound === null) return;
        targetPort = bound;
      }
      const targetUrl =
        selectedMode === 'profile' && active
          ? `http://127.0.0.1:${targetPort}/sub/${encodeURIComponent(active.meta.id)}.yaml`
          : `http://127.0.0.1:${targetPort}/sub/active.yaml`;
      await onOpenClashImport(targetUrl);
      onNotify('已唤起 Clash 导入');
    } catch (err) {
      onNotify(formatError(err), true);
    } finally {
      setImportingClash(false);
    }
  };

  const handleDownloadYaml = () => {
    if (!active) return;
    const safeName =
      active.meta.name.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'config';
    const blob = new Blob([snapshot.compiledYaml], {
      type: 'text/yaml;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName}.yaml`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify('已导出 YAML 文件');
  };

  if (!active) {
    return (
      <div className="bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl p-10 text-center space-y-3">
        <div className="text-[15px] font-semibold text-[#0B192E]">
          暂无可导出的配置
        </div>
        <button
          type="button"
          onClick={() => void onCreateBlankProfile('自建配置', true)}
          className="h-9 px-4 rounded-xl bg-[#059669] hover:bg-[#047857] text-white text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors"
        >
          <Plus className="w-4 h-4" />
          <span>新建空白配置</span>
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Card 1: Local HTTP Subscription */}
      <div
        className={`bg-[#FFFFFF] rounded-2xl p-5 transition-colors ${
          snapshot.subServerRunning
            ? 'border-[1.5px] border-[#059669] shadow-[0_2px_8px_rgba(5,150,105,0.06)]'
            : 'border border-[#E2E8F0]'
        }`}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center flex-wrap gap-2">
            <h3 className="text-[15px] font-semibold text-[#0B192E]">
              本机 HTTP 订阅
            </h3>
            <span
              className={`px-2 py-0.5 rounded-md text-[12px] font-semibold ${
                snapshot.subServerRunning
                  ? 'bg-[#ECFDF5] text-[#059669]'
                  : 'bg-[#F8FAFC] text-[#334B68] border border-[#E2E8F0]'
              }`}
            >
              {snapshot.subServerRunning ? '已开启' : '已关闭'}
            </span>
            <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-[12px] text-[#334B68]">
              <span>端口</span>
              <input
                type="text"
                inputMode="numeric"
                value={portDraft}
                onChange={(e) => setPortDraft(e.target.value.replace(/\D/g, ''))}
                onBlur={() => void handleCommitPort()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur();
                  }
                }}
                className="w-14 bg-transparent font-mono text-[12px] text-[#0B192E] text-center focus:outline-none"
              />
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={snapshot.subServerRunning}
            disabled={toggling}
            onClick={() => void handleToggleServer()}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
              snapshot.subServerRunning ? 'bg-[#059669]' : 'bg-slate-300'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                snapshot.subServerRunning ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        {/* Subscription URL Rows */}
        <div className="mt-4 space-y-2">
          <div
            onClick={() => setSelectedMode('profile')}
            className={`px-3.5 py-2.5 rounded-xl border cursor-pointer transition-colors flex items-center justify-between gap-2.5 ${
              selectedMode === 'profile'
                ? 'bg-[#007AFF]/12/45 border-[#007AFF]'
                : 'bg-[#F8FAFC] border-[#E2E8F0] hover:border-slate-300'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <Link2 className="w-4 h-4 text-[#0062CC] shrink-0" />
              <span className="px-1.5 py-0.5 rounded bg-[#FFFFFF] border border-[#E2E8F0] text-[12px] font-medium text-[#334B68] shrink-0">
                当前配置
              </span>
              <span className="font-mono text-[13px] text-[#0B192E] truncate select-all">
                {profileUrl}
              </span>
            </div>
            <button
              type="button"
              title="复制"
              onClick={(e) => {
                e.stopPropagation();
                void copyText(profileUrl, 'profile', '已复制订阅链接');
              }}
              className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-[#334B68] hover:text-[#0B192E] hover:bg-[#FFFFFF] transition-colors shrink-0"
            >
              {copiedKey === 'profile' ? (
                <Check className="w-3.5 h-3.5 text-[#059669]" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          <div
            onClick={() => setSelectedMode('active')}
            className={`px-3.5 py-2.5 rounded-xl border cursor-pointer transition-colors flex items-center justify-between gap-2.5 ${
              selectedMode === 'active'
                ? 'bg-[#007AFF]/12/45 border-[#007AFF]'
                : 'bg-[#F8FAFC] border-[#E2E8F0] hover:border-slate-300'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <Link2 className="w-4 h-4 text-[#059669] shrink-0" />
              <span className="px-1.5 py-0.5 rounded bg-[#FFFFFF] border border-[#E2E8F0] text-[12px] font-medium text-[#334B68] shrink-0">
                固定入口
              </span>
              <span className="font-mono text-[13px] text-[#0B192E] truncate select-all">
                {activePointerUrl}
              </span>
            </div>
            <button
              type="button"
              title="复制"
              onClick={(e) => {
                e.stopPropagation();
                void copyText(activePointerUrl, 'active', '已复制订阅链接');
              }}
              className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-[#334B68] hover:text-[#0B192E] hover:bg-[#FFFFFF] transition-colors shrink-0"
            >
              {copiedKey === 'active' ? (
                <Check className="w-3.5 h-3.5 text-[#059669]" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>

        {/* Subscription Actions */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-4">
          <button
            type="button"
            onClick={() => void copyText(chosenUrl, 'main', '已复制订阅链接')}
            className="h-10 px-4 rounded-xl bg-[#FFFFFF] hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#0B192E] text-[13px] font-medium inline-flex items-center justify-center gap-2 transition-colors"
          >
            <Copy className="w-4 h-4 text-[#334B68]" />
            <span>复制订阅链接</span>
          </button>

          <button
            type="button"
            disabled={importingClash}
            onClick={() => void handleClashImport()}
            className="h-10 px-4 rounded-xl bg-[#007AFF] hover:bg-[#0062CC] disabled:opacity-50 text-white text-[13px] font-medium inline-flex items-center justify-center gap-2 transition-colors"
          >
            <ExternalLink className="w-4 h-4" />
            <span>一键导入 Clash</span>
          </button>
        </div>
      </div>

      {/* Card 2: File & Clipboard Export */}
      <div className="bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={handleDownloadYaml}
          className="h-10 px-4 rounded-xl bg-[#007AFF] hover:bg-[#0062CC] text-white text-[13px] font-medium inline-flex items-center justify-center gap-2 transition-colors"
        >
          <Download className="w-4 h-4" />
          <span>导出 .yaml 文件</span>
        </button>

        <button
          type="button"
          onClick={() =>
            void copyText(snapshot.compiledYaml, 'yaml', '已复制 YAML')
          }
          className="h-10 px-4 rounded-xl bg-[#FFFFFF] hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#0B192E] text-[13px] font-medium inline-flex items-center justify-center gap-2 transition-colors"
        >
          <Copy className="w-4 h-4 text-[#334B68]" />
          <span>复制 YAML</span>
        </button>
      </div>

      {/* Card 3: YAML Preview */}
      <div className="bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-[#E2E8F0] flex items-center justify-between">
          <span className="text-[14px] font-semibold text-[#0B192E] tabular-nums">
            YAML 预览 ({totalLines} 行)
          </span>
          {(isTruncated || showFullYaml) && totalLines > MAX_PREVIEW_LINES && (
            <button
              type="button"
              onClick={() => setShowFullYaml((v) => !v)}
              className="text-[12px] font-medium text-[#0062CC] hover:text-[#0369A1]"
            >
              {showFullYaml ? `仅显示前 ${MAX_PREVIEW_LINES} 行` : '展开全部'}
            </button>
          )}
        </div>
        <pre className="p-4 bg-[#F8FAFC] font-mono text-[12px] leading-[1.6] text-[#0B192E] overflow-x-auto max-h-[460px] overflow-y-auto whitespace-pre select-text m-0">
          {previewText}
          {isTruncated ? `\n\n# ... 共 ${totalLines} 行` : ''}
        </pre>
      </div>
    </div>
  );
};
