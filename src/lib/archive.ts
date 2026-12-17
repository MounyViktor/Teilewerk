// GoBD-Archiv: Prüfsummen, Hash-Kette, Integritätsprüfung, Prüfer-Export und Verfahrensdokumentation.
//
// Grundsatz: Nichts wird im Nachhinein umgeschrieben. Der Altbestand (Protokoll und Belege von vor der Einführung)
// wird beim ersten Start mit dieser Version einmal versiegelt: Ein Protokolleintrag hält die Prüfsummen aller
// vorhandenen Belege und Rechnungen fest. Ab da ist jede Änderung, jedes Löschen und jedes Ersetzen erkennbar.
import { strToU8, zipSync, type Zippable } from "fflate";
import { invoicesCsv, loadSettings } from "./business";
import { all, tx } from "./db";
import { dateTime, todayBerlin } from "./format";
import { entryHash, GENESIS, SEAL_ACTION, sealDigest, sha256Sync } from "./hash";
import { isActiveExpense } from "./records";
import { verfahrensdokumentation } from "./verfahren";
import { EXPENSE_CATEGORY_LABEL, type Attachment, type AuditEntry, type Contract, type Expense, type Invoice, type Sale } from "./types";

export const INIT_ACTION = "archiv_eingerichtet";
export const REGISTER_ACTION = "pruefsummen_ergaenzt";
/** Diese Einträge entstehen auf jedem Gerät von selbst und sind keine eigenen Änderungen (siehe Abgleich). */
export const SYSTEM_ACTIONS: ReadonlySet<string> = new Set([SEAL_ACTION, INIT_ACTION, REGISTER_ACTION, "sicherung_eingespielt"]);

type DocRef = { id: number; name?: string; sha256: string };

/** Welche Belege laut Protokoll vorhanden sein müssen (Nummer → Prüfsumme), abzüglich protokollierter Löschungen. */
function registry(audit: AuditEntry[]) {
  const docs = new Map<number, DocRef>();
  const removed = new Set<number>();
  const expenses = new Set<number>();
  for (const a of [...audit].sort((x, y) => x.id - y.id)) {
    for (const d of (a.details?.attachments ?? []) as DocRef[]) {
      if (d && typeof d.id === "number" && typeof d.sha256 === "string") { docs.set(d.id, d); removed.delete(d.id); }
    }
    for (const id of (a.details?.removed_attachments ?? []) as number[]) removed.add(id);
    if (a.entity === "expense" && a.entity_id != null) {
      if (a.action === "ausgabe_angelegt" || a.action === "ausgabe_importiert") expenses.add(a.entity_id);
      if (a.action === "ausgabe_geloescht") expenses.delete(a.entity_id); // nur Altbestand: heute wird storniert
    }
  }
  for (const id of removed) docs.delete(id);
  return { docs, expenses };
}

/** Schnelle Prüfung beim Start: Ist der Bestand schon versiegelt und das Protokoll durchgehend verkettet? */
async function needsArchiveWork(): Promise<boolean> {
  const audit = await all<AuditEntry>("audit");
  if (!audit.length) return false;
  const last = audit.reduce((m, a) => (a.id > m.id ? a : m));
  return !last.hash || !audit.some((a) => a.action === INIT_ACTION);
}

/**
 * Ergänzt den bestehenden Stand nachträglich (einmalig und nach jedem Einspielen/Abgleich):
 * - Belege ohne Prüfsumme bekommen eine (ihr Inhalt bleibt unverändert),
 * - das Protokoll bis hierher wird versiegelt,
 * - ein Eintrag hält Prüfsummen aller Belege und Rechnungen fest, die das Protokoll noch nicht kennt.
 * `full`: auch Belege prüfen, die nach einem Abgleich ohne Protokolleintrag angekommen sein könnten.
 */
export async function ensureArchive(opts: { full?: boolean } = {}): Promise<{ registered: number; initialized: boolean }> {
  if (!opts.full && !(await needsArchiveWork())) return { registered: 0, initialized: false };
  return tx(["attachments", "audit", "invoices"], "readwrite", async (t) => {
    const audit = await t.all<AuditEntry>("audit");
    const attachments = await t.all<Attachment>("attachments");
    const known = registry(audit).docs;
    const fresh: DocRef[] = [];
    for (const a of attachments) {
      if (!a.sha256) await t.put("attachments", a); // setzt die Prüfsumme, Inhalt unverändert
      if (!known.has(a.id)) fresh.push({ id: a.id, name: a.name, sha256: a.sha256 ?? sha256Sync(a.data) });
    }
    const initialized = audit.some((a) => a.action === INIT_ACTION);
    if (!initialized && audit.length) {
      const invoices = await t.all<Invoice>("invoices");
      await t.audit(INIT_ACTION, "archive", null, {
        note: "GoBD-Archiv eingerichtet. Altbestand versiegelt, Prüfsummen vorhandener Belege und Rechnungen festgehalten.",
        attachments: fresh,
        invoices: invoices.map((i) => ({ number: i.number, sha256: i.pdf_sha256 })),
      });
      return { registered: fresh.length, initialized: true };
    }
    if (fresh.length) await t.audit(REGISTER_ACTION, "archive", null, { attachments: fresh });
    else await t.sealTail();
    return { registered: fresh.length, initialized: false };
  });
}

export interface ArchiveCheck {
  ok: boolean;
  problems: string[];
  warnings: string[];
  entries: number;
  chained: number;
  sealed: number;
  documents: number;
  invoices: number;
  /** Prüfsumme des letzten Protokolleintrags: Wer sie notiert, kann später auch das Wegfallen der jüngsten Einträge erkennen. */
  lastHash: string | null;
  lastId: number | null;
  checkedAt: string;
}

/** Prüft Hash-Kette, Belege, Rechnungs-PDFs und ob alles noch da ist, was laut Protokoll da sein muss. */
export async function verifyArchive(): Promise<ArchiveCheck> {
  const { audit, attachments, invoices, expenses } = await tx(["audit", "attachments", "invoices", "expenses"], "readonly", async (t) => ({
    audit: await t.all<AuditEntry>("audit"),
    attachments: await t.all<Attachment>("attachments"),
    invoices: await t.all<Invoice>("invoices"),
    expenses: await t.all<Expense>("expenses"),
  }));
  const problems: string[] = [];
  const warnings: string[] = [];
  const sorted = [...audit].sort((a, b) => a.id - b.id);

  // 1. Hash-Kette
  let prev = GENESIS;
  let pending: AuditEntry[] = [];
  let chained = 0;
  let sealed = 0;
  let last: AuditEntry | null = null;
  for (const e of sorted) {
    if (!e.hash) { pending.push(e); continue; }
    if (e.action === SEAL_ACTION) {
      const d = e.details as { count?: number; first_id?: number; last_id?: number; digest?: string };
      const ids = pending.map((p) => p.id);
      if (d.count !== pending.length || d.first_id !== ids[0] || d.last_id !== ids[ids.length - 1] || d.digest !== sealDigest(pending)) {
        problems.push(`Protokoll: Die versiegelten Einträge vor Nr. ${e.id} wurden verändert, gelöscht oder ergänzt.`);
      }
      sealed += pending.length;
      pending = [];
    } else if (pending.length) {
      problems.push(`Protokoll: Vor Nr. ${e.id} stehen ${pending.length} Einträge ohne Prüfsumme und ohne Versiegelung (${pending.map((p) => p.id).join(", ")}).`);
      pending = [];
    }
    if (e.prev !== prev) problems.push(`Protokoll: Die Kette ist bei Nr. ${e.id} unterbrochen. Ein Eintrag davor fehlt oder wurde verändert.`);
    if (entryHash(e, e.prev ?? "") !== e.hash) problems.push(`Protokoll: Eintrag Nr. ${e.id} (${e.action}) wurde nachträglich verändert.`);
    prev = e.hash;
    last = e;
    chained++;
  }
  if (pending.length) warnings.push(`${pending.length} neue Protokolleinträge sind noch nicht versiegelt (passiert beim nächsten Start automatisch).`);
  if (!audit.some((a) => a.action === INIT_ACTION) && audit.length) warnings.push("Das Archiv ist noch nicht eingerichtet.");
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].id !== sorted[i - 1].id + 1) warnings.push(`Protokoll: Nummern ${sorted[i - 1].id + 1}–${sorted[i].id - 1} fehlen.`);
  }

  // 2. Belege: Inhalt unverändert, und alles da, was laut Protokoll da sein muss
  const reg = registry(audit);
  const byId = new Map(attachments.map((a) => [a.id, a]));
  for (const a of attachments) {
    const sha = sha256Sync(a.data);
    if (!a.sha256) warnings.push(`Beleg „${a.name}“ (Nr. ${a.id}) hat noch keine Prüfsumme.`);
    else if (a.sha256 !== sha) problems.push(`Beleg „${a.name}“ (Nr. ${a.id}) wurde verändert: Prüfsumme stimmt nicht.`);
    const r = reg.docs.get(a.id);
    if (r && r.sha256 !== sha) problems.push(`Beleg „${a.name}“ (Nr. ${a.id}) weicht vom Stand im Protokoll ab.`);
    if (!r) warnings.push(`Beleg „${a.name}“ (Nr. ${a.id}) steht noch nicht im Protokoll.`);
  }
  for (const [id, r] of reg.docs) {
    if (!byId.has(id)) problems.push(`Beleg „${r.name ?? id}“ (Nr. ${id}) fehlt, ohne dass ein Löschen protokolliert ist.`);
  }

  // 3. Rechnungs-PDFs
  for (const i of invoices) {
    if (sha256Sync(i.pdf) !== i.pdf_sha256) problems.push(`Rechnung ${i.number}: Das PDF wurde verändert (Prüfsumme stimmt nicht).`);
  }
  const initInvoices = (sorted.find((a) => a.action === INIT_ACTION)?.details?.invoices ?? []) as { number: string; sha256: string }[];
  const removedTest = new Set(sorted.filter((a) => a.action === "testverkauf_entfernt")
    .flatMap((a) => ((a.details?.invoices ?? []) as { number: string; sha: string }[]).map((x) => `${x.number}|${x.sha}`)));
  for (const r of initInvoices) {
    const i = invoices.find((x) => x.number === r.number);
    if (!i && !removedTest.has(`${r.number}|${r.sha256}`)) problems.push(`Rechnung ${r.number} fehlt.`);
    else if (i && i.pdf_sha256 !== r.sha256) problems.push(`Rechnung ${r.number} weicht vom festgehaltenen Stand ab.`);
  }

  // 4. Ausgaben: nie gelöscht, nur storniert
  const expenseIds = new Set(expenses.map((e) => e.id));
  for (const id of reg.expenses) if (!expenseIds.has(id)) problems.push(`Ausgabe Nr. ${id} fehlt, sie hätte storniert statt gelöscht werden müssen.`);

  return {
    ok: problems.length === 0, problems, warnings: [...new Set(warnings)],
    entries: audit.length, chained, sealed, documents: attachments.length, invoices: invoices.length,
    lastHash: last?.hash ?? null, lastId: last?.id ?? null, checkedAt: new Date().toISOString(),
  };
}

export function checkReport(c: ArchiveCheck): string {
  return [
    `Integritätsprüfung Teilewerk – ${dateTime(c.checkedAt)}`,
    `Ergebnis: ${c.ok ? "in Ordnung" : "PROBLEME GEFUNDEN"}`,
    "",
    `Protokolleinträge: ${c.entries} (davon ${c.chained} verkettet, ${c.sealed} als Altbestand versiegelt)`,
    `Belege und Dokumente: ${c.documents}`,
    `Rechnungen: ${c.invoices}`,
    `Letzter Eintrag: Nr. ${c.lastId ?? "–"}`,
    `Kontrollwert (SHA-256 des letzten Eintrags): ${c.lastHash ?? "–"}`,
    "",
    ...(c.problems.length ? ["Probleme:", ...c.problems.map((p) => `- ${p}`), ""] : []),
    ...(c.warnings.length ? ["Hinweise:", ...c.warnings.map((p) => `- ${p}`), ""] : []),
  ].join("\r\n");
}

// --- Prüfer-Export (Datenträgerüberlassung) ---

const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
const money = (cents: number) => (cents / 100).toFixed(2).replace(".", ",");
const safe = (s: string) => s.replace(/[^\wäöüÄÖÜß.-]+/g, "_");
const berlinYear = (iso: string) => Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric" }).format(new Date(iso)));

/**
 * Alles, was ein Prüfer für ein Jahr braucht, maschinell auswertbar:
 * Rechnungen und Ausgaben als CSV (auch Stornos), alle Belege, das vollständige Protokoll mit Hash-Kette,
 * eine Prüfsummenliste über alle Dateien (prüfbar mit `sha256sum -c`), das Prüfergebnis und die Verfahrensdokumentation.
 */
export async function buildAuditExport(year: number): Promise<{ file: File; check: ArchiveCheck }> {
  await ensureArchive({ full: true });
  const check = await verifyArchive();
  const [settings, expenses, attachments, invoices, sales, contracts, audit] = await Promise.all([
    loadSettings(), all<Expense>("expenses"), all<Attachment>("attachments"), all<Invoice>("invoices"),
    all<Sale>("sales"), all<Contract>("contracts"), all<AuditEntry>("audit"),
  ]);
  const files: Record<string, Uint8Array> = {};
  const raw = (u: ArrayBuffer) => new Uint8Array(u);
  const docName = (folder: string, a: Attachment) => `${folder}/${a.id}_${safe(a.name)}`;

  // Einnahmen
  const yearInvoices = invoices.filter((i) => berlinYear(i.issued_at) === year);
  files[`einnahmen/rechnungen_${year}.csv`] = strToU8(await invoicesCsv(year));
  for (const i of yearInvoices) files[`einnahmen/rechnungen/${i.number}.pdf`] = raw(i.pdf);
  const saleIds = new Set(yearInvoices.map((i) => i.sale_id).filter((x) => x));
  for (const a of attachments.filter((x) => saleIds.has(Number(/^sale:(\d+)$/.exec(x.owner)?.[1])))) {
    files[docName("einnahmen/nachweise", a)] = raw(a.data);
  }

  // Ausgaben, auch stornierte (gekennzeichnet)
  const yearExpenses = expenses.filter((e) => e.date.startsWith(String(year))).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  const rows = [["Nr.", "Datum", "Kategorie", "Lieferant", "Beschreibung", "Betrag EUR (brutto)", "Status", "Storno am", "Storno-Grund",
    "Wofür", "Beleg-Nr.", "Link", "Erfasst am", "Zuletzt geändert", "Belegdateien", "SHA-256 Belege"].join(";")];
  for (const e of yearExpenses) {
    const docs = attachments.filter((a) => a.owner === `expense:${e.id}`);
    for (const a of docs) files[docName("ausgaben/belege", a)] = raw(a.data);
    rows.push([
      e.id, e.date.split("-").reverse().join("."), esc(EXPENSE_CATEGORY_LABEL[e.category]), esc(e.supplier), esc(e.description), money(e.total_cents),
      isActiveExpense(e) ? "gültig" : "storniert", e.voided_at ? dateTime(e.voided_at) : "", esc(e.void_reason),
      esc(e.vehicle), esc(e.reference), esc(e.link), dateTime(e.created_at), dateTime(e.updated_at),
      esc(docs.map((a) => docName("ausgaben/belege", a)).join(" | ")), esc(docs.map((a) => a.sha256 ?? "").join(" | ")),
    ].join(";"));
  }
  files[`ausgaben/ausgaben_${year}.csv`] = strToU8("﻿" + rows.join("\r\n"));
  const active = yearExpenses.filter(isActiveExpense);
  files[`ausgaben/summen_${year}.csv`] = strToU8("﻿" + [
    "Kategorie;Betrag EUR (brutto);Anzahl",
    ...Object.entries(EXPENSE_CATEGORY_LABEL).map(([k, label]) => {
      const list = active.filter((e) => e.category === k);
      return `${esc(label)};${money(list.reduce((s, e) => s + e.total_cents, 0))};${list.length}`;
    }),
    `"Summe";${money(active.reduce((s, e) => s + e.total_cents, 0))};${active.length}`,
  ].join("\r\n"));

  // Verträge, die in dem Jahr liefen, mit Dokumenten
  const running = contracts.filter((c) => c.date.slice(0, 4) <= String(year) && (!c.ends_on || c.ends_on.slice(0, 4) >= String(year)));
  files["vertraege/vertraege.csv"] = strToU8("﻿" + [
    "Nr.;Art;Bezeichnung;Partner;Datum;Laufzeit-Ende;EUR pro Monat",
    ...running.map((c) => [c.id, c.type, esc(c.title), esc(c.partner), c.date, c.ends_on, c.monthly_cents ? money(c.monthly_cents) : ""].join(";")),
  ].join("\r\n"));
  for (const c of running) for (const a of attachments.filter((x) => x.owner === `contract:${c.id}`)) files[docName("vertraege/dokumente", a)] = raw(a.data);

  // Vollständiges Protokoll: Die Kette lässt sich nur als Ganzes prüfen.
  files["protokoll/protokoll.csv"] = strToU8("﻿" + [
    "Nr.;Zeitpunkt (UTC);Aktion;Bereich;Bezug;Details (JSON);Vorgänger SHA-256;SHA-256",
    ...[...audit].sort((a, b) => a.id - b.id).map((a) => [a.id, a.at, a.action, a.entity, a.entity_id ?? "", esc(JSON.stringify(a.details ?? {})), a.prev ?? "", a.hash ?? ""].join(";")),
  ].join("\r\n"));
  files["protokoll/protokoll.json"] = strToU8(JSON.stringify([...audit].sort((a, b) => a.id - b.id), null, 1));
  files["pruefung.txt"] = strToU8(checkReport(check));
  files["verfahrensdokumentation.md"] = strToU8(verfahrensdokumentation(settings));
  files["LIESMICH.txt"] = strToU8([
    `Prüfer-Export Teilewerk ${year} – erstellt ${dateTime(new Date())}`,
    `${settings.business_name || settings.owner_name}${settings.tax_number ? `, Steuernummer ${settings.tax_number}` : ""}`,
    "",
    "einnahmen/   Rechnungen des Jahres als PDF und CSV (Stornos sind eigene Rechnungen), Nachweise zu den Verkäufen",
    "ausgaben/    Alle Ausgaben des Jahres als CSV, auch stornierte (Spalte Status), Summen je Kategorie, alle Belege",
    "vertraege/   Verträge, die im Jahr liefen, mit Dokumenten",
    "protokoll/   Vollständiges Änderungsprotokoll mit Hash-Kette (jeder Eintrag enthält die SHA-256 seines Vorgängers)",
    "pruefung.txt Ergebnis der Integritätsprüfung beim Erstellen dieses Exports",
    "pruefsummen.sha256  SHA-256 aller Dateien, prüfbar z. B. mit: sha256sum -c pruefsummen.sha256",
    "",
    "CSV: Semikolon, UTF-8 mit BOM, Beträge in Euro mit Komma.",
  ].join("\r\n"));
  files["pruefsummen.sha256"] = strToU8(Object.keys(files).sort().map((n) => `${sha256Sync(files[n])}  ${n}`).join("\n") + "\n");

  const zippable: Zippable = {};
  for (const [n, d] of Object.entries(files)) zippable[n] = [d, { level: /\.(pdf|jpe?g|png|heic)$/i.test(n) ? 0 : 6 }];
  return {
    file: new File([zipSync(zippable) as BlobPart], `Pruefer-Export_Teilewerk_${year}_${todayBerlin()}.zip`, { type: "application/zip" }),
    check,
  };
}
