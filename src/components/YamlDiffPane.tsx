import React, { useMemo, useState } from 'react';
import { Check, Copy, Search, X } from 'lucide-react';

export interface YamlDiffPaneProps {
  compiledYaml: string;
  previousYaml: string;
  onNotify: (msg: string) => void;
}

interface DiffLine {
  kind: 'same' | 'add' | 'del';
  text: string;
  oldLine?: number;
  newLine?: number;
}

function computeLineDiff(oldText: string, newText: string): {
  lines: DiffLine[];
  added: number;
  removed: number;
} {
  if (!oldText || oldText === newText) {
    return { lines: [], added: 0, removed: 0 };
  }

  const a = oldText.split('\n');
  const b = newText.split('\n');

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start++;
  }

  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }

  const prefix: DiffLine[] = [];
  for (let i = 0; i < start; i++) {
    prefix.push({ kind: 'same', text: a[i], oldLine: i + 1, newLine: i + 1 });
  }

  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);

  const middle: DiffLine[] = [];
  let added = 0;
  let removed = 0;

  // Bounded LCS for crisp real-time diffing without blocking UI on huge files
  if (midA.length * midB.length <= 900_000) {
    const m = midA.length;
    const n = midB.length;
    const dp = new Int32Array((m + 1) * (n + 1));
    const width = n + 1;

    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[i * width + j] = dp[(i + 1) * width + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * width + j];
          const right = dp[i * width + (j + 1)];
          dp[i * width + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        middle.push({
          kind: 'same',
          text: midA[i],
          oldLine: start + i + 1,
          newLine: start + j + 1,
        });
        i++;
        j++;
      } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
        middle.push({
          kind: 'del',
          text: midA[i],
          oldLine: start + i + 1,
        });
        removed++;
        i++;
      } else {
        middle.push({
          kind: 'add',
          text: midB[j],
          newLine: start + j + 1,
        });
        added++;
        j++;
      }
    }
    while (i < m) {
      middle.push({ kind: 'del', text: midA[i], oldLine: start + i + 1 });
      removed++;
      i++;
    }
    while (j < n) {
      middle.push({ kind: 'add', text: midB[j], newLine: start + j + 1 });
      added++;
      j++;
    }
  } else {
    // Fast greedy lookahead fallback for >1000-line middle mutations
    let i = 0;
    let j = 0;
    while (i < midA.length || j < midB.length) {
      if (i < midA.length && j < midB.length && midA[i] === midB[j]) {
        middle.push({
          kind: 'same',
          text: midA[i],
          oldLine: start + i + 1,
          newLine: start + j + 1,
        });
        i++;
        j++;
      } else {
        let matchInB = -1;
        for (let k = j + 1; k < Math.min(j + 16, midB.length); k++) {
          if (i < midA.length && midA[i] === midB[k]) {
            matchInB = k;
            break;
          }
        }
        if (matchInB !== -1) {
          while (j < matchInB) {
            middle.push({ kind: 'add', text: midB[j], newLine: start + j + 1 });
            added++;
            j++;
          }
        } else if (i < midA.length) {
          middle.push({ kind: 'del', text: midA[i], oldLine: start + i + 1 });
          removed++;
          i++;
        } else if (j < midB.length) {
          middle.push({ kind: 'add', text: midB[j], newLine: start + j + 1 });
          added++;
          j++;
        }
      }
    }
  }

  const suffix: DiffLine[] = [];
  const suffixLen = a.length - 1 - endA;
  for (let k = 0; k < suffixLen; k++) {
    suffix.push({
      kind: 'same',
      text: a[endA + 1 + k],
      oldLine: endA + 2 + k,
      newLine: endB + 2 + k,
    });
  }

  return {
    lines: [...prefix, ...middle, ...suffix],
    added,
    removed,
  };
}

function renderYamlLine(line: string, query: string): React.ReactNode {
  if (query) {
    const lower = line.toLowerCase();
    const q = query.toLowerCase();
    const idx = lower.indexOf(q);
    if (idx !== -1) {
      return (
        <>
          {line.slice(0, idx)}
          <mark className="bg-amber-300/70 dark:bg-amber-500/40 text-inherit rounded-sm px-0.5">
            {line.slice(idx, idx + query.length)}
          </mark>
          {line.slice(idx + query.length)}
        </>
      );
    }
  }

  const trimmed = line.trimStart();
  if (trimmed.startsWith('#')) {
    return <span className="text-app-faint">{line}</span>;
  }
  if (/^(proxies|proxy-groups|rules|rule-providers|dns|tun):/.test(line)) {
    return <span className="font-semibold text-blue-600 dark:text-blue-400">{line}</span>;
  }
  const kvMatch = line.match(/^(\s*-?\s*[a-zA-Z0-9_-]+:)(.*)$/);
  if (kvMatch) {
    const keyPart = kvMatch[1];
    const valPart = kvMatch[2];
    const isDialer = keyPart.includes('dialer-proxy:');
    return (
      <>
        <span
          className={
            isDialer
              ? 'text-violet-600 dark:text-violet-400 font-medium'
              : 'text-sky-700 dark:text-sky-300'
          }
        >
          {keyPart}
        </span>
        <span className="text-app-text">{valPart}</span>
      </>
    );
  }
  return line;
}

export const YamlDiffPane: React.FC<YamlDiffPaneProps> = ({
  compiledYaml,
  previousYaml,
  onNotify,
}) => {
  const [tab, setTab] = useState<'yaml' | 'diff'>('yaml');
  const [search, setSearch] = useState('');
  const [copied, setCopied] = useState(false);
  const [showAllYamlLines, setShowAllYamlLines] = useState(false);
  const [contextOnly, setContextOnly] = useState(true);

  const yamlLines = useMemo(
    () => (compiledYaml ? compiledYaml.split('\n') : []),
    [compiledYaml],
  );

  const diff = useMemo(
    () => computeLineDiff(previousYaml, compiledYaml),
    [previousYaml, compiledYaml],
  );

  const filteredYamlEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    const mapped = yamlLines.map((text, idx) => ({ num: idx + 1, text }));
    if (!q) return mapped;
    return mapped.filter((item) => item.text.toLowerCase().includes(q));
  }, [yamlLines, search]);

  const visibleDiffLines = useMemo(() => {
    if (diff.lines.length === 0) return [];
    const q = search.trim().toLowerCase();
    if (q) {
      return diff.lines.filter((d) => d.text.toLowerCase().includes(q));
    }
    if (!contextOnly) return diff.lines;

    // Keep +/- lines plus 3 lines of surrounding context
    const keep = new Uint8Array(diff.lines.length);
    for (let i = 0; i < diff.lines.length; i++) {
      if (diff.lines[i].kind !== 'same') {
        const from = Math.max(0, i - 3);
        const to = Math.min(diff.lines.length - 1, i + 3);
        for (let k = from; k <= to; k++) keep[k] = 1;
      }
    }
    const out: Array<DiffLine | { kind: 'gap'; count: number }> = [];
    let gapCount = 0;
    for (let i = 0; i < diff.lines.length; i++) {
      if (keep[i]) {
        if (gapCount > 0) {
          out.push({ kind: 'gap', count: gapCount });
          gapCount = 0;
        }
        out.push(diff.lines[i]);
      } else {
        gapCount++;
      }
    }
    if (gapCount > 0) {
      out.push({ kind: 'gap', count: gapCount });
    }
    return out;
  }, [diff.lines, search, contextOnly]);

  const handleCopy = async () => {
    if (!compiledYaml) return;
    await navigator.clipboard.writeText(compiledYaml);
    setCopied(true);
    onNotify('已复制 YAML');
    setTimeout(() => setCopied(false), 1500);
  };

  const MAX_INITIAL_YAML_LINES = 1500;
  const displayedYaml =
    showAllYamlLines || search.trim()
      ? filteredYamlEntries
      : filteredYamlEntries.slice(0, MAX_INITIAL_YAML_LINES);

  const hasChanges = diff.added > 0 || diff.removed > 0;

  return (
    <aside className="w-[360px] shrink-0 h-full flex flex-col bg-app-panel border-l border-app-border">
      {/* Header */}
      <div className="h-9 px-2.5 border-b border-app-border flex items-center justify-between gap-2 shrink-0 select-none">
        <div className="flex items-center gap-1 bg-app-elevated p-0.5 rounded border border-app-border">
          <button
            type="button"
            onClick={() => setTab('yaml')}
            className={`h-6 px-2.5 rounded text-[12px] font-medium transition-colors ${
              tab === 'yaml'
                ? 'bg-app-panel text-app-text shadow-sm'
                : 'text-app-muted hover:text-app-text'
            }`}
          >
            YAML
          </button>
          <button
            type="button"
            onClick={() => setTab('diff')}
            className={`h-6 px-2.5 rounded text-[12px] font-medium flex items-center gap-1 transition-colors ${
              tab === 'diff'
                ? 'bg-app-panel text-app-text shadow-sm'
                : 'text-app-muted hover:text-app-text'
            }`}
          >
            <span>对比</span>
            {hasChanges && (
              <span className="text-[11px] font-mono tabular-nums">
                <span className="text-emerald-600 dark:text-emerald-400">+{diff.added}</span>
                <span className="text-rose-600 dark:text-rose-400 ml-0.5">-{diff.removed}</span>
              </span>
            )}
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="text-[11px] tabular-nums text-app-muted">
            {yamlLines.length} 行
          </span>
          <button
            type="button"
            onClick={handleCopy}
            className="h-6 px-2 inline-flex items-center gap-1 rounded text-[11px] text-app-text bg-app-elevated hover:bg-app-hover border border-app-border"
          >
            {copied ? (
              <Check className="w-3 h-3 text-emerald-500" />
            ) : (
              <Copy className="w-3 h-3 text-app-muted" />
            )}
            <span>复制</span>
          </button>
        </div>
      </div>

      {/* Search & Filter Row */}
      <div className="px-2 py-1.5 border-b border-app-border flex items-center gap-1.5 shrink-0">
        <div className="relative flex-1 flex items-center">
          <Search className="w-3.5 h-3.5 text-app-faint absolute left-2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索..."
            className="w-full h-6 pl-7 pr-6 text-[12px] rounded bg-app-elevated border border-app-border focus:border-blue-500 text-app-text outline-none"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute right-1.5 text-app-muted hover:text-app-text"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        {tab === 'diff' && hasChanges && !search && (
          <button
            type="button"
            onClick={() => setContextOnly((v) => !v)}
            className="h-6 px-2 rounded text-[11px] bg-app-elevated border border-app-border text-app-muted hover:text-app-text shrink-0"
          >
            {contextOnly ? '全量' : '精简'}
          </button>
        )}
      </div>

      {/* Code / Diff Content */}
      <div className="flex-1 overflow-auto font-mono text-[12px] leading-[1.5] select-text">
        {tab === 'yaml' ? (
          yamlLines.length === 0 ? (
            <div className="h-full flex items-center justify-center text-app-muted text-[12px]">
              暂无内容
            </div>
          ) : (
            <div className="py-1 min-w-max">
              {displayedYaml.map((item) => (
                <div
                  key={item.num}
                  className="flex hover:bg-app-hover/70 px-2"
                >
                  <span className="w-9 pr-2.5 text-right text-app-faint select-none tabular-nums shrink-0">
                    {item.num}
                  </span>
                  <span className="whitespace-pre text-app-text">
                    {renderYamlLine(item.text, search.trim())}
                  </span>
                </div>
              ))}
              {!showAllYamlLines &&
                !search.trim() &&
                filteredYamlEntries.length > MAX_INITIAL_YAML_LINES && (
                  <div className="p-2 text-center">
                    <button
                      type="button"
                      onClick={() => setShowAllYamlLines(true)}
                      className="px-3 py-1 rounded text-[12px] bg-app-elevated border border-app-border text-blue-600 dark:text-blue-400 hover:bg-app-hover"
                    >
                      展开全部 ({filteredYamlEntries.length} 行)
                    </button>
                  </div>
                )}
            </div>
          )
        ) : !hasChanges ? (
          <div className="h-full flex items-center justify-center text-app-muted text-[12px]">
            无变更
          </div>
        ) : (
          <div className="py-1 min-w-max">
            {visibleDiffLines.map((item, idx) => {
              if (item.kind === 'gap') {
                return (
                  <div
                    key={`gap-${idx}`}
                    onClick={() => setContextOnly(false)}
                    className="px-3 py-0.5 text-[11px] text-app-muted bg-app-elevated/80 border-y border-app-border/60 cursor-pointer hover:text-app-text select-none"
                  >
                    ··· 折叠 {item.count} 行 ···
                  </div>
                );
              }
              const rowCls =
                item.kind === 'add'
                  ? 'bg-emerald-500/12 text-emerald-800 dark:text-emerald-300'
                  : item.kind === 'del'
                    ? 'bg-rose-500/12 text-rose-800 dark:text-rose-300'
                    : 'text-app-text hover:bg-app-hover/60';
              const sign = item.kind === 'add' ? '+' : item.kind === 'del' ? '-' : ' ';
              const lineNo = item.newLine ?? item.oldLine ?? '';
              return (
                <div key={idx} className={`flex px-2 ${rowCls}`}>
                  <span className="w-9 pr-2 text-right opacity-60 select-none tabular-nums shrink-0">
                    {lineNo}
                  </span>
                  <span className="w-4 select-none font-semibold shrink-0">{sign}</span>
                  <span className="whitespace-pre">{item.text}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
};
