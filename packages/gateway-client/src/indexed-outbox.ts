import { OUTBOX_TTL, type Envelope, type OutboxStore } from "./outbox";

const LEASE_MS = 30_000;
const key = (row: Envelope) => [row.owner_key, row.submission_id];

// LAN HTTP origins do not always expose Web Locks. The lease and all CAS
// updates are IndexedDB readwrite transactions, serialized across tabs.
export class IndexedOutbox implements OutboxStore {
  private db?: Promise<IDBDatabase>;
  constructor(private readonly factory: IDBFactory = indexedDB) {}

  private connect() {
    return this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const open = this.factory.open("hermes-session-outbox", 1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore("operations", { keyPath: ["owner_key", "submission_id"] });
        open.result.createObjectStore("leases");
      };
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        open.result.onversionchange = () => { open.result.close(); this.db = undefined; };
        resolve(open.result);
      };
    }).catch(error => {
      // Both an asynchronous open error and a synchronous factory error
      // must allow the next attempt to open the database again.
      this.db = undefined;
      throw error;
    });
  }

  private async transact<T>(name: string, start: (store: IDBObjectStore,
      done: (value: T) => void, fail: (error: Error) => void) => void) {
    const db = await this.connect();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(name, "readwrite", { durability: "strict" });
      let result: T;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error ?? new Error("Outbox transaction aborted"));
      start(tx.objectStore(name), value => { result = value; }, error => { reject(error); tx.abort(); });
    });
  }

  list() {
    return this.transact<Envelope[]>("operations", (store, done) => {
      const query = store.getAll();
      query.onsuccess = () => done(query.result.filter((row: Envelope) => {
        if (Date.now() - row.created_at < OUTBOX_TTL) return true;
        store.delete(key(row));
        return false;
      }));
    });
  }

  put(row: Envelope) {
    return this.transact<void>("operations", (store, done, fail) => {
      const query = store.get(key(row));
      query.onsuccess = () => {
        if ((query.result?.version ?? -1) !== row.version - 1) return fail(new Error("Stale outbox version"));
        store.put(row);
        done();
      };
    });
  }

  remove(row: Envelope) {
    return this.transact<void>("operations", (store, done) => {
      const query = store.get(key(row));
      query.onsuccess = () => {
        if (query.result?.version === row.version) store.delete(key(row));
        done();
      };
    });
  }

  async lease<T>(owner: string, task: (check: () => Promise<void>) => Promise<T>): Promise<T> {
    const token = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
    const claim = (operation: "take" | "renew" | "release") =>
      this.transact<void>("leases", (store, done, fail) => {
        const query = store.get(owner);
        query.onsuccess = () => {
          const old = query.result;
          const now = Date.now();
          if (operation === "release") {
            if (old?.token === token) store.delete(owner);
          } else {
            const available = operation === "take" ? !old || old.until <= now : old?.token === token && old.until > now;
            if (!available) return fail(new Error("另一个标签页正在发送，请稍后重试。"));
            store.put({ token, until: now + LEASE_MS }, owner);
          }
          done();
        };
      });
    await claim("take");
    const check = () => claim("renew");
    const timer = setInterval(() => void check().catch(() => clearInterval(timer)), LEASE_MS / 3);
    try {
      return await task(check);
    } finally {
      clearInterval(timer);
      // A lost lease will expire. Preserve the RPC outcome even when release fails.
      await claim("release").catch(() => {});
    }
  }
}
