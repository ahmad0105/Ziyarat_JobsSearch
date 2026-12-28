import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from './api';

const STORAGE_KEY = 'ziyarat_offline_queue_v1';
const FAILED_STORAGE_KEY = 'ziyarat_offline_failed_v1';

export type QueueableMethod = 'POST' | 'PATCH' | 'PUT';

export interface OfflineAction {
  id: string;
  url: string;
  method: QueueableMethod;
  body?: string;
  headers?: Record<string, string>;
  label?: string;
  createdAt: string;
  retries: number;
  lastError?: string;
  statusCode?: number;
}

export interface FlushResult {
  synced: number;
  failed: number;
  remaining: number;
  authExpired?: boolean;
}

export interface QueuedMutationResult {
  queued: true;
  offline: true;
  action: OfflineAction;
}

export function isQueuedResult(val: unknown): val is QueuedMutationResult {
  return (
    typeof val === 'object' &&
    val !== null &&
    'queued' in val &&
    (val as { queued?: unknown }).queued === true
  );
}

type QueueListener = () => void;
const listeners = new Set<QueueListener>();
let activeFlush: Promise<FlushResult> | null = null;

function notifyListeners(): void {
  for (const cb of listeners) {
    try {
      cb();
    } catch {
      // ignore subscriber errors
    }
  }
}

export function subscribeOfflineQueue(cb: QueueListener): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function readQueue(): OfflineAction[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OfflineAction[]) : [];
  } catch {
    return [];
  }
}

function writeQueue(items: OfflineAction[], throwOnQuota = false): void {
  try {
    if (items.length === 0) {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    }
  } catch (err) {
    if (throwOnQuota) {
      throw new Error('ذاكرة التخزين المحلية ممتلئة — تعذر حفظ العملية أوفلاين (حاول بدون صورة أو أفرغ الطابور)');
    }
    console.warn('writeQueue storage error:', err);
  }
  notifyListeners();
}

function createActionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `offline_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

function readFailed(): OfflineAction[] {
  try {
    const raw = localStorage.getItem(FAILED_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OfflineAction[]) : [];
  } catch {
    return [];
  }
}

function writeFailed(items: OfflineAction[]): void {
  try {
    if (items.length === 0) {
      localStorage.removeItem(FAILED_STORAGE_KEY);
    } else {
      localStorage.setItem(FAILED_STORAGE_KEY, JSON.stringify(items));
    }
  } catch {
    // storage full
  }
  notifyListeners();
}

export function getFailedActions(): OfflineAction[] {
  return readFailed();
}

export function discardFailedAction(id: string): void {
  writeFailed(readFailed().filter((a) => a.id !== id));
}

export function retryFailedAction(id: string): void {
  const failed = readFailed();
  const item = failed.find((a) => a.id === id);
  if (!item) return;
  writeFailed(failed.filter((a) => a.id !== id));
  const queue = readQueue();
  queue.push({ ...item, lastError: undefined, statusCode: undefined, retries: 0 });
  writeQueue(queue);
}

export function clearFailedActions(): void {
  writeFailed([]);
}

export function getPendingCount(): number {
  return readQueue().length;
}

export function getPendingActions(): OfflineAction[] {
  return readQueue();
}

export function clearOfflineQueue(): void {
  writeQueue([]);
}

export function enqueueOfflineAction(input: {
  url: string;
  method: QueueableMethod;
  body?: unknown;
  headers?: Record<string, string>;
  label?: string;
}): OfflineAction {
  const serializedBody =
    input.body === undefined
      ? undefined
      : typeof input.body === 'string'
        ? input.body
        : JSON.stringify(input.body);

  const action: OfflineAction = {
    id: createActionId(),
    url: input.url,
    method: input.method,
    body: serializedBody,
    headers: input.headers,
    label: input.label,
    createdAt: new Date().toISOString(),
    retries: 0,
  };

  const queue = readQueue();
  queue.push(action);
  writeQueue(queue, true);
  return action;
}

export async function flushOfflineQueue(): Promise<FlushResult> {
  if (activeFlush) return activeFlush;

  activeFlush = (async (): Promise<FlushResult> => {
    const initial = readQueue();
    if (initial.length === 0) {
      return { synced: 0, failed: 0, remaining: 0 };
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return { synced: 0, failed: 0, remaining: initial.length };
    }

    let synced = 0;
    let failed = 0;
    let authExpired = false;
    const remaining: OfflineAction[] = [];
    let networkDropped = false;

    for (let i = 0; i < initial.length; i++) {
      const action = initial[i];
      if (networkDropped || authExpired) {
        remaining.push(action);
        continue;
      }

      try {
        const res = await fetch(action.url, {
          method: action.method,
          headers: {
            'Content-Type': 'application/json',
            ...(action.headers ?? {}),
          },
          body: action.body,
        });

        if (res.ok) {
          synced += 1;
        } else if (res.status === 401 || res.status === 403) {
          // Cloudflare Access session expired — keep queued, stop flushing until user re-authenticates
          authExpired = true;
          remaining.push(action);
        } else if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
          // Permanent client error — surface to user instead of silently dropping
          failed += 1;
          let errDetail = `خطأ ${res.status}`;
          try {
            const errJson = (await res.json()) as { error?: string };
            if (errJson?.error) errDetail = errJson.error;
          } catch {
            // keep status code
          }
          const curFailed = readFailed();
          curFailed.push({ ...action, statusCode: res.status, lastError: errDetail });
          writeFailed(curFailed);
        } else {
          // Transient server error — keep for retry
          failed += 1;
          remaining.push({ ...action, retries: action.retries + 1 });
        }
      } catch (err) {
        failed += 1;
        remaining.push({ ...action, retries: action.retries + 1 });
        if (err instanceof TypeError || (typeof navigator !== 'undefined' && !navigator.onLine)) {
          networkDropped = true;
        }
      }
    }

    writeQueue(remaining);
    // Invalidate cached API GET responses so synced mutations are immediately visible
    if (synced > 0 && typeof window !== 'undefined' && 'caches' in window) {
      try {
        const keys = await window.caches.keys();
        await Promise.all(keys.filter((k) => k.includes('api')).map((k) => window.caches.delete(k)));
      } catch {
        // ignore cache API errors
      }
    }
    return { synced, failed, remaining: remaining.length, authExpired };
  })().finally(() => {
    activeFlush = null;
  });

  return activeFlush;
}

function extractHeaders(headers?: HeadersInit): Record<string, string> | undefined {
  if (!headers) return undefined;
  if (headers instanceof Headers) {
    const out: Record<string, string> = {};
    headers.forEach((v, k) => {
      out[k] = v;
    });
    return out;
  }
  if (Array.isArray(headers)) {
    return Object.fromEntries(headers);
  }
  return { ...headers };
}

export async function apiFetchWithOfflineQueue<T>(
  url: string,
  init?: RequestInit & { offlineLabel?: string }
): Promise<T | QueuedMutationResult> {
  const method = (init?.method ?? 'GET').toUpperCase();
  const isQueueable =
    (method === 'POST' || method === 'PATCH' || method === 'PUT') && !(init?.body instanceof FormData);

  if (!isQueueable) {
    return apiFetch<T>(url, init);
  }

  const queueMethod = method as QueueableMethod;

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const action = enqueueOfflineAction({
      url,
      method: queueMethod,
      body: init?.body,
      headers: extractHeaders(init?.headers),
      label: init?.offlineLabel,
    });
    return { queued: true, offline: true, action };
  }

  try {
    return await apiFetch<T>(url, init);
  } catch (err) {
    const isNetworkError =
      err instanceof TypeError || (typeof navigator !== 'undefined' && !navigator.onLine);
    if (isNetworkError) {
      const action = enqueueOfflineAction({
        url,
        method: queueMethod,
        body: init?.body,
        headers: extractHeaders(init?.headers),
        label: init?.offlineLabel,
      });
      return { queued: true, offline: true, action };
    }
    throw err;
  }
}

export function useOfflineQueue() {
  const [pendingCount, setPendingCount] = useState<number>(() => getPendingCount());
  const [failedActions, setFailedActions] = useState<OfflineAction[]>(() => getFailedActions());
  const [syncing, setSyncing] = useState(false);
  const [lastSyncMessage, setLastSyncMessage] = useState<string | null>(null);

  const syncNow = useCallback(async () => {
    if (getPendingCount() === 0) {
      setPendingCount(0);
      return;
    }
    setSyncing(true);
    setLastSyncMessage(null);
    try {
      const result = await flushOfflineQueue();
      setPendingCount(result.remaining);
      setFailedActions(getFailedActions());
      if (result.authExpired) {
        setLastSyncMessage('انتهت جلسة الدخول — أعد تحديث الصفحة لإكمال مزامنة العمليات المعلّقة');
      } else if (result.synced > 0 && result.remaining === 0 && getFailedActions().length === 0) {
        setLastSyncMessage(`تمت مزامنة ${result.synced} عملية بنجاح`);
      } else if (result.synced > 0 && result.remaining > 0) {
        setLastSyncMessage(`تمت مزامنة ${result.synced} عملية، وتبقى ${result.remaining}`);
      } else if (result.failed > 0) {
        setLastSyncMessage('تعذرت مزامنة بعض العمليات — راجع التنبيه أعلاه');
      }
    } finally {
      setSyncing(false);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeOfflineQueue(() => {
      setPendingCount(getPendingCount());
      setFailedActions(getFailedActions());
    });

    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY || e.key === FAILED_STORAGE_KEY) {
        setPendingCount(getPendingCount());
        setFailedActions(getFailedActions());
      }
    };

    const onOnline = () => {
      if (getPendingCount() > 0) {
        void syncNow();
      }
    };

    window.addEventListener('storage', onStorage);
    window.addEventListener('online', onOnline);

    // Attempt an initial flush on mount if online and items exist
    if (typeof navigator !== 'undefined' && navigator.onLine && getPendingCount() > 0) {
      void syncNow();
    }

    return () => {
      unsubscribe();
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('online', onOnline);
    };
  }, [syncNow]);

  useEffect(() => {
    if (!lastSyncMessage) return;
    const timer = window.setTimeout(() => setLastSyncMessage(null), 4000);
    return () => window.clearTimeout(timer);
  }, [lastSyncMessage]);

  return {
    pendingCount,
    failedActions,
    syncing,
    lastSyncMessage,
    syncNow,
    retryFailed: (id: string) => {
      retryFailedAction(id);
      void syncNow();
    },
    discardFailed: (id: string) => discardFailedAction(id),
  };
}
