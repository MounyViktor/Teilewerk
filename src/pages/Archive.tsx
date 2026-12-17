import { useState } from "react";
import { buildAuditExport, checkReport, ensureArchive, verifyArchive, type ArchiveCheck } from "../lib/archive";
import { loadSettings } from "../lib/business";
import { all } from "../lib/db";
import { saveFile } from "../lib/device";
import { dateTime, todayBerlin } from "../lib/format";
import { verfahrensdokumentation } from "../lib/verfahren";
import type { Expense, Invoice } from "../lib/types";
import { CopyButton, Link, Notice, useAction, useApp, useData } from "../ui";

/** GoBD: Integritätsprüfung, Prüfer-Export und Verfahrensdokumentation an einer Stelle. */
export function ArchivePage() {
  const { show } = useApp();
  const { busy, run } = useAction();
  const [year, setYear] = useState(todayBerlin().slice(0, 4));
  const [file, setFile] = useState<File | null>(null);
  const { data, reload } = useData(async () => {
    await ensureArchive({ full: true });
    const [check, expenses, invoices] = await Promise.all([verifyArchive(), all<Expense>("expenses"), all<Invoice>("invoices")]);
    const years = [...new Set([todayBerlin().slice(0, 4), ...expenses.map((e) => e.date.slice(0, 4)), ...invoices.map((i) => i.issued_at.slice(0, 4))])].sort().reverse();
    return { check, years };
  });
  const c: ArchiveCheck | undefined = data?.check;

  return (
    <>
      <p className="back"><Link to="/mehr">‹ Mehr</Link></p>
      <h1>Archiv und Prüfung</h1>
      <Notice />
      <h2>Integritätsprüfung</h2>
      <div className="card">
        {!c ? <p className="muted">Wird geprüft …</p> : (
          <>
            <div className={`notice ${c.ok ? "ok" : "err"}`}>
              {c.ok
                ? <><strong>Alles in Ordnung.</strong> Protokoll, Belege und Rechnungs-PDFs sind unverändert.</>
                : <><strong>{c.problems.length} Problem(e) gefunden.</strong> Bitte klären, bevor du dich auf den Bestand verlässt.</>}
            </div>
            {c.problems.length > 0 && <ul className="small">{c.problems.map((p, i) => <li key={i}>{p}</li>)}</ul>}
            {c.warnings.length > 0 && <ul className="small muted">{c.warnings.map((p, i) => <li key={i}>{p}</li>)}</ul>}
            <div className="spread small"><span>Protokolleinträge</span><strong>{c.entries}</strong></div>
            <div className="spread small"><span>davon verkettet / Altbestand versiegelt</span><strong>{c.chained} / {c.sealed}</strong></div>
            <div className="spread small"><span>Belege und Dokumente</span><strong>{c.documents}</strong></div>
            <div className="spread small"><span>Rechnungen</span><strong>{c.invoices}</strong></div>
            <div className="spread small"><span>Geprüft</span><strong>{dateTime(c.checkedAt)}</strong></div>
            {c.lastHash && (
              <>
                <p className="hint">
                  Kontrollwert (Eintrag Nr. {c.lastId}): <code style={{ wordBreak: "break-all" }}>{c.lastHash}</code><br />
                  Notiere ihn ab und zu außerhalb der App, z. B. im Kalender. Damit lässt sich später auch zeigen, dass keine Einträge am Ende fehlen.
                </p>
                <div className="row">
                  <CopyButton text={c.lastHash} label="Kontrollwert kopieren" />
                  <button type="button" className="secondary small" disabled={busy} onClick={() => void run(async () => {
                    await saveFile(new File([checkReport(c)], `Pruefung_Teilewerk_${todayBerlin()}.txt`, { type: "text/plain" }));
                  })}>Prüfbericht speichern</button>
                </div>
              </>
            )}
          </>
        )}
        <button type="button" className="secondary wide" disabled={busy || !c} onClick={() => void run(async () => { reload(); })}>Erneut prüfen</button>
      </div>

      <h2>Prüfer-Export</h2>
      <div className="card">
        <p className="hint">
          Für Betriebsprüfung oder Steuerberater: Rechnungen, alle Ausgaben (auch stornierte), Belege, vollständiges Protokoll mit Hash-Kette,
          Prüfbericht, Verfahrensdokumentation und eine Prüfsummenliste über alle Dateien. Auch zum jährlichen Ablegen gedacht.
        </p>
        <div className="filters">
          <select value={year} onChange={(e) => { setYear(e.target.value); setFile(null); }} aria-label="Jahr">
            {(data?.years ?? [year]).map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        </div>
        {!file ? (
          <button type="button" className="secondary wide" disabled={busy} onClick={() => void run(async () => {
            const r = await buildAuditExport(Number(year));
            setFile(r.file);
            if (!r.check.ok) show({ fehler: "Export erstellt, aber die Integritätsprüfung hat Probleme gefunden (siehe pruefung.txt im Export)." });
            reload();
          })}>Export erstellen</button>
        ) : (
          <button type="button" className="wide" disabled={busy} onClick={() => void run(async () => {
            const r = await saveFile(file);
            if (r !== "cancelled") { setFile(null); show({ ok: `${file.name} weitergegeben.` }); }
          })}>Jetzt speichern ({(file.size / 1048576).toFixed(1)} MB)</button>
        )}
      </div>

      <h2>Verfahrensdokumentation</h2>
      <div className="card">
        <p className="hint">
          Beschreibt, wie du Belege erfasst, scannst, sicherst und prüfst. Mit deinen Daten vorausgefüllt; Stellen mit [bitte ergänzen] füllst du einmal aus
          und bewahrst die Fassung auf. Bei Änderungen am Ablauf eine neue Fassung anlegen.
        </p>
        <button type="button" className="secondary wide" disabled={busy} onClick={() => void run(async () => {
          const text = verfahrensdokumentation(await loadSettings());
          await saveFile(new File([text], `Verfahrensdokumentation_Teilewerk_${todayBerlin()}.md`, { type: "text/markdown" }));
        })}>Vorlage herunterladen</button>
      </div>
      <p className="onred small">Die App ist ein Hilfsmittel und ersetzt keine Steuerberatung. Kläre mit deinem Steuerberater, ob dir diese Art der Aufbewahrung reicht.</p>
    </>
  );
}
