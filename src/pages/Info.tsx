import { useState } from "react";
import { loadSettings, saveSettings } from "../lib/business";
import { date } from "../lib/format";
import type { InfoEntry, Settings } from "../lib/types";
import { CopyButton, Link, Notice, useAction, useApp, useData } from "../ui";

interface Row { label: string; value: string; copy?: string; multiline?: boolean }

const compact = (v: string) => v.replace(/\s+/g, "");
const iban = (v: string) => compact(v).toUpperCase().replace(/(.{4})/g, "$1 ").trim();

function sections(s: Settings): { title: string; rows: Row[] }[] {
  const name = s.business_name || s.owner_name;
  const address = [name, s.business_name && s.owner_name && s.business_name !== s.owner_name ? `Inh. ${s.owner_name}` : "", s.street, `${s.zip} ${s.city}`.trim()]
    .filter(Boolean).join("\n");
  return [
    {
      title: "Betrieb",
      rows: [
        { label: "Firmenname", value: s.business_name },
        { label: "Inhaber", value: s.owner_name },
        { label: "Anschrift", value: address, multiline: true },
        { label: "Straße", value: s.street },
        { label: "PLZ Ort", value: `${s.zip} ${s.city}`.trim() },
        { label: "Telefon", value: s.phone ?? "", copy: compact(s.phone ?? "") },
        { label: "E-Mail", value: s.email },
        { label: "Website", value: s.website ?? "" },
      ],
    },
    {
      title: "Steuer",
      rows: [
        { label: "Steuernummer", value: s.tax_number },
        { label: "Finanzamt", value: s.tax_office ?? "" },
        { label: "Umsatzsteuer", value: s.vat_status ?? "" },
        { label: "USt-IdNr.", value: s.vat_id ?? "", copy: compact(s.vat_id ?? "") },
        { label: "W-IdNr.", value: s.econ_id ?? "", copy: compact(s.econ_id ?? "") },
        { label: "Steuer-ID (persönlich)", value: s.tax_id ?? "", copy: compact(s.tax_id ?? "") },
      ],
    },
    {
      title: "Gewerbe",
      rows: [
        { label: "Gewerbe angemeldet seit", value: s.business_start ? date(s.business_start) : "" },
        { label: "Gewerbeamt", value: s.trade_office ?? "" },
        { label: "Aktenzeichen", value: s.trade_ref ?? "" },
        { label: "LUCID-Nummer", value: s.lucid_number },
      ],
    },
    {
      title: "Bank und Zahlung",
      rows: [
        { label: "Kontoinhaber", value: s.owner_name },
        { label: "IBAN", value: s.iban ? iban(s.iban) : "", copy: compact(s.iban).toUpperCase() },
        { label: "BIC", value: s.bic ?? "" },
        { label: "Bank", value: s.bank_name },
        { label: "PayPal", value: s.paypal ?? "" },
      ],
    },
  ];
}

function InfoRow({ r }: { r: Row }) {
  return (
    <div className="listrow invrow">
      <span style={{ minWidth: 0 }}>
        <span className="muted small block">{r.label}</span>
        {r.value
          ? <strong style={{ whiteSpace: r.multiline ? "pre-line" : undefined, overflowWrap: "anywhere", userSelect: "all" }}>{r.value}</strong>
          : <span className="muted">– nicht eingetragen</span>}
      </span>
      {r.value && <CopyButton text={r.copy || r.value} label="Kopieren" />}
    </div>
  );
}

/** Wichtige Angaben des Betriebs an einer Stelle, jeweils mit einem Tipp kopierbar. */
export function InfoPage() {
  const { show } = useApp();
  const { busy, run } = useAction();
  const { data: s, reload } = useData(loadSettings);
  const [draft, setDraft] = useState<InfoEntry>({ label: "", value: "" });
  if (!s) return null;
  const groups = sections(s);
  const extra = s.info_extra ?? [];
  const allText = [
    ...groups.map((g) => [`${g.title}:`, ...g.rows.filter((r) => r.value).map((r) => (r.multiline ? `${r.label}:\n${r.value}` : `${r.label}: ${r.value}`))].join("\n")),
    ...(extra.length ? [["Weitere:", ...extra.map((e) => `${e.label}: ${e.value}`)].join("\n")] : []),
  ].join("\n\n");
  const saveExtra = (list: InfoEntry[], ok: string) => void run(async () => {
    await saveSettings({ ...(await loadSettings()), info_extra: list });
    show({ ok });
    reload();
  });

  return (
    <>
      <div className="spread">
        <h1>Info</h1>
        <Link className="btn secondary" to="/einstellungen?von=info">Bearbeiten</Link>
      </div>
      <Notice />
      <p className="onred small">Zum schnellen Kopieren, z. B. für Formulare, Shops oder das Finanzamt. Die Angaben bleiben auf diesem Gerät und in deiner Sicherung.</p>
      {groups.map((g) => (
        <div key={g.title}>
          <h2>{g.title}</h2>
          <div className="card list">{g.rows.map((r) => <InfoRow key={r.label} r={r} />)}</div>
        </div>
      ))}

      <h2>Weitere Einträge</h2>
      <div className="card list">
        {extra.length === 0 && <p className="muted">Zum Beispiel Kundennummern, Zugänge oder Ansprechpartner.</p>}
        {extra.map((e, i) => (
          <div key={i} className="listrow invrow">
            <span style={{ minWidth: 0 }}>
              <span className="muted small block">{e.label}</span>
              <strong style={{ overflowWrap: "anywhere", whiteSpace: "pre-line" }}>{e.value}</strong>
            </span>
            <span className="row" style={{ flexWrap: "nowrap", gap: 4 }}>
              <CopyButton text={e.value} label="Kopieren" />
              <button type="button" className="danger small" aria-label={`${e.label} entfernen`} disabled={busy} onClick={() => {
                if (!window.confirm(`„${e.label}“ entfernen?`)) return;
                saveExtra(extra.filter((_, n) => n !== i), "Eintrag entfernt.");
              }}>✕</button>
            </span>
          </div>
        ))}
        <form onSubmit={(ev) => {
          ev.preventDefault();
          const label = draft.label.trim();
          const value = draft.value.trim();
          if (!label || !value) { show({ fehler: "Bitte Bezeichnung und Wert angeben." }); return; }
          saveExtra([...extra, { label, value }], `„${label}“ gespeichert.`);
          setDraft({ label: "", value: "" });
        }} style={{ marginTop: 8 }}>
          <div className="grid">
            <div className="field"><label htmlFor="info-label">Bezeichnung</label>
              <input id="info-label" type="text" value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} placeholder="z. B. Kundennr. roller.com" /></div>
            <div className="field"><label htmlFor="info-value">Wert</label>
              <input id="info-value" type="text" value={draft.value} onChange={(e) => setDraft({ ...draft, value: e.target.value })} placeholder="z. B. 123456" /></div>
          </div>
          <button type="submit" className="secondary wide" disabled={busy}>Eintrag hinzufügen</button>
        </form>
      </div>

      <div className="card">
        <CopyButton text={allText} label="Alle Angaben als Text kopieren" />
      </div>
    </>
  );
}
