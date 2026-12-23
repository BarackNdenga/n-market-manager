"use client";

export type OfflineOperation = {
  id: string;
  path: string;
  method: string;
  body: unknown;
  createdAt: number;
  status: "pending" | "conflict";
  error?: string;
};

const DB_NAME = "nmarket-offline";
const STORE = "operations";
const VERSION = 1;

const uuid = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("IndexedDB indisponible."));
    const request = indexedDB.open(DB_NAME, VERSION);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Impossible d'ouvrir la file hors ligne."));
  });
}

async function transaction<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore, done: (value: T) => void, fail: (error: Error) => void) => void): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    fn(tx.objectStore(STORE), resolve, reject);
    tx.oncomplete = () => db.close();
    tx.onerror = () => reject(tx.error ?? new Error("Opération hors ligne échouée."));
  });
}

export async function enqueueOfflineOperation(path: string, method: string, body: unknown): Promise<OfflineOperation> {
  const operation: OfflineOperation = { id: uuid(), path, method, body, createdAt: Date.now(), status: "pending" };
  await transaction<void>("readwrite", (store, done, fail) => {
    const request = store.add(operation);
    request.onsuccess = () => done(undefined);
    request.onerror = () => fail(request.error ?? new Error("Impossible d'ajouter l'opération."));
  });
  if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
    const registration = await navigator.serviceWorker.ready.catch(() => null);
    if (registration && "sync" in registration) {
      await (registration as ServiceWorkerRegistration & { sync: { register: (tag: string) => Promise<void> } }).sync.register("nmarket-sync").catch(() => undefined);
    }
  }
  return operation;
}

export async function listOfflineOperations(): Promise<OfflineOperation[]> {
  return transaction<OfflineOperation[]>("readonly", (store, done, fail) => {
    const request = store.getAll();
    request.onsuccess = () => done((request.result as OfflineOperation[]).sort((a, b) => a.createdAt - b.createdAt));
    request.onerror = () => fail(request.error ?? new Error("Impossible de lire la file hors ligne."));
  });
}

export async function removeOfflineOperation(id: string): Promise<void> {
  await transaction<void>("readwrite", (store, done, fail) => {
    const request = store.delete(id);
    request.onsuccess = () => done(undefined);
    request.onerror = () => fail(request.error ?? new Error("Impossible de supprimer l'opération."));
  });
}

export async function markOfflineConflict(id: string, error: string): Promise<void> {
  await transaction<void>("readwrite", (store, done, fail) => {
    const request = store.get(id);
    request.onsuccess = () => {
      const operation = request.result as OfflineOperation | undefined;
      if (!operation) return done(undefined);
      const update = store.put({ ...operation, status: "conflict", error });
      update.onsuccess = () => done(undefined);
      update.onerror = () => fail(update.error ?? new Error("Impossible d'enregistrer le conflit."));
    };
    request.onerror = () => fail(request.error ?? new Error("Impossible de lire l'opération."));
  });
}

export async function flushOfflineOperations(send: (operation: OfflineOperation) => Promise<void>): Promise<{ synced: number; conflicts: number }> {
  if (typeof navigator !== "undefined" && !navigator.onLine) return { synced: 0, conflicts: 0 };
  const operations = (await listOfflineOperations()).filter((operation) => operation.status === "pending");
  let synced = 0;
  let conflicts = 0;
  for (const operation of operations) {
    try {
      await send(operation);
      await removeOfflineOperation(operation.id);
      synced += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Conflit de synchronisation.";
      await markOfflineConflict(operation.id, message);
      conflicts += 1;
    }
  }
  return { synced, conflicts };
}
