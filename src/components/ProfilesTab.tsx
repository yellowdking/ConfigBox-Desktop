import React, { useRef, useState } from 'react';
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
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { ProfileMeta, ProfilesTabProps } from '../types';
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

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [busyProfileId, setBusyProfileId] = useState<string | null>(null);

  const activeId = snapshot.activeProfile?.meta.id ?? '';
  const canCompose = snapshot.allProfiles.length > 0;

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
      await onImportUrl(cleanUrl, urlName.trim() || undefined);
      setUrlModalOpen(false);
      setUrlName('');
      setUrlValue('');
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
      await onImportYaml(pasteName.trim() || '粘贴配置', cleanYaml);
      setPasteModalOpen(false);
      setPasteName('');
      setPasteYaml('');
    } finally {
      setSubmittingPaste(false);
    }
  };

  const handleConfirmBlank = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingBlank) return;
    setSubmittingBlank(true);
    try {
      await onCreateBlankProfile(blankName.trim() || '自建配置', blankStarter);
      setBlankModalOpen(false);
      setBlankName('');
      setBlankStarter(true);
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
        <ModalShell title="订阅链接导入" onClose={() => setUrlModalOpen(false)}>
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
        <ModalShell title="粘贴配置" onClose={() => setPasteModalOpen(false)}>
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
        <ModalShell title="新建空白配置" onClose={() => setBlankModalOpen(false)}>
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
  children: React.ReactNode;
}> = ({ title, onClose, children }) => (
  <div
    className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4"
    onMouseDown={(e) => {
      if (e.target === e.currentTarget) onClose();
    }}
  >
    <div className="w-full max-w-md bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl shadow-xl p-5">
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
