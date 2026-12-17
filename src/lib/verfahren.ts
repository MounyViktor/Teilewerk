// Vorlage für die Verfahrensdokumentation (GoBD Rz. 151 ff.), mit den Daten aus den Einstellungen vorausgefüllt.
// Was nur der Unternehmer selbst wissen kann, ist mit [bitte ergänzen] markiert.
import { dateTime } from "./format";
import type { Settings } from "./types";

export function verfahrensdokumentation(s: Settings): string {
  const who = s.owner_name || "[Name bitte ergänzen]";
  const firm = s.business_name || who;
  const addr = [s.street, [s.zip, s.city].filter(Boolean).join(" ")].filter(Boolean).join(", ") || "[Anschrift bitte ergänzen]";
  return `# Verfahrensdokumentation – Belegablage und Aufzeichnungen mit Teilewerk

Stand: ${dateTime(new Date())} · Version 1

Unternehmen: ${firm}
Inhaber: ${who}
Anschrift: ${addr}
Steuernummer: ${s.tax_number || "[bitte ergänzen]"}

Diese Dokumentation beschreibt, wie Einnahmen, Ausgaben und Belege erfasst, aufbewahrt und vor Veränderung geschützt werden.
Sie wird bei jeder wesentlichen Änderung des Ablaufs angepasst; ältere Fassungen werden aufbewahrt.

## 1. Allgemeine Beschreibung

- Tätigkeit: Ankauf, Instandsetzung und Verkauf gebrauchter Roller und Rollerteile.
- Umsatzsteuer: Kleinunternehmer nach § 19 UStG. Rechnungen ohne Umsatzsteuer, mit Hinweis auf § 19 UStG. Kein Vorsteuerabzug, Ausgaben werden brutto erfasst.
- Gewinnermittlung: Einnahmenüberschussrechnung (§ 4 Abs. 3 EStG).
- Zuständig für Erfassung, Ablage und Kontrolle: ${who} (allein, keine weiteren Mitarbeiter).
- Eingesetztes System: Teilewerk (Web-App, offline auf iPhone und PC; als Bereich in Budgetwerk eingebunden).
  Quellcode: github.com/MounyViktor/Teilewerk. Jede Programmänderung ist dort mit Datum versioniert.

## 2. Anwenderdokumentation (Ablauf)

### 2.1 Ausgaben und Belege
1. Jede betriebliche Ausgabe wird zeitnah, spätestens [bitte ergänzen, z. B. innerhalb von 10 Tagen], unter „Ausgaben“ erfasst:
   Datum, Kategorie, Lieferant, Beschreibung, Betrag brutto, ggf. Rechnungs-/Bestellnummer und Fahrzeug.
2. Der Beleg wird direkt an die Ausgabe gehängt: Papierbeleg per Kamera fotografiert, digitaler Beleg als PDF.
3. Elektronisch erhaltene Rechnungen (PDF, E-Rechnung) werden im Originalformat abgelegt. Bei XRechnung/ZUGFeRD
   wird zusätzlich die Originaldatei aufbewahrt: [bitte ergänzen, wo, z. B. im E-Mail-Postfach / Ordner].
4. Korrekturen: Angaben einer Ausgabe können geändert werden; der vorherige Stand bleibt im Protokoll vollständig erhalten.
   Falsch erfasste Ausgaben werden nicht gelöscht, sondern mit Grund storniert. Belege lassen sich weder löschen noch ersetzen,
   nur ergänzen.

### 2.2 Ersetzendes Scannen von Papierbelegen
1. Der Papierbeleg wird vollständig fotografiert (alle Seiten, Rückseite wenn beschriftet); Vermerke vorher anbringen.
2. Direkt nach der Aufnahme wird geprüft, ob das Bild vollständig und gut lesbar ist. Sonst neu aufnehmen.
3. Thermopapier (Kassenzettel) wird sofort erfasst.
4. Der Papierbeleg wird vernichtet: [bitte ergänzen – z. B. „nicht vor der nächsten erfolgreichen Sicherung und
   Integritätsprüfung“ oder „Papier wird zusätzlich je Jahr in einem Ordner aufbewahrt“].
5. Nicht vernichtet werden Unterlagen mit besonderem Beweiswert (z. B. notarielle Urkunden, Fahrzeugbriefe).

### 2.3 Einnahmen und Rechnungen
1. Verkäufe werden unter „Verkäufe“ erfasst; die Rechnung erzeugt die App mit fortlaufender Nummer (Format VS + Jahr + Monat + laufende Nummer).
2. Eine erzeugte Rechnung ist unveränderbar. Korrektur nur durch Stornorechnung mit eigener Nummer.
3. Außerhalb der App erstellte Rechnungen werden als PDF importiert und dabei unverändert übernommen.
4. Zahlungseingänge: [bitte ergänzen, z. B. „Abgleich mit dem Kontoauszug monatlich“].

## 3. Technische Systemdokumentation

- Speicherung: Datenbank im Browser des Geräts (IndexedDB). Jeder Schreibzugriff läuft über eine zentrale Programmstelle.
- Rechnungen und Protokoll: können nur ergänzt, nicht geändert oder gelöscht werden.
- Prüfsummen: Jede Rechnung und jeder Beleg erhält beim Speichern eine SHA-256-Prüfsumme. Der Inhalt eines gespeicherten
  Belegs kann nicht ersetzt werden.
- Änderungsprotokoll als Hash-Kette: Jeder Eintrag (Zeitpunkt, Aktion, Bezug, Details mit vorherigem und neuem Stand)
  enthält die Prüfsumme seines Vorgängers. Wird ein Eintrag verändert, gelöscht oder eingeschoben, bricht die Kette.
- Altbestand: Einträge und Belege aus der Zeit vor Einführung der Prüfsummen wurden beim ersten Start der neuen Version
  durch den Eintrag „archiv_eingerichtet“ mit Prüfsummen festgehalten (versiegelt). Für die Zeit davor belegt das,
  dass der Bestand seit diesem Zeitpunkt unverändert ist, nicht aber, dass er vorher unverändert war.
- Integritätsprüfung (Mehr → Archiv und Prüfung): rechnet Kette, Belege und Rechnungs-PDFs nach und meldet Abweichungen,
  fehlende Belege und gelöschte Ausgaben.
- Grenzen: Der Schutz wirkt innerhalb der App. Wer die App-Daten löscht oder die Datenbank mit Entwicklerwerkzeugen bearbeitet,
  umgeht die Sperren; die Hash-Kette, die Sicherungen außerhalb des Geräts und der notierte Kontrollwert machen solche
  Eingriffe aber erkennbar.

## 4. Betriebsdokumentation (Sicherung und Aufbewahrung)

- Abgleich und Sicherung: Der vollständige Stand wird automatisch als ZIP-Datei in den Dropbox-App-Ordner übertragen
  (budgetwerk-teilewerk.zip) und zusätzlich [bitte ergänzen, z. B. „monatlich manuell in iCloud Drive“] gesichert.
- Jede Sicherung enthält alle Rechnungs-PDFs, Belege, CSV-Listen und das Protokoll und ist ohne die App lesbar.
- Aufbewahrungsfristen: Rechnungen und Buchungsbelege 8 Jahre, Aufzeichnungen (EÜR, Protokoll) 10 Jahre,
  jeweils ab Ende des Kalenderjahres (§ 147 AO, § 14b UStG).
- Lesbarkeit über die gesamte Frist: Belege liegen als PDF bzw. JPEG vor; vor einem Geräte- oder App-Wechsel wird ein
  Prüfer-Export je Jahr erstellt und aufbewahrt.
- Datenzugriff der Finanzverwaltung: Mehr → Archiv und Prüfung → Prüfer-Export. Enthält Einnahmen, Ausgaben (auch stornierte),
  Belege, Protokoll und eine Prüfsummenliste aller Dateien.

## 5. Internes Kontrollsystem

- Integritätsprüfung mindestens [bitte ergänzen, z. B. monatlich] und vor jeder Abgabe der Steuererklärung.
- Den Kontrollwert (SHA-256 des letzten Protokolleintrags) nach der Prüfung notieren: [bitte ergänzen, wo, z. B. im Kalender].
- Vor Abgabe der EÜR: Ausgaben-Export und Rechnungsliste gegen Kontoauszüge abgleichen.
- Probleme aus der Prüfung werden sofort geklärt und hier mit Datum vermerkt.

## 6. Änderungen an dieser Dokumentation

| Datum | Änderung |
|---|---|
| ${dateTime(new Date()).slice(0, 10)} | Erste Fassung, erstellt mit Teilewerk |
`;
}
