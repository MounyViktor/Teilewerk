import { beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { strFromU8, unzipSync } from "fflate";
import { buildAuditExport, ensureArchive, INIT_ACTION, verifyArchive } from "../src/lib/archive";
import { buildBackup, replaceWithBackup, restoreBackup } from "../src/lib/backup";
import { addAttachment, createPart, saveSettings } from "../src/lib/business";
import { all, resetForTests, tx, type Tx } from "../src/lib/db";
import { GENESIS, SEAL_ACTION, sha256Sync } from "../src/lib/hash";
import { createExpense, voidExpense, type ExpenseInput } from "../src/lib/records";
import { EMPTY_SETTINGS, type Attachment, type AuditEntry, type Expense } from "../src/lib/types";

const pdf = (text: string) => new TextEncoder().encode(`%PDF-1.4 ${text}`).buffer as ArrayBuffer;
const expense = (over: Partial<ExpenseInput> = {}): ExpenseInput => ({
  date: "2026-09-02", category: "teile_neu", supplier: "roller.com", description: "Vergaser", amount: "69,53", note: "", ...over,
});

/** Direkt auf die Datenbank, an allen Regeln vorbei: so wie früher gespeichert oder wie bei einer Manipulation. */
const raw = (t: Tx, store: string) => (t as unknown as { t: IDBTransaction }).t.objectStore(store);
const rawWrite = (stores: string[], fn: (t: Tx) => void) =>
  tx(stores as never, "readwrite", async (t) => { fn(t); });

/** Bestand wie vor dieser Version: Protokoll ohne Kette, Belege ohne Prüfsumme. */
async function legacyData() {
  await resetForTests();
  await rawWrite(["audit", "expenses", "attachments"], (t) => {
    for (let i = 1; i <= 3; i++) {
      raw(t, "expenses").add({ id: i, date: "2026-07-0" + i, category: "werkzeug", supplier: "OBI", description: "", total_cents: 1000 * i, note: "", created_at: "2026-07-01T10:00:00Z", updated_at: "2026-07-01T10:00:00Z" });
      raw(t, "attachments").add({ id: i, owner: `expense:${i}`, name: `bon${i}.pdf`, type: "application/pdf", data: pdf(`bon ${i}`), created_at: "2026-07-01T10:00:00Z" });
      raw(t, "audit").add({ id: i, at: `2026-07-0${i}T10:00:00.000Z`, action: "ausgabe_importiert", entity: "expense", entity_id: i, details: { supplier: "OBI", total: 1000 * i } });
    }
  });
}

beforeEach(async () => {
  await resetForTests();
  await saveSettings({ ...EMPTY_SETTINGS, owner_name: "Max Test", street: "Hauptstr. 2", zip: "33602", city: "Bielefeld" });
});

describe("Hash-Kette", () => {
  it("verkettet jeden neuen Eintrag mit seinem Vorgänger", async () => {
    await createPart({ title: "Spiegel", fits_brand: "", fits_model: "", part_number: "", material: "", color: "", condition: "gut", defects: "", description: "", price: "5", storage_location: "" }, []);
    await createExpense(expense(), [{ name: "r.pdf", type: "application/pdf", data: pdf("r") }]);
    const audit = (await all<AuditEntry>("audit")).sort((a, b) => a.id - b.id);
    expect(audit[0].prev).toBe(GENESIS);
    for (let i = 1; i < audit.length; i++) expect(audit[i].prev).toBe(audit[i - 1].hash);
    expect(audit.map((a) => a.id)).toEqual(audit.map((_, i) => i + 1));
    const check = await verifyArchive();
    expect(check.problems).toEqual([]);
    expect(check.lastHash).toBe(audit[audit.length - 1].hash);
  });

  it("berechnet SHA-256 wie Node", () => {
    const data = new Uint8Array(100_003).map((_, i) => i % 251);
    expect(sha256Sync(data)).toBe(createHash("sha256").update(data).digest("hex"));
    expect(sha256Sync("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
});

describe("Nachträgliche Einrichtung für den bestehenden Stand", () => {
  it("versiegelt den Altbestand, ergänzt Prüfsummen und hält sie im Protokoll fest, ohne Altes zu ändern", async () => {
    await legacyData();
    const before = await all<AuditEntry>("audit");
    const r = await ensureArchive();
    expect(r).toEqual({ registered: 3, initialized: true });

    const audit = (await all<AuditEntry>("audit")).sort((a, b) => a.id - b.id);
    expect(audit.slice(0, 3)).toEqual(before); // Altbestand unverändert
    expect(audit[3].action).toBe(SEAL_ACTION);
    expect(audit[3].details).toMatchObject({ count: 3, first_id: 1, last_id: 3 });
    expect(audit[4].action).toBe(INIT_ACTION);
    expect((audit[4].details.attachments as { sha256: string }[]).map((a) => a.sha256))
      .toEqual([1, 2, 3].map((i) => sha256Sync(pdf(`bon ${i}`))));
    for (const a of await all<Attachment>("attachments")) expect(a.sha256).toBe(sha256Sync(a.data));

    const check = await verifyArchive();
    expect(check.problems).toEqual([]);
    expect(check.warnings).toEqual([]);
    expect(check.sealed).toBe(3);

    // Ein zweiter Start ändert nichts mehr.
    expect(await ensureArchive({ full: true })).toEqual({ registered: 0, initialized: false });
    expect(await all("audit")).toHaveLength(5);
  });

  it("versiegelt Einträge einer älteren App-Version, die nach der Einrichtung dazukommen", async () => {
    await legacyData();
    await ensureArchive();
    await rawWrite(["audit"], (t) => {
      raw(t, "audit").add({ id: 6, at: "2026-12-18T09:00:00.000Z", action: "teil_geaendert", entity: "part", entity_id: 1, details: {} });
    });
    expect((await verifyArchive()).warnings.join()).toMatch(/nicht versiegelt/);
    await createExpense(expense(), []);
    const audit = (await all<AuditEntry>("audit")).sort((a, b) => a.id - b.id);
    expect(audit.slice(-2).map((a) => a.action)).toEqual([SEAL_ACTION, "ausgabe_angelegt"]);
    expect((await verifyArchive()).problems).toEqual([]);
  });
});

describe("Integritätsprüfung erkennt Eingriffe an der App vorbei", () => {
  beforeEach(async () => {
    await legacyData();
    await ensureArchive();
    await createExpense(expense(), [{ name: "neu.pdf", type: "application/pdf", data: pdf("neu") }]);
    expect((await verifyArchive()).ok).toBe(true);
  });

  it("geänderter Protokolleintrag", async () => {
    await rawWrite(["audit"], (t) => {
      const s = raw(t, "audit");
      const r = s.get(6);
      r.onsuccess = () => s.put({ ...r.result, details: { ...r.result.details, total: 1 } });
    });
    expect((await verifyArchive()).problems.join()).toMatch(/Nr\. 6 .*verändert/);
  });

  it("veränderter Eintrag im versiegelten Altbestand", async () => {
    await rawWrite(["audit"], (t) => {
      const s = raw(t, "audit");
      const r = s.get(2);
      r.onsuccess = () => s.put({ ...r.result, details: { supplier: "OBI", total: 1 } });
    });
    expect((await verifyArchive()).problems.join()).toMatch(/versiegelten Einträge/);
  });

  it("gelöschter Protokolleintrag", async () => {
    await rawWrite(["audit"], (t) => { raw(t, "audit").delete(5); });
    expect((await verifyArchive()).ok).toBe(false);
  });

  it("ausgetauschter, gelöschter Beleg und gelöschte Ausgabe", async () => {
    await rawWrite(["attachments", "expenses"], (t) => {
      const s = raw(t, "attachments");
      const r = s.get(1);
      r.onsuccess = () => s.put({ ...r.result, data: pdf("gefälscht") });
      s.delete(2);
      raw(t, "expenses").delete(3);
    });
    const p = (await verifyArchive()).problems.join("\n");
    expect(p).toMatch(/bon1\.pdf.*verändert/);
    expect(p).toMatch(/bon2\.pdf.*fehlt/);
    expect(p).toMatch(/Ausgabe Nr\. 3 fehlt/);
  });
});

describe("Sicherung und Abgleich mit Archiv", () => {
  it("Abgleich klappt, wenn beide Geräte den Altbestand unabhängig versiegelt haben", async () => {
    await legacyData();
    // Gerät A: einrichten, dann etwas Neues
    await ensureArchive();
    await createExpense(expense({ supplier: "Am PC" }), []);
    const fromA = await buildBackup();
    // Gerät B: derselbe Altbestand, eigene Einrichtung (anderer Zeitpunkt)
    await legacyData();
    await new Promise((r) => setTimeout(r, 5));
    await ensureArchive();
    await replaceWithBackup(await fromA.file.arrayBuffer());
    expect((await all<Expense>("expenses")).map((e) => e.supplier)).toContain("Am PC");
    expect((await verifyArchive()).problems).toEqual([]);
  });

  it("Sicherung bringt Prüfsummen mit und weist beschädigte Belege ab", async () => {
    await createExpense(expense(), [{ name: "a.pdf", type: "application/pdf", data: pdf("a") }]);
    await ensureArchive();
    const built = await buildBackup();
    await resetForTests();
    await restoreBackup(await built.file.arrayBuffer());
    expect((await verifyArchive()).problems).toEqual([]);

    // Beleg in der Sicherung ausgetauscht
    const files = unzipSync(new Uint8Array(await built.file.arrayBuffer()));
    const name = Object.keys(files).find((n) => n.startsWith("dokumente/"))!;
    files[name] = new Uint8Array(pdf("anders"));
    const { zipSync } = await import("fflate");
    await resetForTests();
    await expect(restoreBackup(zipSync(files).buffer as ArrayBuffer)).rejects.toThrow(/beschädigt/);
  });
});

describe("Prüfer-Export", () => {
  it("enthält auch stornierte Ausgaben, Protokoll, Prüfbericht und stimmige Prüfsummen", async () => {
    const keep = await createExpense(expense(), [{ name: "a.pdf", type: "application/pdf", data: pdf("a") }]);
    const gone = await createExpense(expense({ supplier: "Doppelt", amount: "10" }), []);
    await voidExpense(gone, "doppelt erfasst");
    await addAttachment(`expense:${keep}`, { name: "b.pdf", type: "application/pdf", data: pdf("b") });
    const { file, check } = await buildAuditExport(2026);
    expect(check.ok).toBe(true);
    const files = unzipSync(new Uint8Array(await file.arrayBuffer()));
    const csv = strFromU8(files["ausgaben/ausgaben_2026.csv"]);
    expect(csv).toContain('"Doppelt"');
    expect(csv).toContain("storniert");
    expect(csv).toContain('"doppelt erfasst"');
    expect(strFromU8(files["ausgaben/summen_2026.csv"])).toContain('"Summe";69,53;1');
    expect(Object.keys(files).filter((n) => n.startsWith("ausgaben/belege/"))).toHaveLength(2);
    expect(strFromU8(files["pruefung.txt"])).toContain("in Ordnung");
    expect(strFromU8(files["verfahrensdokumentation.md"])).toContain("Max Test");
    const sums = strFromU8(files["pruefsummen.sha256"]).trim().split("\n");
    expect(sums.length).toBe(Object.keys(files).length - 1);
    for (const line of sums) {
      const [hash, name] = line.split("  ");
      expect(createHash("sha256").update(files[name]).digest("hex")).toBe(hash);
    }
    const log = JSON.parse(strFromU8(files["protokoll/protokoll.json"])) as AuditEntry[];
    expect(log.map((a) => a.action)).toContain("ausgabe_storniert");
  });
});
