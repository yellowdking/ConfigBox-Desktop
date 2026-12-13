import React, { useEffect, useRef, useState } from 'react';
import { Loader2, SlidersHorizontal } from 'lucide-react';
import type {
  LatencyState,
  SpeedtestMode,
  SpeedtestSettings,
  SpeedtestSort,
} from '../../types';

const LATENCY_URL_PRESETS = [
  { label: 'Cloudflare', url: 'https://cp.cloudflare.com/generate_204' },
  { label: 'Google', url: 'https://www.gstatic.com/generate_204' },
] as const;

const DOWNLOAD_URL_PRESETS = [
  { label: 'Cloudflare', url: 'https://speed.cloudflare.com/__down?bytes=50000000' },
  {
    label: 'Google',
    url: 'https://dl.google.com/dl/android/studio/install/3.4.1.0/android-studio-ide-183.5522156-windows.exe',
  },
  { label: 'CacheFly', url: 'https://cachefly.cachefly.net/100mb.test' },
] as const;

const TIMEOUT_OPTIONS = [
  { label: '5s', value: 5000 },
  { label: '8s', value: 8000 },
  { label: '12s', value: 12000 },
] as const;

export function shortErrorLabel(err?: string | null): string {
  if (!err) return '超时';
  if (err.includes('超时') || /timeout|timed out|deadline/i.test(err)) {
    return '超时';
  }
  return '失败';
}

export function formatSpeedMBps(speedMBps: number): string {
  if (speedMBps >= 1) return `${speedMBps.toFixed(1)} MB/s`;
  return `${Math.max(1, Math.round(speedMBps * 1024))} KB/s`;
}

export function nextSortMode(cur: SpeedtestSort): SpeedtestSort {
  if (cur === 'default') return 'latency';
  if (cur === 'latency') return 'speed';
  return 'default';
}

export function sortModeLabel(cur: SpeedtestSort): string {
  if (cur === 'latency') return '按延迟';
  if (cur === 'speed') return '按速率';
  return '排序';
}

export function sortItemsBySpeedtest<T>(
  items: T[],
  getLat: (item: T) => LatencyState | undefined,
  mode: SpeedtestSort,
): T[] {
  if (mode === 'default') return items;
  return items
    .map((item, idx) => ({ item, idx, lat: getLat(item) }))
    .sort((a, b) => {
      if (mode === 'latency') {
        const la = a.lat?.latencyMs;
        const lb = b.lat?.latencyMs;
        const va =
          typeof la === 'number' && la >= 0 ? la : Number.MAX_SAFE_INTEGER;
        const vb =
          typeof lb === 'number' && lb >= 0 ? lb : Number.MAX_SAFE_INTEGER;
        return va !== vb ? va - vb : a.idx - b.idx;
      }
      const sa = a.lat?.speedMBps;
      const sb = b.lat?.speedMBps;
      const va = typeof sa === 'number' && sa > 0 ? sa : -1;
      const vb = typeof sb === 'number' && sb > 0 ? sb : -1;
      if (va !== vb) return vb - va;
      const la = a.lat?.latencyMs;
      const lb = b.lat?.latencyMs;
      const da =
        typeof la === 'number' && la >= 0 ? la : Number.MAX_SAFE_INTEGER;
      const db =
        typeof lb === 'number' && lb >= 0 ? lb : Number.MAX_SAFE_INTEGER;
      return da !== db ? da - db : a.idx - b.idx;
    })
    .map((x) => x.item);
}

export function LatencyChip({
  latency,
  onClick,
}: {
  latency?: LatencyState;
  onClick: (e: React.MouseEvent) => void;
}) {
  const testingLatencyStage = Boolean(
    latency?.testing && latency?.phase !== 'speed' && latency?.phase !== 'done',
  );

  if (testingLatencyStage) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="px-2 py-0.5 rounded-md font-mono tabular-nums text-[12px] font-medium cb-badge-jade inline-flex items-center gap-1 shrink-0"
      >
        <Loader2 className="w-3 h-3 animate-spin shrink-0" />
        <span>测速中</span>
      </button>
    );
  }

  let label = '测速';
  let cls =
    'bg-[#DCE5E4] text-[#4C6366] border border-[#C4D2D0] hover:bg-[#D4E8E5] hover:text-[#0B5A54]';
  let tip: string | undefined;

  if (typeof latency?.latencyMs === 'number') {
    const ms = latency.latencyMs;
    label = `${ms}ms`;
    if (ms < 150) {
      cls = 'cb-badge-emerald hover:brightness-95';
    } else if (ms < 400) {
      cls = 'cb-badge-amber hover:brightness-95';
    } else {
      cls = 'cb-badge-rose hover:brightness-95';
    }
  } else if (latency?.error) {
    label = shortErrorLabel(latency.error);
    cls = 'cb-badge-rose hover:brightness-95';
    tip = latency.error;
  }

  return (
    <button
      type="button"
      title={tip}
      onClick={onClick}
      className={`px-2 py-0.5 rounded-md font-mono tabular-nums text-[12px] font-medium transition-colors shrink-0 ${cls}`}
    >
      {label}
    </button>
  );
}

export function SpeedChip({
  latency,
  onClick,
}: {
  latency?: LatencyState;
  onClick: (e: React.MouseEvent) => void;
}) {
  const testingSpeedStage = Boolean(
    latency?.testing && latency?.phase === 'speed',
  );
  const speed = latency?.speedMBps;

  if (testingSpeedStage) {
    const liveLabel =
      typeof speed === 'number' && speed > 0
        ? `↓ ${formatSpeedMBps(speed)}`
        : '测带宽';
    return (
      <button
        type="button"
        onClick={onClick}
        className="px-2 py-0.5 rounded-md font-mono tabular-nums text-[12px] font-medium cb-badge-jade inline-flex items-center gap-1 shrink-0"
      >
        <Loader2 className="w-3 h-3 animate-spin shrink-0" />
        <span>{liveLabel}</span>
      </button>
    );
  }

  if (typeof speed !== 'number' || speed <= 0) {
    return null;
  }

  let cls = 'cb-badge-amber hover:brightness-95';
  if (speed >= 5) {
    cls = 'cb-badge-emerald hover:brightness-95';
  } else if (speed >= 1) {
    cls = 'cb-badge-ice hover:brightness-95';
  }

  const downMbps =
    typeof latency?.downMbps === 'number' ? latency.downMbps : speed * 8;

  return (
    <button
      type="button"
      title={`${downMbps.toFixed(1)} Mbps`}
      onClick={onClick}
      className={`px-2 py-0.5 rounded-md font-mono tabular-nums text-[12px] font-medium transition-colors shrink-0 ${cls}`}
    >
      ↓ {formatSpeedMBps(speed)}
    </button>
  );
}

export function EgressIpChip({
  egressIp,
  onCopy,
}: {
  egressIp?: string | null;
  onCopy: (ip: string) => void;
}) {
  const ip = egressIp?.trim();
  if (!ip) return null;

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onCopy(ip);
      }}
      className="px-2 py-0.5 rounded-md bg-[#E8EEED] hover:bg-[#DCE5E4] border border-[#C4D2D0] font-mono tabular-nums text-[12px] text-[#4C6366] transition-colors shrink-0"
    >
      {ip}
    </button>
  );
}

export function SpeedtestModePill({
  mode,
  onChange,
}: {
  mode: SpeedtestMode;
  onChange: (mode: SpeedtestMode) => void;
}) {
  const items: Array<{ key: SpeedtestMode; label: string }> = [
    { key: 'latency', label: '真连接' },
    { key: 'full', label: '测带宽' },
    { key: 'tcping', label: 'TCP' },
  ];
  return (
    <div className="h-8 p-0.5 rounded-lg bg-[#DCE5E4] border border-[#C4D2D0] inline-flex items-center">
      {items.map((item) => {
        const active = mode === item.key;
        return (
          <button
            key={item.key}
            type="button"
            onClick={() => onChange(item.key)}
            className={`h-7 px-2.5 rounded-md text-[12px] transition-colors ${
              active
                ? 'bg-[#F3F6F6] text-[#0B5A54] font-semibold shadow-sm'
                : 'text-[#4C6366] hover:text-[#1B2C2E] font-medium'
            }`}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

export function SpeedtestSettingsPopover({
  mode,
  settings,
  onChange,
}: {
  mode: SpeedtestMode;
  settings: SpeedtestSettings;
  onChange: (patch: Partial<SpeedtestSettings>) => void;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        title="测速设置"
        onClick={() => setOpen((v) => !v)}
        className={`h-8 w-8 rounded-lg border inline-flex items-center justify-center transition-colors ${
          open
            ? 'bg-[#D4E8E5] text-[#0B5A54] border-[#9AC4BD]'
            : 'bg-[#F3F6F6] text-[#4C6366] hover:text-[#1B2C2E] hover:bg-[#E8EEED] border-[#C4D2D0]'
        }`}
      >
        <SlidersHorizontal className="w-3.5 h-3.5" />
      </button>

      {open && (
        <div className="absolute right-0 top-9 z-30 w-72 bg-[#F3F6F6] border border-[#C4D2D0] rounded-xl shadow-lg p-3.5 space-y-3">
          <div className="space-y-1.5">
            <div
              className={`text-[12px] font-medium ${
                mode === 'full' ? 'text-[#0B5A54]' : 'text-[#4C6366]'
              }`}
            >
              并发流
            </div>
            <div className="grid grid-cols-2 gap-1.5 p-0.5 rounded-lg bg-[#DCE5E4] border border-[#C4D2D0]">
              {(
                [
                  { threads: 1, label: '单线程' },
                  { threads: 8, label: '多线程' },
                ] as const
              ).map((opt) => {
                const sel =
                  (opt.threads === 1 && settings.threads === 1) ||
                  (opt.threads === 8 && settings.threads !== 1);
                return (
                  <button
                    key={opt.threads}
                    type="button"
                    onClick={() => onChange({ threads: opt.threads })}
                    className={`h-7 rounded-md text-[12px] transition-colors ${
                      sel
                        ? 'bg-[#F3F6F6] text-[#0B5A54] font-semibold shadow-sm'
                        : 'text-[#4C6366] hover:text-[#1B2C2E] font-medium'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-[12px] font-medium text-[#4C6366]">真连接地址</div>
            <div className="flex flex-wrap gap-1">
              {LATENCY_URL_PRESETS.map((p) => {
                const sel = settings.latencyUrl === p.url;
                return (
                  <button
                    key={p.url}
                    type="button"
                    onClick={() => onChange({ latencyUrl: p.url })}
                    className={`px-2 py-0.5 rounded-md text-[12px] border transition-colors ${
                      sel
                        ? 'cb-badge-jade font-semibold'
                        : 'bg-[#E8EEED] text-[#4C6366] border-[#C4D2D0] hover:text-[#1B2C2E]'
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
            <input
              type="text"
              value={settings.latencyUrl}
              onChange={(e) => onChange({ latencyUrl: e.target.value })}
              className="w-full h-8 px-2.5 cb-input font-mono text-[12px]"
            />
          </div>

          <div className="space-y-1.5">
            <div className="text-[12px] font-medium text-[#4C6366]">测带宽文件</div>
            <div className="flex flex-wrap gap-1">
              {DOWNLOAD_URL_PRESETS.map((p) => {
                const sel = settings.downloadUrl === p.url;
                return (
                  <button
                    key={p.url}
                    type="button"
                    onClick={() => onChange({ downloadUrl: p.url })}
                    className={`px-2 py-0.5 rounded-md text-[12px] border transition-colors ${
                      sel
                        ? 'cb-badge-jade font-semibold'
                        : 'bg-[#E8EEED] text-[#4C6366] border-[#C4D2D0] hover:text-[#1B2C2E]'
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
            <input
              type="text"
              value={settings.downloadUrl}
              onChange={(e) => onChange({ downloadUrl: e.target.value })}
              className="w-full h-8 px-2.5 cb-input font-mono text-[12px]"
            />
          </div>

          <div className="space-y-1.5">
            <div className="text-[12px] font-medium text-[#4C6366]">超时时间</div>
            <div className="grid grid-cols-3 gap-1.5 p-0.5 rounded-lg bg-[#DCE5E4] border border-[#C4D2D0]">
              {TIMEOUT_OPTIONS.map((opt) => {
                const sel = settings.timeoutMs === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => onChange({ timeoutMs: opt.value })}
                    className={`h-7 rounded-md font-mono text-[12px] transition-colors ${
                      sel
                        ? 'bg-[#F3F6F6] text-[#0B5A54] font-semibold shadow-sm'
                        : 'text-[#4C6366] hover:text-[#1B2C2E] font-medium'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
