import React, { useState } from 'react';
import {
  shortId,
  type ProxyGroupEntry,
} from '../../types';
import { ModalShell } from '../common/ModalShell';

export const GROUP_TYPES: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'select', label: '手动选择' },
  { key: 'url-test', label: '自动测速' },
  { key: 'fallback', label: '故障转移' },
  { key: 'load-balance', label: '负载均衡' },
  { key: 'smart', label: '智能选择' },
];

export const PROBE_GROUP_TYPES = new Set([
  'url-test',
  'fallback',
  'load-balance',
  'smart',
]);

const EMOJI_CATEGORIES: ReadonlyArray<{
  name: string;
  emojis: ReadonlyArray<string>;
}> = [
  { name: '常用', emojis: ['🚀', '✈️', '⚡', '♻️', '🎯', '🏠', '🛡️', '🔒'] },
  { name: '地区', emojis: ['🇭🇰', '🇸🇬', '🇯🇵', '🇺🇸', '🇬🇧', '🇩🇪', '🇹🇼', '🇰🇷', '🌍'] },
  { name: '场景', emojis: ['🤖', '🎬', '📺', '🎮', '🎵', '💬', '☁️', '🍎'] },
];

const ALL_EMOJIS = EMOJI_CATEGORIES.flatMap((c) => c.emojis);

function applyLeadingEmoji(currentName: string, emoji: string): string {
  let rest = currentName.trimStart();
  for (const known of ALL_EMOJIS) {
    if (rest === known) {
      rest = '';
      break;
    }
    if (rest.startsWith(`${known} `)) {
      rest = rest.slice(known.length).trimStart();
      break;
    }
  }
  rest = rest.replace(/^[\p{Emoji_Presentation}\p{Extended_Pictographic}\uFE0F\u200D\u{1F1E6}-\u{1F1FF}]+\s*/u, '');
  return rest ? `${emoji} ${rest}` : `${emoji} `;
}

export interface GroupItemModalProps {
  initial?: ProxyGroupEntry | null;
  otherGroupNames: string[];
  nodeNames?: string[];
  onSave: (group: ProxyGroupEntry) => Promise<boolean> | boolean;
  onClose: () => void;
}

export const GroupItemModal: React.FC<GroupItemModalProps> = ({
  initial,
  otherGroupNames,
  nodeNames = [],
  onSave,
  onClose,
}) => {
  const isNew = !initial;
  const [name, setName] = useState(initial?.name ?? '🏠 ');
  const [type, setType] = useState(initial?.type || 'select');
  const [testUrl, setTestUrl] = useState(
    initial?.url ?? 'https://www.gstatic.com/generate_204',
  );
  const [intervalText, setIntervalText] = useState(
    String(initial?.interval ?? 300),
  );
  const [dialerProxyGroup, setDialerProxyGroup] = useState(
    initial?.dialerProxyGroup ?? '',
  );
  const [emojiCatIdx, setEmojiCatIdx] = useState(0);
  const [saving, setSaving] = useState(false);

  const isProbe = PROBE_GROUP_TYPES.has(type);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName || saving) return;
    setSaving(true);
    try {
      const nextGroup: ProxyGroupEntry = {
        id: initial?.id ?? shortId(),
        name: cleanName,
        type,
        proxies: initial?.proxies ?? [],
        url: isProbe
          ? testUrl.trim() || 'https://www.gstatic.com/generate_204'
          : null,
        interval: isProbe ? Math.max(30, Number(intervalText) || 300) : null,
        rawYaml: initial?.rawYaml ?? '',
        enabled: initial?.enabled ?? true,
        includeAllNodes: initial?.includeAllNodes ?? false,
        filterRegex: initial?.filterRegex ?? '',
        excludeRegex: initial?.excludeRegex ?? '',
        dialerProxyGroup: dialerProxyGroup.trim() || null,
      };
      const ok = await onSave(nextGroup);
      if (ok) onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell
      title={isNew ? '新建策略组' : '编辑策略组'}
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
            type="submit"
            form="group-item-form"
            disabled={saving || !name.trim()}
            className="h-8 px-4 cb-btn-primary text-[13px] font-medium"
          >
            {saving ? '保存中...' : '保存'}
          </button>
        </>
      }
    >
      <form id="group-item-form" onSubmit={handleSubmit} className="space-y-3.5">
        <div>
          <label className="block text-[12px] font-medium text-[#4C6366] mb-1">
            名称
          </label>
          <input
            type="text"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：🚀 节点选择"
            className="cb-input w-full h-9 px-3 text-[13px]"
          />

          {/* Categorized Quick Emoji Picker */}
          <div className="mt-2 space-y-1.5">
            <div className="flex items-center gap-1">
              {EMOJI_CATEGORIES.map((cat, idx) => (
                <button
                  key={cat.name}
                  type="button"
                  onClick={() => setEmojiCatIdx(idx)}
                  className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                    emojiCatIdx === idx
                      ? 'cb-badge-jade'
                      : 'text-[#4C6366] hover:bg-[#DCE5E4]'
                  }`}
                >
                  {cat.name}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-1">
              {EMOJI_CATEGORIES[emojiCatIdx].emojis.map((em) => (
                <button
                  key={em}
                  type="button"
                  onClick={() => setName((prev) => applyLeadingEmoji(prev, em))}
                  className="w-7 h-7 rounded-md bg-[#E8EEED] border border-[#C4D2D0] hover:border-[#0F766E] text-[14px] inline-flex items-center justify-center transition-colors"
                >
                  {em}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[12px] font-medium text-[#4C6366] mb-1">
              类型
            </label>
            <select
              value={type}
              onChange={(e) => setType(e.target.value)}
              className="cb-input w-full h-9 px-2.5 text-[13px]"
            >
              {GROUP_TYPES.map((gt) => (
                <option key={gt.key} value={gt.key}>
                  {gt.label} ({gt.key})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[12px] font-medium text-[#4C6366] mb-1">
              前置中转
            </label>
            <select
              value={dialerProxyGroup}
              onChange={(e) => setDialerProxyGroup(e.target.value)}
              className="cb-input w-full h-9 px-2.5 text-[13px]"
            >
              <option value="">无</option>
              {otherGroupNames.map((gn) => (
                <option key={`g-${gn}`} value={gn}>
                  组: {gn}
                </option>
              ))}
              {nodeNames.map((nn) => (
                <option key={`n-${nn}`} value={nn}>
                  节点: {nn}
                </option>
              ))}
            </select>
          </div>
        </div>

        {isProbe && (
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label className="block text-[12px] font-medium text-[#4C6366] mb-1">
                测速 URL
              </label>
              <input
                type="text"
                value={testUrl}
                onChange={(e) => setTestUrl(e.target.value)}
                className="cb-input w-full h-9 px-3 font-mono text-[12px]"
              />
            </div>
            <div>
              <label className="block text-[12px] font-medium text-[#4C6366] mb-1">
                间隔 (秒)
              </label>
              <input
                type="number"
                min={30}
                value={intervalText}
                onChange={(e) => setIntervalText(e.target.value)}
                className="cb-input w-full h-9 px-3 font-mono text-[12.5px]"
              />
            </div>
          </div>
        )}
      </form>
    </ModalShell>
  );
};
