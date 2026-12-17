// Lokaler Speicher (IndexedDB). Beträge immer in Cent.
//
// Unveränderbarkeit: IndexedDB kennt keine Trigger. Deshalb geht jeder Schreibzugriff über die
// Funktionen in dieser Datei: `invoices` und `audit` können nur ergänzt, nie geändert oder gelöscht werden.
// Das schützt innerhalb der App, nicht gegen das Löschen der App oder ihrer Website-Daten.
//
// Nachweisbarkeit (GoBD): Das Protokoll ist eine Hash-Kette, jeder Beleg trägt seine SHA-256-Prüfsumme.
// Ausgaben werden nie gelöscht, nur storniert; Belege von Ausgaben und Verträgen lassen sich nicht löschen
// und ihr Inhalt lässt sich nicht ersetzen. Prüfen lässt sich alles mit verifyArchive (archive.ts).

import { entryHash, GENESIS, SEAL_ACTION, sealDigest, sha256Sync, type ChainFields } from "./hash";

const DB_NAME = "teilewerk";
const DB_VERSION = 3;

export type StoreName =
  | "settings" | "parts" | "photos" | "photo_data" | "sales" | "invoices" | "invoice_counter" | "audit" | "meta" | "attachments" | "expenses" | "contracts";

const APPEND_ONLY: ReadonlySet<StoreName> = new Set<StoreName>(["invoices", "audit"]);
/** Buchungen: ändern ja (mit Protokoll), löschen nie. Korrektur über Storno. */
const NO_DELETE: ReadonlySet<StoreName> = new Set<StoreName>(["expenses"]);
/** Belege dieser Besitzer sind Buchungsbelege und bleiben erhalten. */
export const isProtectedOwner = (owner: string) => /^(expense|contract):/.test(owner);

type StoredAttachment = { id: number; owner: string; data: ArrayBuffer; sha256?: string };
type StoredAudit = ChainFields & { prev?: string; hash?: string };

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = (e) => {
      const db = r.result;
      // Vorhandene Daten bleiben erhalten: Jede Stufe ergänzt nur, was in der alten Version noch fehlt.
      if (e.oldVersion < 1) {
        db.createObjectStore("settings");
        db.createObjectStore("parts", { keyPath: "id", autoIncrement: true });
        db.createObjectStore("photos", { keyPath: "id", autoIncrement: true }).createIndex("part_id", "part_id");
        db.createObjectStore("photo_data", { keyPath: "id" });
        db.createObjectStore("sales", { keyPath: "id", autoIncrement: true });
        const inv = db.createObjectStore("invoices", { keyPath: "id", autoIncrement: true });
        inv.createIndex("number", "number", { unique: true });
        inv.createIndex("sale_id", "sale_id");
        db.createObjectStore("invoice_counter", { keyPath: "year" });
        db.createObjectStore("audit", { keyPath: "id", autoIncrement: true });
        db.createObjectStore("meta");
      }
      if (e.oldVersion < 2) {
        db.createObjectStore("attachments", { keyPath: "id", autoIncrement: true }).createIndex("owner", "owner");
      }
      if (e.oldVersion < 3) {
        db.createObjectStore("expenses", { keyPath: "id", autoIncrement: true });
        db.createObjectStore("contracts", { keyPath: "id", autoIncrement: true });
      }
    };
    r.onsuccess = () => {
      const db = r.result;
      // Eine neuere App-Version in einem anderen Fenster darf die Datenbank aktualisieren.
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    r.onerror = () => reject(r.error);
  });
  return dbPromise;
}

export function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** Schreib-Sicht auf eine Transaktion. Ändern und Löschen sind für die Archiv-Tabellen gesperrt. */
export class Tx {
  constructor(private t: IDBTransaction) {}
  get<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined> { return req(this.t.objectStore(store).get(key)); }
  all<T>(store: StoreName): Promise<T[]> { return req(this.t.objectStore(store).getAll()); }
  /** Neuer Datensatz. Ein vorhandener Schlüssel führt zum Fehler und damit zum Abbruch der Transaktion. */
  add<T extends object>(store: StoreName, value: T, key?: IDBValidKey): Promise<IDBValidKey> {
    // Jeder Beleg bekommt beim Speichern seine Prüfsumme. Eine mitgebrachte (Sicherung) muss stimmen.
    if (store === "attachments") {
      const v = value as unknown as StoredAttachment;
      const sha = sha256Sync(v.data);
      if (v.sha256 && v.sha256 !== sha) throw new Error("GoBD: Die Prüfsumme des Belegs stimmt nicht.");
      value = { ...value, sha256: sha } as T;
    }
    return req(this.t.objectStore(store).add(value, key));
  }
  /** Beleg speichern und Nummer samt Prüfsumme zurückgeben, damit das Protokoll sie festhält. */
  async addDocument(doc: { owner: string; name: string; type: string; data: ArrayBuffer; created_at: string }): Promise<{ id: number; name: string; sha256: string }> {
    const id = await this.add("attachments", doc) as number;
    return { id, name: doc.name, sha256: sha256Sync(doc.data) };
  }
  async put<T extends object>(store: StoreName, value: T, key?: IDBValidKey): Promise<IDBValidKey> {
    if (APPEND_ONLY.has(store)) throw new Error(`GoBD: Ändern auf ${store} ist nicht erlaubt (unveränderbares Archiv)`);
    if (store === "attachments") {
      // Angaben zum Beleg dürfen sich ändern (z. B. die Prüfsumme nachtragen), sein Inhalt nie.
      const v = value as unknown as StoredAttachment;
      const old = await this.get<StoredAttachment>("attachments", v.id);
      const sha = sha256Sync(v.data);
      if (old?.sha256 && (old.sha256 !== sha || (v.sha256 && v.sha256 !== old.sha256))) {
        throw new Error("GoBD: Der Inhalt eines gespeicherten Belegs kann nicht ersetzt werden.");
      }
      if (old && old.owner !== v.owner && isProtectedOwner(old.owner)) throw new Error("GoBD: Ein Beleg kann nicht umgehängt werden.");
      value = { ...value, sha256: sha } as T;
    }
    return req(this.t.objectStore(store).put(value, key));
  }
  async delete(store: StoreName, key: IDBValidKey): Promise<undefined> {
    if (APPEND_ONLY.has(store)) throw new Error(`GoBD: Löschen auf ${store} ist nicht erlaubt (unveränderbares Archiv)`);
    if (NO_DELETE.has(store)) throw new Error(`GoBD: Löschen auf ${store} ist nicht erlaubt. Bitte stornieren.`);
    if (store === "attachments") {
      const old = await this.get<StoredAttachment>("attachments", key);
      if (old && isProtectedOwner(old.owner)) throw new Error("GoBD: Belege von Ausgaben und Verträgen lassen sich nicht löschen.");
    }
    return req(this.t.objectStore(store).delete(key));
  }
  /**
   * Einzige Ausnahme vom Archiv: Rechnungen eines Testverkaufs, die niemand bekommen hat (siehe removeTestSale).
   * Die Prüfung, ob das erlaubt ist, liegt dort; hier wird nur gelöscht.
   */
  deleteTestInvoice(key: IDBValidKey): Promise<undefined> {
    return req(this.t.objectStore("invoices").delete(key));
  }
  byIndex<T>(store: StoreName, index: string, key: IDBValidKey): Promise<T[]> {
    return req(this.t.objectStore(store).index(index).getAll(key));
  }
  /** Neuer Protokolleintrag, verkettet mit dem vorherigen. Noch unverkettete Einträge werden vorher versiegelt. */
  async audit(action: string, entity: string, entity_id: number | null, details: Record<string, unknown> = {}) {
    const at = new Date().toISOString();
    const { prev, nextId } = await this.sealTail(at);
    await this.appendChained({ id: nextId, at, action, entity, entity_id, details }, prev);
  }

  /**
   * Versiegelt Protokolleinträge ohne Prüfsumme am Ende des Protokolls (Altbestand oder von einer älteren App-Version).
   * Gibt die Prüfsumme des letzten Eintrags und die nächste freie Nummer zurück.
   */
  async sealTail(at = new Date().toISOString()): Promise<{ prev: string; nextId: number; sealed: number }> {
    const tail: StoredAudit[] = [];
    let last: StoredAudit | undefined;
    let maxId = 0;
    await new Promise<void>((resolve, reject) => {
      const r = this.t.objectStore("audit").openCursor(null, "prev");
      r.onerror = () => reject(r.error);
      r.onsuccess = () => {
        const c = r.result;
        if (!c) return resolve();
        const e = c.value as StoredAudit;
        maxId = Math.max(maxId, e.id);
        if (e.hash) { last = e; return resolve(); }
        tail.push(e);
        c.continue();
      };
    });
    let prev = last?.hash ?? GENESIS;
    let nextId = maxId + 1;
    if (tail.length) {
      const ids = tail.map((e) => e.id).sort((a, b) => a - b);
      prev = await this.appendChained({
        id: nextId, at, action: SEAL_ACTION, entity: "audit", entity_id: null,
        details: { count: tail.length, first_id: ids[0], last_id: ids[ids.length - 1], digest: sealDigest(tail) },
      }, prev);
      nextId++;
    }
    return { prev, nextId, sealed: tail.length };
  }

  private async appendChained(e: ChainFields, prev: string): Promise<string> {
    const hash = entryHash(e, prev);
    await this.add("audit", { ...e, prev, hash });
    return hash;
  }
}

/** Alles oder nichts: Wirft `fn` einen Fehler, wird die ganze Transaktion verworfen. */
export async function tx<T>(stores: StoreName[], mode: IDBTransactionMode, fn: (t: Tx) => Promise<T>): Promise<T> {
  const db = await openDb();
  const t = db.transaction(stores, mode);
  const done = new Promise<void>((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onabort = () => reject(t.error ?? new Error("Speichern abgebrochen."));
    t.onerror = () => reject(t.error);
  });
  let result: T;
  try {
    result = await fn(new Tx(t));
  } catch (e) {
    try { t.abort(); } catch { /* bereits beendet */ }
    await done.catch(() => undefined);
    throw e;
  }
  await done;
  return result;
}

const ALL_STORES: StoreName[] = ["settings", "parts", "photos", "photo_data", "sales", "invoices", "invoice_counter", "audit", "meta", "attachments", "expenses", "contracts"];

/**
 * Nur für den Abgleich zwischen Geräten: leert alle Speicher und schreibt den Stand des anderen Geräts,
 * alles in einer Transaktion. Schlägt etwas fehl, bleibt der alte Stand unverändert.
 * Wer das aufruft, muss vorher geprüft haben, dass der neue Stand jede Rechnung und jeden Protokolleintrag enthält.
 */
export async function replaceAllData(fn: (t: Tx) => Promise<void>): Promise<void> {
  await tx(ALL_STORES, "readwrite", async (t) => {
    for (const s of ALL_STORES) await req((t as unknown as { t: IDBTransaction }).t.objectStore(s).clear());
    await fn(t);
  });
}

export const all = <T>(store: StoreName) => tx([store], "readonly", (t) => t.all<T>(store));
export const get = <T>(store: StoreName, key: IDBValidKey) => tx([store], "readonly", (t) => t.get<T>(store, key));
export const byIndex = <T>(store: StoreName, index: string, key: IDBValidKey) =>
  tx([store], "readonly", (t) => t.byIndex<T>(store, index, key));

/** Nur für Tests: Verbindung schließen und Datenbank verwerfen. */
export async function resetForTests() {
  if (dbPromise) (await dbPromise).close();
  dbPromise = null;
  await new Promise<void>((resolve, reject) => {
    const r = indexedDB.deleteDatabase(DB_NAME);
    r.onsuccess = () => resolve();
    r.onerror = () => reject(r.error);
  });
}
