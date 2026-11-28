import React, { useState, useEffect } from 'react';
import {
  Save,
  RotateCcw,
  Crosshair,
  Zap,
  Eye,
  EyeOff,
  Sun,
  Moon,
  FolderOpen,
} from 'lucide-react';
import { api } from '../../api';
import type { BaseSettingsViewProps, DesktopSettings } from '../../types';

export function BaseSettingsView({
  snapshot,
  onSaveProfile,
  onUpdateSettings,
  onResetLanToken,
  onDetectMihomo,
  onReloadMihomo,
}: BaseSettingsViewProps) {
  const profile = snapshot.activeProfile;
  const { settings } = snapshot;
  const dataDir = snapshot.dataDir || './BoxConfig';

  // Left YAML editor state
  const [editorTab, setEditorTab] = useState<'split' | 'base' | 'providers'>('split');
  const [baseDraft, setBaseDraft] = useState('');
  const [providersDraft, setProvidersDraft] = useState('');
  const [savingYaml, setSavingYaml] = useState(false);

  // Right settings local input drafts
  const [portDraft, setPortDraft] = useState(String(settings.subPort));
  const [mihomoUrlDraft, setMihomoUrlDraft] = useState(settings.mihomoApiUrl);
  const [mihomoSecretDraft, setMihomoSecretDraft] = useState(settings.mihomoSecret);
  const [showSecret, setShowSecret] = useState(false);
  const [dohDraft, setDohDraft] = useState(settings.dohUrl);

  const [detecting, setDetecting] = useState(false);
  const [reloading, setReloading] = useState(false);

  useEffect(() => {
    setBaseDraft(profile?.baseConfigYaml ?? '');
    setProvidersDraft(profile?.ruleProvidersYaml ?? '');
  }, [profile?.meta.id, profile?.baseConfigYaml, profile?.ruleProvidersYaml]);

  useEffect(() => {
    setPortDraft(String(settings.subPort));
    setMihomoUrlDraft(settings.mihomoApiUrl);
    setMihomoSecretDraft(settings.mihomoSecret);
    setDohDraft(settings.dohUrl);
  }, [
    settings.subPort,
    settings.mihomoApiUrl,
    settings.mihomoSecret,
    settings.dohUrl,
  ]);

  const yamlDirty =
    Boolean(profile) &&
    (baseDraft !== (profile?.baseConfigYaml ?? '') ||
      providersDraft !== (profile?.ruleProvidersYaml ?? ''));

  const handleSaveYaml = async () => {
    if (!profile || savingYaml) return;
    setSavingYaml(true);
    try {
      await onSaveProfile(
        {
          ...profile,
          baseConfigYaml: baseDraft,
          ruleProvidersYaml: providersDraft,
        },
        '保存基础配置',
      );
    } finally {
      setSavingYaml(false);
    }
  };

  const patchSettings = async (patch: Partial<DesktopSettings>) => {
    await onUpdateSettings({ ...settings, ...patch });
  };

  const commitPort = () => {
    const num = Number(portDraft);
    if (Number.isInteger(num) && num >= 1024 && num <= 65535) {
      if (num !== settings.subPort) {
        void patchSettings({ subPort: num });
      }
    } else {
      setPortDraft(String(settings.subPort));
    }
  };

  const commitMihomoUrl = () => {
    const clean = mihomoUrlDraft.trim();
    if (clean !== settings.mihomoApiUrl) {
      void patchSettings({ mihomoApiUrl: clean });
    }
  };

  const commitMihomoSecret = () => {
    if (mihomoSecretDraft !== settings.mihomoSecret) {
      void patchSettings({ mihomoSecret: mihomoSecretDraft });
    }
  };

  const commitDoh = () => {
    const clean = dohDraft.trim() || 'https://223.5.5.5/resolve';
    setDohDraft(clean);
    if (clean !== settings.dohUrl) {
      void patchSettings({ dohUrl: clean });
    }
  };

  const isDark = settings.theme === 'dark';

  return (
    <div className="h-full flex bg-app-panel overflow-hidden">
      {/* Left: Base YAML & rule-providers Monospace Editor */}
      <div className="flex-1 min-w-0 border-r border-app-border flex flex-col overflow-hidden">
        <div className="h-10 px-3 border-b border-app-border bg-app-elevated flex items-center justify-between gap-2 shrink-0 select-none">
          <div className="inline-flex items-center rounded bg-app-panel border border-app-border p-0.5">
            {(
              [
                ['split', '分屏'],
                ['base', 'base.yaml'],
                ['providers', 'rule-providers'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setEditorTab(key)}
                className={`h-6 px-2.5 rounded text-xs font-mono transition-colors ${
                  editorTab === key
                    ? 'bg-app-accent text-white font-medium'
                    : 'text-app-muted hover:text-app-text'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={!profile || savingYaml || !yamlDirty}
            onClick={() => void handleSaveYaml()}
            className="h-7 px-3 rounded bg-app-accent hover:opacity-90 text-white text-xs font-medium inline-flex items-center gap-1 disabled:opacity-45 transition-opacity"
          >
            <Save className="w-3.5 h-3.5" />
            保存
          </button>
        </div>

        {!profile ? (
          <div className="flex-1 flex items-center justify-center text-xs text-app-faint select-none">
            未选择配置
          </div>
        ) : (
          <div
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                e.preventDefault();
                if (yamlDirty) {
                  e.stopPropagation();
                  void handleSaveYaml();
                }
              }
            }}
            className="flex-1 min-h-0 flex flex-col divide-y divide-app-border overflow-hidden"
          >
            {(editorTab === 'split' || editorTab === 'base') && (
              <div className="flex-1 min-h-0 flex flex-col">
                <div className="h-6 px-3 bg-app-elevated/60 border-b border-app-border flex items-center justify-between text-[11px] font-mono text-app-muted select-none shrink-0">
                  <span>base.yaml</span>
                  <span className="tabular-nums">
                    {baseDraft ? baseDraft.split('\n').length : 0} 行
                  </span>
                </div>
                <textarea
                  value={baseDraft}
                  onChange={(e) => setBaseDraft(e.target.value)}
                  spellCheck={false}
                  placeholder="mixed-port: 7890&#10;allow-lan: false&#10;mode: rule"
                  className="flex-1 w-full p-3 bg-app-panel font-mono text-xs leading-relaxed text-app-text placeholder:text-app-faint/60 focus:outline-none resize-none"
                />
              </div>
            )}

            {(editorTab === 'split' || editorTab === 'providers') && (
              <div className="flex-1 min-h-0 flex flex-col">
                <div className="h-6 px-3 bg-app-elevated/60 border-b border-app-border flex items-center justify-between text-[11px] font-mono text-app-muted select-none shrink-0">
                  <span>rule-providers</span>
                  <span className="tabular-nums">
                    {providersDraft ? providersDraft.split('\n').length : 0} 行
                  </span>
                </div>
                <textarea
                  value={providersDraft}
                  onChange={(e) => setProvidersDraft(e.target.value)}
                  spellCheck={false}
                  placeholder="openai:&#10;  type: http&#10;  behavior: classical"
                  className="flex-1 w-full p-3 bg-app-panel font-mono text-xs leading-relaxed text-app-text placeholder:text-app-faint/60 focus:outline-none resize-none"
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Right: Crisp Minimalist Settings Cards */}
      <div className="w-[360px] xl:w-[400px] shrink-0 overflow-y-auto p-3.5 bg-app-bg/40 flex flex-col gap-3 select-none">
        {/* Card 0: 配置目录 */}
        <section className="rounded-lg border border-app-border bg-app-panel p-3 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-xs font-semibold text-app-text shrink-0">配置目录</span>
              <span className="px-1.5 py-0.5 rounded border bg-emerald-500/10 border-emerald-500/25 font-mono text-[11px] font-medium text-emerald-600 dark:text-emerald-400 shrink-0">
                BoxConfig
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                void api.openDataDir().catch(() => {});
              }}
              className="h-6 px-2 rounded border border-app-border bg-app-elevated hover:bg-app-hover text-[11px] text-app-text inline-flex items-center gap-1 shrink-0"
            >
              <FolderOpen className="w-3 h-3" />
              打开目录
            </button>
          </div>
          <div
            title={dataDir}
            className="font-mono text-[11px] text-app-muted truncate select-text"
          >
            {dataDir}
          </div>
        </section>

        {/* Card 1: 本机订阅 */}
        <section className="rounded-lg border border-app-border bg-app-panel p-3 flex flex-col gap-2.5">
          <span className="text-xs font-semibold text-app-text">本机订阅</span>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-app-muted">端口</span>
            <input
              type="number"
              min={1024}
              max={65535}
              value={portDraft}
              onChange={(e) => setPortDraft(e.target.value)}
              onBlur={commitPort}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitPort();
                }
              }}
              className="w-28 h-7 px-2 rounded bg-app-elevated border border-app-border font-mono text-xs text-right text-app-text tabular-nums focus:outline-none focus:border-app-accent"
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-app-muted">局域网共享</span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.lanShare}
              onClick={() => void patchSettings({ lanShare: !settings.lanShare })}
              className={`w-8 h-[18px] rounded-full p-0.5 transition-colors ${
                settings.lanShare ? 'bg-app-accent' : 'bg-app-borderStrong'
              }`}
            >
              <div
                className={`w-3.5 h-3.5 rounded-full bg-white transition-transform ${
                  settings.lanShare ? 'translate-x-3.5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] text-app-muted truncate select-text">
              {settings.lanToken}
            </span>
            <button
              type="button"
              onClick={() => void onResetLanToken()}
              className="h-7 px-2.5 rounded border border-app-border bg-app-elevated hover:bg-app-hover text-xs text-app-text inline-flex items-center gap-1 shrink-0"
            >
              <RotateCcw className="w-3 h-3" />
              重置口令
            </button>
          </div>
        </section>

        {/* Card 2: Mihomo 联动 */}
        <section className="rounded-lg border border-app-border bg-app-panel p-3 flex flex-col gap-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-app-text">Mihomo 联动</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={detecting}
                onClick={async () => {
                  setDetecting(true);
                  try {
                    await onDetectMihomo();
                  } finally {
                    setDetecting(false);
                  }
                }}
                className="h-6 px-2 rounded border border-app-border bg-app-elevated hover:bg-app-hover text-[11px] text-app-text inline-flex items-center gap-1 disabled:opacity-50"
              >
                <Crosshair className={`w-3 h-3 ${detecting ? 'animate-spin' : ''}`} />
                自动探测
              </button>
              <button
                type="button"
                disabled={reloading}
                onClick={async () => {
                  setReloading(true);
                  try {
                    await onReloadMihomo();
                  } finally {
                    setReloading(false);
                  }
                }}
                className="h-6 px-2 rounded bg-app-accent hover:opacity-90 text-white text-[11px] font-medium inline-flex items-center gap-1 disabled:opacity-50"
              >
                <Zap className="w-3 h-3" />
                测试热重载
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-app-muted shrink-0">地址</span>
            <input
              type="text"
              value={mihomoUrlDraft}
              onChange={(e) => setMihomoUrlDraft(e.target.value)}
              onBlur={commitMihomoUrl}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitMihomoUrl();
                }
              }}
              placeholder="127.0.0.1:9090"
              className="w-48 h-7 px-2 rounded bg-app-elevated border border-app-border font-mono text-xs text-app-text placeholder:text-app-faint focus:outline-none focus:border-app-accent"
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-app-muted shrink-0">密钥</span>
            <div className="relative w-48">
              <input
                type={showSecret ? 'text' : 'password'}
                value={mihomoSecretDraft}
                onChange={(e) => setMihomoSecretDraft(e.target.value)}
                onBlur={commitMihomoSecret}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitMihomoSecret();
                  }
                }}
                placeholder="无密钥可留空"
                className="w-full h-7 pl-2 pr-7 rounded bg-app-elevated border border-app-border font-mono text-xs text-app-text placeholder:text-app-faint focus:outline-none focus:border-app-accent"
              />
              <button
                type="button"
                onClick={() => setShowSecret((v) => !v)}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-app-faint hover:text-app-text"
              >
                {showSecret ? (
                  <EyeOff className="w-3.5 h-3.5" />
                ) : (
                  <Eye className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-app-muted">保存自动热重载</span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.autoReloadMihomo}
              onClick={() =>
                void patchSettings({ autoReloadMihomo: !settings.autoReloadMihomo })
              }
              className={`w-8 h-[18px] rounded-full p-0.5 transition-colors ${
                settings.autoReloadMihomo ? 'bg-app-accent' : 'bg-app-borderStrong'
              }`}
            >
              <div
                className={`w-3.5 h-3.5 rounded-full bg-white transition-transform ${
                  settings.autoReloadMihomo ? 'translate-x-3.5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
        </section>

        {/* Card 3: 网络与系统 */}
        <section className="rounded-lg border border-app-border bg-app-panel p-3 flex flex-col gap-2.5">
          <span className="text-xs font-semibold text-app-text">网络与系统</span>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-app-muted shrink-0">DoH 地址</span>
            <input
              type="text"
              value={dohDraft}
              onChange={(e) => setDohDraft(e.target.value)}
              onBlur={commitDoh}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitDoh();
                }
              }}
              placeholder="https://223.5.5.5/resolve"
              className="w-52 h-7 px-2 rounded bg-app-elevated border border-app-border font-mono text-xs text-app-text placeholder:text-app-faint focus:outline-none focus:border-app-accent"
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-app-muted">关闭缩入托盘</span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.closeToTray}
              onClick={() => void patchSettings({ closeToTray: !settings.closeToTray })}
              className={`w-8 h-[18px] rounded-full p-0.5 transition-colors ${
                settings.closeToTray ? 'bg-app-accent' : 'bg-app-borderStrong'
              }`}
            >
              <div
                className={`w-3.5 h-3.5 rounded-full bg-white transition-transform ${
                  settings.closeToTray ? 'translate-x-3.5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-app-muted">开机自启</span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.launchAtLogin}
              onClick={() =>
                void patchSettings({ launchAtLogin: !settings.launchAtLogin })
              }
              className={`w-8 h-[18px] rounded-full p-0.5 transition-colors ${
                settings.launchAtLogin ? 'bg-app-accent' : 'bg-app-borderStrong'
              }`}
            >
              <div
                className={`w-3.5 h-3.5 rounded-full bg-white transition-transform ${
                  settings.launchAtLogin ? 'translate-x-3.5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-app-muted">浅色 / 深色</span>
            <div className="inline-flex items-center rounded bg-app-elevated border border-app-border p-0.5">
              <button
                type="button"
                onClick={() => void patchSettings({ theme: 'light' })}
                className={`h-6 px-2 rounded text-xs inline-flex items-center gap-1 transition-colors ${
                  !isDark
                    ? 'bg-app-accent text-white font-medium'
                    : 'text-app-muted hover:text-app-text'
                }`}
              >
                <Sun className="w-3 h-3" />
                浅色
              </button>
              <button
                type="button"
                onClick={() => void patchSettings({ theme: 'dark' })}
                className={`h-6 px-2 rounded text-xs inline-flex items-center gap-1 transition-colors ${
                  isDark
                    ? 'bg-app-accent text-white font-medium'
                    : 'text-app-muted hover:text-app-text'
                }`}
              >
                <Moon className="w-3 h-3" />
                深色
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

export default BaseSettingsView;
