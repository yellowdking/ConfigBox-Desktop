import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ClipboardPaste,
  CloudDownload,
  FlaskConical,
  FolderOpen,
  Pencil,
  Plus,
  RefreshCw,
  Repeat,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  formatSubscriptionUserinfo,
  type ProfileMeta,
  type ProfilesTabProps,
  type SplitProfile,
} from '../types';
import { ComposerModal } from './ComposerModal';

export const ProfilesTab: React.FC<ProfilesTabProps> = ({
  snapshot,
  poolLatencies,
  onSelectProfile,
  onCreateBlankProfile,
  onImportYaml,
  onImportUrl,
  onImportDemo,
  onRenameProfile,
  onDeleteProfile,
  onRefreshSubscription,
  onSyncFromPool,
  onComposeProfile,
  onSaveProfile,
  onNotify,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [urlModalOpen, setUrlModalOpen] = useState(false);
  const [urlName, setUrlName] = useState('');
  const [urlValue, setUrlValue] = useState('');
  const [submittingUrl, setSubmittingUrl] = useState(false);

  const [pasteModalOpen, setPasteModalOpen] = useState(false);
  const [pasteName, setPasteName] = useState('');
  const [pasteYaml, setPasteYaml] = useState('');
  const [submittingPaste, setSubmittingPaste] = useState(false);

  const [blankModalOpen, setBlankModalOpen] = useState(false);
  const [blankName, setBlankName] = useState('');
  const [blankStarter, setBlankStarter] = useState(true);
  const [submittingBlank, setSubmittingBlank] = useState(false);

  const [composeOpen, setComposeOpen] = useState(false);
  const [deletingProfile, setDeletingProfile] = useState<ProfileMeta | null>(null);
  const [baseConfigTarget, setBaseConfigTarget] = useState<SplitProfile | null>(null);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [busyProfileId, setBusyProfileId] = useState<string | null>(null);

  const activeId = snapshot.activeProfile?.meta.id ?? '';
  const canCompose = snapshot.allProfiles.length > 0;
  const profileById = useMemo(
    () => new Map(snapshot.allProfiles.map((p) => [p.meta.id, p] as const)),
    [snapshot.allProfiles],
  );

  const handleFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const content = await file.text();
      const name = file.name.replace(/\.(ya?ml|txt|conf)$/i, '') || '本地配置';
      await onImportYaml(name, content);
    } catch {
      onNotify('读取文件失败', true);
    }
  };

  const handleConfirmUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUrl = urlValue.trim();
    if (!cleanUrl || submittingUrl) return;
    setSubmittingUrl(true);
    try {
      const ok = await onImportUrl(cleanUrl, urlName.trim() || undefined);
      if (ok) {
        setUrlModalOpen(false);
        setUrlName('');
        setUrlValue('');
      }
    } finally {
      setSubmittingUrl(false);
    }
  };

  const handleConfirmPaste = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanYaml = pasteYaml.trim();
    if (!cleanYaml || submittingPaste) return;
    setSubmittingPaste(true);
    try {
      const ok = await onImportYaml(pasteName.trim() || '粘贴配置', cleanYaml);
      if (ok) {
        setPasteModalOpen(false);
        setPasteName('');
        setPasteYaml('');
      }
    } finally {
      setSubmittingPaste(false);
    }
  };

  const handleConfirmBlank = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingBlank) return;
    setSubmittingBlank(true);
    try {
      const ok = await onCreateBlankProfile(
        blankName.trim() || '自建配置',
        blankStarter,
      );
      if (ok) {
        setBlankModalOpen(false);
        setBlankName('');
        setBlankStarter(true);
      }
    } finally {
      setSubmittingBlank(false);
    }
  };

  const commitRename = async (profile: ProfileMeta) => {
    const next = renameDraft.trim();
    setRenamingId(null);
    if (next && next !== profile.name) {
      await onRenameProfile(profile.id, next);
    }
  };

  return (
    <div className="space-y-5">
      {/* Top Import & Compose Card */}
      <div className="bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl p-5 space-y-3">
        <input
          ref={fileInputRef}
          type="file"
          accept=".yaml,.yml,.txt,.conf"
          onChange={handleFilePicked}
          className="hidden"
        />

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="h-10 px-3.5 rounded-xl bg-[#0284C7] hover:bg-[#0369A1] text-white text-[13px] font-medium inline-flex items-center justify-center gap-2 transition-colors"
          >
            <FolderOpen className="w-4 h-4 shrink-0" />
            <span>本地 YAML</span>
          </button>

          <button
            type="button"
            onClick={() => setUrlModalOpen(true)}
            className="h-10 px-3.5 rounded-xl bg-[#FFFFFF] hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#0F172A] text-[13px] font-medium inline-flex items-center justify-center gap-2 transition-colors"
          >
            <CloudDownload className="w-4 h-4 text-[#0284C7] shrink-0" />
            <span>订阅链接</span>
          </button>

          <button
            type="button"
            onClick={() => setPasteModalOpen(true)}
            className="h-10 px-3.5 rounded-xl bg-[#FFFFFF] hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#0F172A] text-[13px] font-medium inline-flex items-center justify-center gap-2 transition-colors"
          >
            <ClipboardPaste className="w-4 h-4 text-[#64748B] shrink-0" />
            <span>粘贴文本</span>
          </button>

          <button
            type="button"
            onClick={() => setBlankModalOpen(true)}
            className="h-10 px-3.5 rounded-xl bg-[#FFFFFF] hover:bg-[#ECFDF5] border border-[#059669] text-[#059669] text-[13px] font-medium inline-flex items-center justify-center gap-2 transition-colors"
          >
            <Plus className="w-4 h-4 shrink-0" />
            <span>空白配置</span>
          </button>

          <button
            type="button"
            onClick={() => void onImportDemo()}
            className="h-10 px-3.5 rounded-xl bg-[#FFFFFF] hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#0F172A] text-[13px] font-medium inline-flex items-center justify-center gap-2 transition-colors col-span-2 sm:col-span-1"
          >
            <FlaskConical className="w-4 h-4 text-[#64748B] shrink-0" />
            <span>示例</span>
          </button>
        </div>

        <button
          type="button"
          disabled={!canCompose}
          onClick={() => setComposeOpen(true)}
          className="w-full h-10 px-4 rounded-xl bg-[#059669] hover:bg-[#047857] disabled:opacity-45 text-white text-[13.5px] font-medium inline-flex items-center justify-center gap-2 transition-colors"
        >
          <Sparkles className="w-4 h-4 shrink-0" />
          <span>
            {canCompose
              ? `撮合新建配置（池 ${snapshot.profiles.length} · 节点 ${snapshot.globalNodePool.length}）`
              : '撮合新建配置'}
          </span>
        </button>
      </div>

      {/* Config Pool List */}
      {snapshot.profiles.length === 0 ? (
        <div className="bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl p-8 text-center space-y-3">
          <div className="text-[15px] font-semibold text-[#0F172A]">尚未添加配置</div>
          <button
            type="button"
            onClick={() => setBlankModalOpen(true)}
            className="h-9 px-4 rounded-xl bg-[#059669] hover:bg-[#047857] text-white text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>新建空白配置</span>
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex items-center justify-between px-0.5">
            <h3 className="text-[13px] font-semibold text-[#64748B]">
              配置池 ({snapshot.profiles.length}) · 全局节点池 ({snapshot.globalNodePool.length} 节点)
            </h3>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {snapshot.profiles.map((profile) => {
              const isActive = profile.id === activeId;
              const isRenaming = renamingId === profile.id;
              const isBusy = busyProfileId === profile.id;
              const quota = formatSubscriptionUserinfo(profile.subscriptionUserinfo);
              const fullProfile = profileById.get(profile.id);

              return (
                <div
                  key={profile.id}
                  onClick={() => {
                    if (!isRenaming && !isActive) {
                      void onSelectProfile(profile.id);
                    }
                  }}
                  className={`bg-[#FFFFFF] rounded-xl p-4 transition-all cursor-pointer flex flex-col justify-between ${
                    isActive
                      ? 'border-[1.5px] border-[#059669] shadow-[0_2px_8px_rgba(5,150,105,0.08)]'
                      : 'border border-[#E2E8F0] hover:border-slate-300'
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        {isRenaming ? (
                          <div
                            className="flex items-center gap-1.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="text"
                              value={renameDraft}
                              autoFocus
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void commitRename(profile);
                                if (e.key === 'Escape') setRenamingId(null);
                              }}
                              className="h-7 flex-1 min-w-0 px-2.5 rounded-lg bg-[#F8FAFC] border border-[#0284C7] text-[13.5px] font-medium text-[#0F172A] focus:outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => void commitRename(profile)}
                              className="h-7 w-7 rounded-lg bg-[#ECFDF5] text-[#059669] inline-flex items-center justify-center shrink-0"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setRenamingId(null)}
                              className="h-7 w-7 rounded-lg bg-[#F8FAFC] text-[#64748B] inline-flex items-center justify-center shrink-0"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center flex-wrap gap-1.5">
                            <span className="text-[15px] font-semibold text-[#0F172A] truncate max-w-[200px]">
                              {profile.name}
                            </span>
                            {profile.isComposed && (
                              <span className="px-2 py-0.5 rounded-md bg-[#E0F2FE] text-[#0284C7] text-[11px] font-semibold shrink-0">
                                撮合配置
                              </span>
                            )}
                            {isActive && (
                              <span className="px-2 py-0.5 rounded-md bg-[#ECFDF5] text-[#059669] text-[11px] font-semibold shrink-0">
                                当前编辑
                              </span>
                            )}
                          </div>
                        )}

                        {profile.isComposed && profile.baseProfileName ? (
                          <div className="text-[12px] text-[#64748B] truncate mt-1">
                            基底：{profile.baseProfileName}
                          </div>
                        ) : profile.subscriptionUrl ? (
                          <div className="text-[11.5px] font-mono text-[#64748B] truncate mt-1">
                            {profile.subscriptionUrl}
                          </div>
                        ) : null}

                        {quota && (
                          <div
                            className={`inline-flex items-center max-w-full px-2 py-0.5 rounded-md border font-mono text-[11px] tabular-nums truncate mt-1.5 ${
                              quota.expired
                                ? 'bg-[#FEE2E2] border-[#DC2626]/25 text-[#DC2626]'
                                : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#64748B]'
                            }`}
                          >
                            {quota.text}
                          </div>
                        )}
                      </div>

                      {/* Card Action Icons */}
                      <div
                        className="flex items-center gap-0.5 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          title="重命名"
                          onClick={() => {
                            setRenameDraft(profile.name);
                            setRenamingId(profile.id);
                          }}
                          className="h-8 w-8 rounded-lg inline-flex items-center justify-center text-[#64748B] hover:text-[#0F172A] hover:bg-[#F8FAFC] transition-colors"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>

                        {fullProfile && (
                          <button
                            type="button"
                            title="基础配置"
                            onClick={() => setBaseConfigTarget(fullProfile)}
                            className="h-8 w-8 rounded-lg inline-flex items-center justify-center text-[#64748B] hover:text-[#0F172A] hover:bg-[#F8FAFC] transition-colors"
                          >
                            <SlidersHorizontal className="w-3.5 h-3.5" />
                          </button>
                        )}

                        {profile.isComposed && (
                          <button
                            type="button"
                            title="同步节点池"
                            disabled={isBusy}
                            onClick={async () => {
                              setBusyProfileId(profile.id);
                              try {
                                await onSyncFromPool(profile.id);
                              } finally {
                                setBusyProfileId(null);
                              }
                            }}
                            className="h-8 w-8 rounded-lg inline-flex items-center justify-center text-[#059669] hover:bg-[#ECFDF5] transition-colors disabled:opacity-50"
                          >
                            <Repeat
                              className={`w-4 h-4 ${isBusy ? 'animate-spin' : ''}`}
                            />
                          </button>
                        )}

                        {profile.subscriptionUrl && (
                          <button
                            type="button"
                            title="更新订阅"
                            disabled={isBusy}
                            onClick={async () => {
                              setBusyProfileId(profile.id);
                              try {
                                await onRefreshSubscription(profile.id);
                              } finally {
                                setBusyProfileId(null);
                              }
                            }}
                            className="h-8 w-8 rounded-lg inline-flex items-center justify-center text-[#0284C7] hover:bg-[#E0F2FE] transition-colors disabled:opacity-50"
                          >
                            <RefreshCw
                              className={`w-4 h-4 ${isBusy ? 'animate-spin' : ''}`}
                            />
                          </button>
                        )}

                        <button
                          type="button"
                          title="删除配置"
                          onClick={() => setDeletingProfile(profile)}
                          className="h-8 w-8 rounded-lg inline-flex items-center justify-center text-[#DC2626] hover:bg-[#FEE2E2] transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Stat Chips */}
                  <div className="flex flex-wrap gap-1.5 mt-3.5">
                    <StatChip text={`${profile.nodeCount} 节点`} />
                    {profile.subscriptionCount > 0 && (
                      <StatChip text={`${profile.subscriptionCount} 节点订阅`} />
                    )}
                    <StatChip text={`${profile.groupCount} 策略组`} />
                    <StatChip text={`${profile.ruleCount} 规则`} />
                    <StatChip text={`${profile.relayBoundCount} 已中转`} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* URL Import Modal */}
      {urlModalOpen && (
        <ModalShell
          title="订阅链接导入"
          onClose={() => {
            if (!submittingUrl) setUrlModalOpen(false);
          }}
        >
          <form onSubmit={handleConfirmUrl} className="space-y-3.5">
            <div>
              <label className="block text-[12px] font-medium text-[#64748B] mb-1">
                配置名称
              </label>
              <input
                type="text"
                value={urlName}
                onChange={(e) => setUrlName(e.target.value)}
                placeholder="例如：主力订阅"
                className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[13.5px] text-[#0F172A] focus:outline-none focus:border-[#0284C7] focus:bg-[#FFFFFF]"
              />
            </div>
            <div>
              <label className="block text-[12px] font-medium text-[#64748B] mb-1">
                订阅链接
              </label>
              <textarea
                rows={3}
                value={urlValue}
                autoFocus
                onChange={(e) => setUrlValue(e.target.value)}
                placeholder="https://..."
                className="w-full p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[12.5px] text-[#0F172A] focus:outline-none focus:border-[#0284C7] focus:bg-[#FFFFFF] resize-none"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setUrlModalOpen(false)}
                className="h-9 px-4 rounded-xl text-[13px] font-medium text-[#64748B] hover:text-[#0F172A] hover:bg-[#F8FAFC]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={!urlValue.trim() || submittingUrl}
                className="h-9 px-4 rounded-xl bg-[#0284C7] hover:bg-[#0369A1] disabled:opacity-50 text-white text-[13px] font-medium transition-colors"
              >
                {submittingUrl ? '拉取中...' : '导入'}
              </button>
            </div>
          </form>
        </ModalShell>
      )}

      {/* Paste YAML Modal */}
      {pasteModalOpen && (
        <ModalShell
          title="粘贴配置"
          onClose={() => {
            if (!submittingPaste) setPasteModalOpen(false);
          }}
        >
          <form onSubmit={handleConfirmPaste} className="space-y-3.5">
            <div>
              <label className="block text-[12px] font-medium text-[#64748B] mb-1">
                配置名称
              </label>
              <input
                type="text"
                value={pasteName}
                onChange={(e) => setPasteName(e.target.value)}
                placeholder="粘贴配置"
                className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[13.5px] text-[#0F172A] focus:outline-none focus:border-[#0284C7] focus:bg-[#FFFFFF]"
              />
            </div>
            <div>
              <label className="block text-[12px] font-medium text-[#64748B] mb-1">
                YAML / 规则模板 / 节点列表
              </label>
              <textarea
                rows={8}
                value={pasteYaml}
                autoFocus
                onChange={(e) => setPasteYaml(e.target.value)}
                placeholder="粘贴 Clash YAML 配置或节点内容..."
                className="w-full p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[12px] text-[#0F172A] focus:outline-none focus:border-[#0284C7] focus:bg-[#FFFFFF] resize-y"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPasteModalOpen(false)}
                className="h-9 px-4 rounded-xl text-[13px] font-medium text-[#64748B] hover:text-[#0F172A] hover:bg-[#F8FAFC]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={!pasteYaml.trim() || submittingPaste}
                className="h-9 px-4 rounded-xl bg-[#0284C7] hover:bg-[#0369A1] disabled:opacity-50 text-white text-[13px] font-medium transition-colors"
              >
                {submittingPaste ? '导入中...' : '导入'}
              </button>
            </div>
          </form>
        </ModalShell>
      )}

      {/* Blank Profile Modal */}
      {blankModalOpen && (
        <ModalShell
          title="新建空白配置"
          onClose={() => {
            if (!submittingBlank) setBlankModalOpen(false);
          }}
        >
          <form onSubmit={handleConfirmBlank} className="space-y-3.5">
            <div>
              <label className="block text-[12px] font-medium text-[#64748B] mb-1">
                配置名称
              </label>
              <input
                type="text"
                value={blankName}
                autoFocus
                onChange={(e) => setBlankName(e.target.value)}
                placeholder="自建配置"
                className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[13.5px] text-[#0F172A] focus:outline-none focus:border-[#059669] focus:bg-[#FFFFFF]"
              />
            </div>
            <div className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0]">
              <span className="text-[13px] text-[#0F172A]">预置默认策略组与基础规则</span>
              <button
                type="button"
                role="switch"
                aria-checked={blankStarter}
                onClick={() => setBlankStarter((v) => !v)}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                  blankStarter ? 'bg-[#059669]' : 'bg-slate-300'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                    blankStarter ? 'translate-x-4' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setBlankModalOpen(false)}
                className="h-9 px-4 rounded-xl text-[13px] font-medium text-[#64748B] hover:text-[#0F172A] hover:bg-[#F8FAFC]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={submittingBlank}
                className="h-9 px-4 rounded-xl bg-[#059669] hover:bg-[#047857] disabled:opacity-50 text-white text-[13px] font-medium transition-colors"
              >
                创建
              </button>
            </div>
          </form>
        </ModalShell>
      )}

      {/* Delete Confirmation Modal */}
      {deletingProfile && (
        <ModalShell title="删除配置" onClose={() => setDeletingProfile(null)}>
          <div className="space-y-4">
            <p className="text-[13.5px] text-[#0F172A]">
              确认删除配置「<span className="font-semibold">{deletingProfile.name}</span>」？
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeletingProfile(null)}
                className="h-9 px-4 rounded-xl text-[13px] font-medium text-[#64748B] hover:text-[#0F172A] hover:bg-[#F8FAFC]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={async () => {
                  const id = deletingProfile.id;
                  setDeletingProfile(null);
                  await onDeleteProfile(id);
                }}
                className="h-9 px-4 rounded-xl bg-[#DC2626] hover:bg-red-700 text-white text-[13px] font-medium transition-colors"
              >
                确认删除
              </button>
            </div>
          </div>
        </ModalShell>
      )}

      {/* Base Config Modal */}
      {baseConfigTarget && (
        <BaseConfigModal
          profile={baseConfigTarget}
          onClose={() => setBaseConfigTarget(null)}
          onNotify={onNotify}
          onSave={async (nextBaseYaml) =>
            onSaveProfile(
              { ...baseConfigTarget, baseConfigYaml: nextBaseYaml },
              '已保存基础配置',
            )
          }
        />
      )}

      {/* Composer Modal */}
      {composeOpen && canCompose && (
        <ComposerModal
          allProfiles={snapshot.allProfiles}
          globalNodePool={snapshot.globalNodePool}
          poolLatencies={poolLatencies}
          onClose={() => setComposeOpen(false)}
          onCompose={onComposeProfile}
        />
      )}
    </div>
  );
};

const StatChip: React.FC<{ text: string }> = ({ text }) => (
  <span className="px-2 py-0.5 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[11.5px] text-[#64748B] tabular-nums">
    {text}
  </span>
);

const ModalShell: React.FC<{
  title: string;
  onClose: () => void;
  maxWidthClass?: string;
  children: React.ReactNode;
}> = ({ title, onClose, maxWidthClass = 'max-w-md', children }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`w-full ${maxWidthClass} bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl shadow-xl p-5`}
      >
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-[15px] font-semibold text-[#0F172A]">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-[#64748B] hover:text-[#0F172A] hover:bg-[#F8FAFC]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
};

type ClashMode = 'rule' | 'global' | 'direct';

interface BaseCommonFields {
  mixedPort: number;
  allowLan: boolean;
  mode: ClashMode;
  ipv6: boolean;
  tunEnable: boolean;
}

function parseBaseCommonFields(yaml: string): BaseCommonFields {
  const portMatch = yaml.match(/^mixed-port\s*:\s*(\d+)/m);
  const rawPort = portMatch ? Number(portMatch[1]) : 7890;
  const mixedPort =
    Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535
      ? rawPort
      : 7890;

  const allowLanMatch = yaml.match(/^allow-lan\s*:\s*(true|false)/im);
  const allowLan = allowLanMatch
    ? allowLanMatch[1].toLowerCase() === 'true'
    : false;

  const modeMatch = yaml.match(
    /^mode\s*:\s*['"]?(rule|global|direct)['"]?/im,
  );
  const mode = (modeMatch ? modeMatch[1].toLowerCase() : 'rule') as ClashMode;

  const ipv6Match = yaml.match(/^ipv6\s*:\s*(true|false)/im);
  const ipv6 = ipv6Match ? ipv6Match[1].toLowerCase() === 'true' : true;

  let tunEnable = false;
  const lines = yaml.split(/\r?\n/);
  const tunIdx = lines.findIndex((line) => /^tun\s*:/.test(line));
  if (tunIdx >= 0) {
    const inlineMatch = lines[tunIdx].match(/\{[^}]*\benable\s*:\s*(true|false)/i);
    if (inlineMatch) {
      tunEnable = inlineMatch[1].toLowerCase() === 'true';
    } else {
      for (let i = tunIdx + 1; i < lines.length; i++) {
        const line = lines[i];
        if (/^\S/.test(line)) break;
        const m = line.match(/^\s+enable\s*:\s*(true|false)/i);
        if (m) {
          tunEnable = m[1].toLowerCase() === 'true';
          break;
        }
      }
    }
  }

  return { mixedPort, allowLan, mode, ipv6, tunEnable };
}

function upsertTopLevelScalar(yaml: string, key: string, value: string): string {
  const lines = yaml.length ? yaml.split(/\r?\n/) : [];
  const keyRe = new RegExp(`^${key}\\s*:`);
  const idx = lines.findIndex((line) => keyRe.test(line));
  const nextLine = `${key}: ${value}`;
  if (idx >= 0) {
    lines[idx] = nextLine;
  } else {
    const sectionIdx = lines.findIndex((line) =>
      /^(dns|tun|sniffer|profile)\s*:/.test(line),
    );
    if (sectionIdx >= 0) {
      lines.splice(sectionIdx, 0, nextLine);
    } else {
      lines.push(nextLine);
    }
  }
  return lines.join('\n').replace(/^\n+/, '');
}

function upsertTunEnable(yaml: string, enabled: boolean): string {
  const lines = yaml.length ? yaml.split(/\r?\n/) : [];
  const tunIdx = lines.findIndex((line) => /^tun\s*:/.test(line));
  if (tunIdx < 0) {
    if (!enabled) return yaml;
    const clean = lines.join('\n').trimEnd();
    return clean ? `${clean}\ntun:\n  enable: true` : 'tun:\n  enable: true';
  }

  const tunLine = lines[tunIdx];
  const braceOpen = tunLine.indexOf('{');
  const braceClose = tunLine.lastIndexOf('}');
  if (braceOpen >= 0 && braceClose > braceOpen) {
    const inner = tunLine.slice(braceOpen + 1, braceClose).trim();
    const nextInner = /\benable\s*:/.test(inner)
      ? inner.replace(/\benable\s*:\s*(true|false)/i, `enable: ${enabled}`)
      : inner
        ? `enable: ${enabled}, ${inner}`
        : `enable: ${enabled}`;
    lines[tunIdx] = `tun: { ${nextInner} }`;
    return lines.join('\n');
  }

  let endIdx = tunIdx + 1;
  let childIndent = '  ';
  let enableLineIdx = -1;
  while (endIdx < lines.length) {
    const line = lines[endIdx];
    if (/^\S/.test(line)) break;
    const indentMatch = line.match(/^(\s+)\S/);
    if (indentMatch) {
      if (childIndent === '  ') childIndent = indentMatch[1];
      if (/^\s+enable\s*:/.test(line)) {
        enableLineIdx = endIdx;
      }
    }
    endIdx++;
  }
  if (enableLineIdx >= 0) {
    lines[enableLineIdx] = `${childIndent}enable: ${enabled}`;
  } else {
    lines.splice(tunIdx + 1, 0, `${childIndent}enable: ${enabled}`);
  }
  return lines.join('\n');
}

const MODE_OPTIONS: ReadonlyArray<{ key: ClashMode; label: string }> = [
  { key: 'rule', label: '规则' },
  { key: 'global', label: '全局' },
  { key: 'direct', label: '直连' },
];

const BaseConfigModal: React.FC<{
  profile: SplitProfile;
  onClose: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
  onSave: (nextBaseYaml: string) => Promise<boolean>;
}> = ({ profile, onClose, onNotify, onSave }) => {
  const initialYaml = profile.baseConfigYaml || '';
  const [tab, setTab] = useState<0 | 1>(0);
  const [yamlDraft, setYamlDraft] = useState(initialYaml);
  const [portDraft, setPortDraft] = useState(() =>
    String(parseBaseCommonFields(initialYaml).mixedPort),
  );
  const [saving, setSaving] = useState(false);

  const common = useMemo(() => parseBaseCommonFields(yamlDraft), [yamlDraft]);
  const isDirty =
    yamlDraft !== initialYaml ||
    (tab === 0 && portDraft.trim() !== String(common.mixedPort));

  const handleSave = async () => {
    if (saving) return;
    if (tab === 0) {
      const p = Number(portDraft.trim());
      if (!Number.isInteger(p) || p < 1 || p > 65535) {
        onNotify('端口范围 1 - 65535', true);
        return;
      }
    }
    setSaving(true);
    try {
      const ok = await onSave(yamlDraft);
      if (ok) onClose();
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (isDirty && !saving) void handleSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const switchTab = (nextTab: 0 | 1) => {
    if (nextTab === 0) {
      setPortDraft(String(parseBaseCommonFields(yamlDraft).mixedPort));
    }
    setTab(nextTab);
  };

  return (
    <ModalShell
      title={`基础配置 · ${profile.meta.name}`}
      maxWidthClass="max-w-xl"
      onClose={() => {
        if (!saving) onClose();
      }}
    >
      <div className="space-y-4">
        {/* 2-Tab Bar */}
        <div className="grid grid-cols-2 gap-1.5 p-1 bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl">
          <button
            type="button"
            onClick={() => switchTab(0)}
            className={`h-8 rounded-lg text-[13px] font-medium transition-colors ${
              tab === 0
                ? 'bg-[#FFFFFF] text-[#0284C7] shadow-sm border border-[#E2E8F0]'
                : 'text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            常用项
          </button>
          <button
            type="button"
            onClick={() => switchTab(1)}
            className={`h-8 rounded-lg text-[13px] font-medium transition-colors ${
              tab === 1
                ? 'bg-[#FFFFFF] text-[#0284C7] shadow-sm border border-[#E2E8F0]'
                : 'text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            原始 YAML
          </button>
        </div>

        {tab === 0 ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0]">
              <span className="text-[13px] font-medium text-[#0F172A]">
                混合端口
              </span>
              <input
                type="text"
                inputMode="numeric"
                value={portDraft}
                onChange={(e) => {
                  const raw = e.target.value.replace(/\D/g, '');
                  setPortDraft(raw);
                  const n = Number(raw);
                  if (Number.isInteger(n) && n >= 1 && n <= 65535) {
                    setYamlDraft((prev) =>
                      upsertTopLevelScalar(prev, 'mixed-port', String(n)),
                    );
                  }
                }}
                className="w-24 h-8 px-2.5 rounded-lg bg-[#FFFFFF] border border-[#E2E8F0] font-mono text-[13px] text-[#0F172A] text-right tabular-nums focus:outline-none focus:border-[#0284C7]"
              />
            </div>

            <div className="px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] flex items-center justify-between gap-3">
              <span className="text-[13px] font-medium text-[#0F172A]">
                运行模式
              </span>
              <div className="inline-flex gap-1">
                {MODE_OPTIONS.map((opt) => {
                  const active = common.mode === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() =>
                        setYamlDraft((prev) =>
                          upsertTopLevelScalar(prev, 'mode', opt.key),
                        )
                      }
                      className={`h-7 px-2.5 rounded-lg border text-[12px] font-medium transition-colors ${
                        active
                          ? 'bg-[#E0F2FE] border-[#0284C7] text-[#0284C7]'
                          : 'bg-[#FFFFFF] border-[#E2E8F0] text-[#64748B] hover:text-[#0F172A]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <SwitchRow
              label="允许局域网"
              checked={common.allowLan}
              onToggle={() =>
                setYamlDraft((prev) =>
                  upsertTopLevelScalar(prev, 'allow-lan', String(!common.allowLan)),
                )
              }
            />

            <SwitchRow
              label="IPv6"
              checked={common.ipv6}
              onToggle={() =>
                setYamlDraft((prev) =>
                  upsertTopLevelScalar(prev, 'ipv6', String(!common.ipv6)),
                )
              }
            />

            <SwitchRow
              label="TUN 模式"
              checked={common.tunEnable}
              onToggle={() =>
                setYamlDraft((prev) => upsertTunEnable(prev, !common.tunEnable))
              }
            />
          </div>
        ) : (
          <textarea
            rows={13}
            value={yamlDraft}
            onChange={(e) => setYamlDraft(e.target.value)}
            spellCheck={false}
            className="w-full p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[12px] leading-[1.55] text-[#0F172A] focus:outline-none focus:border-[#0284C7] focus:bg-[#FFFFFF] resize-y"
          />
        )}

        <div className="flex items-center justify-between pt-1">
          <span className="text-[11.5px] text-[#64748B]">
            {isDirty ? '有未保存修改' : ''}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (!saving) onClose();
              }}
              className="h-9 px-4 rounded-xl text-[13px] font-medium text-[#64748B] hover:text-[#0F172A] hover:bg-[#F8FAFC]"
            >
              取消
            </button>
            <button
              type="button"
              disabled={!isDirty || saving}
              onClick={() => void handleSave()}
              className="h-9 px-4 rounded-xl bg-[#0284C7] hover:bg-[#0369A1] disabled:opacity-45 text-white text-[13px] font-medium transition-colors"
            >
              {saving ? '保存中...' : '保存'}
            </button>
          </div>
        </div>
      </div>
    </ModalShell>
  );
};

const SwitchRow: React.FC<{
  label: string;
  checked: boolean;
  onToggle: () => void;
}> = ({ label, checked, onToggle }) => (
  <div className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0]">
    <span className="text-[13px] font-medium text-[#0F172A]">{label}</span>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={onToggle}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
        checked ? 'bg-[#059669]' : 'bg-slate-300'
      }`}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
          checked ? 'translate-x-4' : 'translate-x-0.5'
        }`}
      />
    </button>
  </div>
);
