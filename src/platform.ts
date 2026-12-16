import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { listen as tauriListen } from '@tauri-apps/api/event';

export const IS_TAURI: boolean =
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export function getSubscriptionOrigin(effectivePort: number): string {
  if (IS_TAURI) {
    return `http://127.0.0.1:${effectivePort}`;
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return `http://127.0.0.1:${effectivePort}`;
}

function triggerBrowserClashImport(subUrl: string): void {
  const trimmed = subUrl.trim();
  if (!trimmed) {
    throw new Error('订阅链接为空');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('无效的订阅链接');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('订阅链接必须以 http:// 或 https:// 开头');
  }
  const schemeUrl = `clash://install-config?url=${encodeURIComponent(trimmed)}`;
  const link = document.createElement('a');
  link.href = schemeUrl;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export async function invokeRpc<T>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T> {
  if (IS_TAURI) {
    return tauriInvoke<T>(cmd, args);
  }

  if (cmd === 'open_clash_import') {
    const subUrl = typeof args?.subUrl === 'string' ? args.subUrl : '';
    triggerBrowserClashImport(subUrl);
    return undefined as T;
  }

  const resp = await fetch(`/api/rpc/${encodeURIComponent(cmd)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(args ?? {}),
  });

  let data: { ok?: boolean; result?: T; error?: string } | null = null;
  try {
    data = (await resp.json()) as { ok?: boolean; result?: T; error?: string };
  } catch {
    if (!resp.ok) {
      throw new Error(`请求失败 (${resp.status})`);
    }
    throw new Error('服务响应解析失败');
  }

  if (!resp.ok || !data?.ok) {
    throw new Error(data?.error || `操作失败 (${resp.status})`);
  }

  return data.result as T;
}

type EventHandler = (event: { payload: unknown }) => void;

let sharedEventSource: EventSource | null = null;
const eventListeners = new Map<string, Set<EventHandler>>();

function totalListenerCount(): number {
  let count = 0;
  for (const set of eventListeners.values()) {
    count += set.size;
  }
  return count;
}

function ensureEventSource(): void {
  if (sharedEventSource || typeof EventSource === 'undefined') return;
  const es = new EventSource('/api/events');
  es.onmessage = (msg) => {
    if (!msg.data) return;
    let parsed: { event?: string; payload?: unknown };
    try {
      parsed = JSON.parse(msg.data) as { event?: string; payload?: unknown };
    } catch {
      return;
    }
    const evName = parsed.event;
    if (!evName) return;
    const handlers = eventListeners.get(evName);
    if (!handlers || handlers.size === 0) return;
    for (const fn of handlers) {
      try {
        fn({ payload: parsed.payload });
      } catch {
        // Isolate subscriber callback errors
      }
    }
  };
  sharedEventSource = es;
}

export async function listenEvent<T>(
  eventName: string,
  handler: (event: { payload: T }) => void,
): Promise<() => void> {
  if (IS_TAURI) {
    return tauriListen<T>(eventName, handler);
  }

  let set = eventListeners.get(eventName);
  if (!set) {
    set = new Set();
    eventListeners.set(eventName, set);
  }
  const wrapped: EventHandler = (ev) => {
    handler({ payload: ev.payload as T });
  };
  set.add(wrapped);
  ensureEventSource();

  return () => {
    const cur = eventListeners.get(eventName);
    if (cur) {
      cur.delete(wrapped);
      if (cur.size === 0) {
        eventListeners.delete(eventName);
      }
    }
    if (totalListenerCount() === 0 && sharedEventSource) {
      sharedEventSource.close();
      sharedEventSource = null;
    }
  };
}
