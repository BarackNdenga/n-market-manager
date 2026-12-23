"use client";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { SessionUser } from "@/lib/permissions";
import { enqueueOfflineOperation, flushOfflineOperations, type OfflineOperation } from "@/lib/offline-sync";

export class ApiError extends Error { constructor(message: string, public status: number) { super(message); } }

async function sendQueuedOperation(operation: OfflineOperation): Promise<void> {
  const res = await fetch(`/api${operation.path}`, {
    method: operation.method,
    headers: { "content-type": "application/json", "x-offline-operation-id": operation.id },
    body: JSON.stringify(operation.body),
    credentials: "same-origin",
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({})) as { error?: string };
    throw new ApiError(data.error ?? `Synchronisation refusée (${res.status}).`, res.status);
  }
}

let syncBound = false;
function bindOfflineSync() {
  if (syncBound || typeof window === "undefined") return;
  syncBound = true;
  const flush = () => { void flushOfflineOperations(sendQueuedOperation); };
  window.addEventListener("online", flush);
  if (navigator.onLine) flush();
}

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  bindOfflineSync();
  const method = opts.method ?? (opts.body !== undefined ? "POST" : "GET");
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: opts.body !== undefined ? { "content-type": "application/json" } : undefined,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      credentials: "same-origin",
    });
  } catch (error) {
    if (typeof navigator === "undefined" || navigator.onLine || ["GET", "HEAD", "OPTIONS"].includes(method)) throw error;
    const operation = await enqueueOfflineOperation(path, method, opts.body ?? {});
    return { queued: true, operationId: operation.id } as T;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && typeof window !== "undefined" && !path.startsWith("/auth/")) window.location.href = "/login";
    throw new ApiError((data as { error?: string }).error ?? "Erreur inattendue", res.status);
  }
  return data as T;
}

/** Met en file une mutation uniquement lors d'une coupure réseau. */
export async function apiMutation<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const method = opts.method ?? "POST";
  try {
    return await api<T>(path, { ...opts, method });
  } catch (error) {
    if (typeof navigator === "undefined" || navigator.onLine) throw error;
    const operation = await enqueueOfflineOperation(path, method, opts.body ?? {});
    return { queued: true, operationId: operation.id } as T;
  }
}

export function useApi<T>(path: string | null) {
  const [result, setResult] = useState<{ path: string; tick: number; data?: T; error?: string } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let alive = true;
    api<T>(path).then((data) => {
      if (alive) setResult({ path, tick, data });
    }).catch((e: unknown) => {
      if (alive) setResult((previous) => ({
        path, tick,
        data: previous?.path === path ? previous.data : undefined,
        error: e instanceof Error ? e.message : "Erreur inattendue",
      }));
    });
    return () => { alive = false; };
  }, [path, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const samePath = result?.path === path;
  const requestComplete = samePath && result?.tick === tick;
  return {
    data: samePath ? result?.data : undefined,
    error: requestComplete ? result?.error : undefined,
    loading: Boolean(path) && !requestComplete,
    reload,
  };
}

export const UserContext = createContext<SessionUser | null>(null);
export const useUser = () => useContext(UserContext)!;
export const useCan = () => { const u = useUser(); return (p: string) => u.permissions.includes(p); };

export type Toast = (msg: string, type?: "success" | "error") => void;
export const ToastContext = createContext<Toast>(() => undefined);
export const useToast = () => useContext(ToastContext);

/** Clé d'idempotence générée une fois par formulaire ouvert. */
export const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : String(Date.now() + Math.random()));
export const qstr = (o: Record<string, string | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
};
