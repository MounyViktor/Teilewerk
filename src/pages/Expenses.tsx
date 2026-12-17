import { useState, type FormEvent } from "react";
import { all, get } from "../lib/db";
import { saveFile } from "../lib/device";
import { date, dateTime, euro, todayBerlin } from "../lib/format";
import { buildExpenseExport, createExpense, importExpenses, isActiveExpense, knownVehicles, parseExpenseImport, updateExpense, voidExpense, type ExpenseInput } from "../lib/records";
import { EXPENSE_CATEGORY_LABEL, type Expense, type ExpenseCategory, type Part } from "../lib/types";
import { Link, Notice, useAction, useApp, useData } from "../ui";
import { DocPicker, Documents, type PickedDoc } from "./Documents";

const CATEGORIES = Object.entries(EXPENSE_CATEGORY_LABEL) as [ExpenseCategory, string][];

export function ExpensesList() {
  const { show } = useApp();
  const { busy, run } = useAction();
  const [year, setYear] = useState(todayBerlin().slice(0, 4));
  const [category, setCategory] = useState("alle");
  const [vehicle, setVehicle] = useState("alle");
  const [exported, setExported] = useState<{ file: File; count: number; receipts: number } | null>(null);
  const { data, reload } = useData(() => all<Expense>("expenses"));
  const expenses = data ?? [];
  const years = [...new Set([todayBerlin().slice(0, 4), ...expenses.map((e) => e.date.slice(0, 4))])].sort().reverse();
  const ofYearAll = expenses.filter((e) => e.date.startsWith(year));
  const ofYear = ofYearAll.filter(isActiveExpense);
  const [showVoided, setShowVoided] = useState(false);
  const voidedCount = ofYearAll.length - ofYear.length;
  const vehiclesOfYear = [...new Set(ofYear.map((e) => e.vehicle?.trim()).filter((v): v is string => !!v))].sort((a, b) => a.localeCompare(b, "de"));
  const list = (showVoided ? ofYearAll : ofYear).filter((e) => category === "alle" || e.category === category)
    .filter((e) => vehicle === "alle" || (vehicle === "ohne" ? !e.vehicle?.trim() : e.vehicle?.trim() === vehicle))
    .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  const listSum = list.filter(isActiveExpense).reduce((a, e) => a + e.total_cents, 0);
  const sum = ofYear.reduce((a, e) => a + e.total_cents, 0);
  const perCategory = CATEGORIES
    .map(([k, label]) => ({ k, label, cents: ofYear.filter((e) => e.category === k).reduce((a, e) => a + e.total_cents, 0) }))
    .filter((c) => c.cents > 0);

  return (
    <>
      <p className="back"><Link to="/mehr">‹ Mehr</Link></p>
      <div className="spread">
        <h1>Ausgaben</h1>
        <Link className="btn" to="/ausgaben/neu">+ Ausgabe</Link>
      </div>
      <Notice />
      <div className="filters">
        <select value={year} onChange={(e) => { setYear(e.target.value); setExported(null); }} aria-label="Jahr">
          {years.map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
        <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Kategorie">
          <option value="alle">Alle Kategorien</option>
          {CATEGORIES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        {vehiclesOfYear.length > 0 && (
          <select value={vehicle} onChange={(e) => setVehicle(e.target.value)} aria-label="Wofür">
            <option value="alle">Alle Fahrzeuge</option>
            {vehiclesOfYear.map((v) => <option key={v} value={v}>{v}</option>)}
            <option value="ohne">Ohne Fahrzeug (allgemein)</option>
          </select>
        )}
      </div>
      <div className="card">
        <div className="muted">Ausgaben {year}</div>
        <div className="stat">{euro(sum)}</div>
        {perCategory.map((c) => (
          <div key={c.k} className="spread small"><span>{c.label}</span><strong>{euro(c.cents)}</strong></div>
        ))}
      </div>
      {voidedCount > 0 && (
        <label className="onred small" style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input type="checkbox" checked={showVoided} onChange={(e) => setShowVoided(e.target.checked)} />
          {voidedCount} stornierte Ausgabe(n) anzeigen (zählen nicht mit)
        </label>
      )}
      {data && list.length === 0 && <p className="onred">Keine Ausgaben gefunden. Tippe auf „+ Ausgabe“.</p>}
      {list.length > 0 && (category !== "alle" || vehicle !== "alle") && (
        <p className="onred small">{list.length} Ausgabe(n) in dieser Auswahl: <strong>{euro(listSum)}</strong></p>
      )}
      {list.length > 0 && (
        <div className="card list">
          {list.map((e) => (
            <Link key={e.id} to={`/ausgaben/${e.id}`} className="listrow">
              <span style={e.voided_at ? { opacity: 0.6 } : undefined}>
                <strong>{e.supplier}</strong>{e.voided_at && <> <span className="badge">storniert</span></>}
                <span className="muted small block">{date(e.date)} · {EXPENSE_CATEGORY_LABEL[e.category]}{e.vehicle && ` · für ${e.vehicle}`}{e.description && ` · ${e.description}`}</span>
              </span>
              <strong style={{ whiteSpace: "nowrap", textDecoration: e.voided_at ? "line-through" : undefined }}>{euro(e.total_cents)}</strong>
            </Link>
          ))}
        </div>
      )}
      <div className="card">
        <strong>Ausgaben {year} exportieren</strong>
        {!exported ? (
          <>
            <p className="hint">ZIP-Datei mit CSV-Liste für die EÜR und allen Belegen, zum Beispiel für Dropbox oder den Steuerberater.</p>
            <button type="button" className="secondary wide" disabled={busy || ofYear.length === 0}
              onClick={() => void run(async () => setExported(await buildExpenseExport(Number(year))))}>Export erstellen</button>
          </>
        ) : (
          <>
            <p className="hint">Bereit: {exported.count} Ausgabe(n), {exported.receipts} Beleg(e).</p>
            <button type="button" className="wide" disabled={busy} onClick={() => void run(async () => {
              const r = await saveFile(exported.file);
              if (r === "downloaded") show({ ok: `${exported.file.name} wurde heruntergeladen.` });
            })}>Jetzt speichern</button>
          </>
        )}
      </div>
      <div className="card">
        <strong>Bestehende Ausgaben importieren</strong>
        <p className="hint">Übernimmt Ausgaben samt Belegen aus einer Import-Datei. Schon vorhandene Einträge werden übersprungen.</p>
        <label className={`btn secondary${busy ? " disabled" : ""}`}>
          Import-ZIP auswählen
          <input type="file" accept=".zip,application/zip" hidden disabled={busy} onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            void run(async () => {
              const r = await importExpenses(parseExpenseImport(await f.arrayBuffer()));
              setExported(null);
              const text = `${r.imported} Ausgabe(n) importiert${r.skipped ? `, ${r.skipped} schon vorhanden und übersprungen` : ""}.`;
              if (r.imported) show({ ok: text }); else show({ fehler: text });
              reload();
            });
          }} />
        </label>
      </div>
    </>
  );
}

function readForm(e: FormEvent<HTMLFormElement>): ExpenseInput {
  const fd = new FormData(e.currentTarget);
  const s = (k: string) => String(fd.get(k) ?? "");
  return {
    date: s("date"), category: s("category") as ExpenseCategory, supplier: s("supplier"), description: s("description"), amount: s("amount"), note: s("note"),
    vehicle: s("vehicle"), reference: s("reference"), link: s("link"),
  };
}

export interface ExpensePrefill { category?: ExpenseCategory; supplier?: string; description?: string }

function ExpenseFields({ expense: x, prefill: p }: { expense?: Expense; prefill?: ExpensePrefill }) {
  const amount = x ? (x.total_cents / 100).toFixed(2).replace(".", ",") : "";
  const { data: vehicles } = useData(async () => knownVehicles(await all<Part>("parts"), await all<Expense>("expenses")));
  return (
    <>
      <div className="field"><label htmlFor="category">Kategorie *</label>
        <select id="category" name="category" defaultValue={x?.category ?? p?.category ?? "teile_gebraucht"}>
          {CATEGORIES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select></div>
      <div className="grid">
        <div className="field"><label htmlFor="amount">Betrag brutto (€) *</label>
          <input id="amount" name="amount" type="text" inputMode="decimal" required defaultValue={amount} placeholder="24,80" /></div>
        <div className="field"><label htmlFor="date">Datum *</label>
          <input id="date" name="date" type="date" required defaultValue={x?.date ?? todayBerlin()} /></div>
      </div>
      <div className="field"><label htmlFor="supplier">Gekauft bei *</label>
        <input id="supplier" name="supplier" type="text" required defaultValue={x?.supplier ?? p?.supplier} placeholder="z. B. OBI, Kleinanzeigen, roller.com" /></div>
      <div className="field"><label htmlFor="description">Was wurde gekauft?</label>
        <input id="description" name="description" type="text" defaultValue={x?.description ?? p?.description} placeholder="z. B. Vergaser Kymco Agility" /></div>
      <div className="field"><label htmlFor="vehicle">Wofür (Fahrzeug)</label>
        <input id="vehicle" name="vehicle" type="text" list="vehicle-list" defaultValue={x?.vehicle} placeholder="z. B. Yamaha Neos, leer = allgemein" />
        <datalist id="vehicle-list">{vehicles?.map((v) => <option key={v} value={v} />)}</datalist></div>
      <div className="grid">
        <div className="field"><label htmlFor="reference">Rechnungs- / Bestellnr.</label>
          <input id="reference" name="reference" type="text" defaultValue={x?.reference} placeholder="z. B. 3400912217" /></div>
        <div className="field"><label htmlFor="link">Link zur Rechnung</label>
          <input id="link" name="link" type="url" inputMode="url" defaultValue={x?.link} placeholder="https://…" /></div>
      </div>
      <div className="field"><label htmlFor="note">Notiz</label>
        <textarea id="note" name="note" defaultValue={x?.note} /></div>
    </>
  );
}

export function NewExpense({ prefill }: { prefill?: ExpensePrefill }) {
  const { go } = useApp();
  const { busy, run } = useAction();
  const [docs, setDocs] = useState<PickedDoc[]>([]);
  const [processing, setProcessing] = useState(false);
  return (
    <>
      <p className="back"><Link to="/ausgaben">‹ Ausgaben</Link></p>
      <h1>Neue Ausgabe</h1>
      <Notice />
      <form className="card" onSubmit={(e) => {
        e.preventDefault();
        if (processing) return;
        const input = readForm(e);
        void run(async () => {
          const id = await createExpense(input, docs);
          go(`/ausgaben/${id}`, { ok: docs.length ? `Ausgabe mit ${docs.length} Beleg(en) gespeichert.` : "Ausgabe gespeichert. Der Beleg fehlt noch." });
        });
      }}>
        <label>Beleg</label>
        <DocPicker docs={docs} onChange={setDocs} onWorking={setProcessing} cameraLabel="Beleg fotografieren" />
        <ExpenseFields prefill={prefill} />
        <button type="submit" className="wide" disabled={busy || processing}>{processing ? "Beleg wird verarbeitet …" : "Speichern"}</button>
      </form>
    </>
  );
}

export function ExpenseDetail({ id }: { id: number }) {
  const { show } = useApp();
  const { busy, run } = useAction();
  const { data, reload } = useData(async () => ({ expense: await get<Expense>("expenses", id), parts: await all<Part>("parts") }), [id]);
  if (!data) return null;
  const x = data.expense;
  if (!x) return <><h1>Nicht gefunden</h1><Link className="onred" to="/ausgaben">Zurück zur Liste</Link></>;
  return (
    <>
      <p className="back"><Link to="/ausgaben">‹ Ausgaben</Link></p>
      <h1>{x.supplier}</h1>
      <Notice />
      {x.voided_at && (
        <div className="notice warn">
          <strong>Storniert</strong> am {dateTime(x.voided_at)}{x.void_reason && <>: {x.void_reason}</>}.
          Die Ausgabe bleibt mit ihren Belegen gespeichert, zählt aber nicht mehr mit.
        </div>
      )}
      <div className="card">
        <div className="stat" style={x.voided_at ? { textDecoration: "line-through" } : undefined}>{euro(x.total_cents)}</div>
        <div className="muted">{EXPENSE_CATEGORY_LABEL[x.category]} · {date(x.date)}</div>
        {x.description && <p>{x.description}</p>}
        <ExpenseReferences expense={x} parts={data.parts} />
        {x.note && <p className="muted small" style={{ whiteSpace: "pre-wrap" }}>{x.note}</p>}
      </div>
      <h2>Belege</h2>
      <Documents owner={`expense:${x.id}`} hint="Foto vom Kassenbon oder Rechnung als PDF. Belege müssen aufbewahrt werden und lassen sich nach dem Speichern nicht mehr löschen, nur ergänzen." />
      {!x.voided_at && (
        <>
          <h2>Bearbeiten</h2>
          <form className="card" key={x.updated_at} onSubmit={(e) => {
            e.preventDefault();
            const input = readForm(e);
            void run(async () => { await updateExpense(x.id, input); show({ ok: "Gespeichert. Der vorherige Stand bleibt im Protokoll erhalten." }); reload(); });
          }}>
            <ExpenseFields expense={x} />
            <button type="submit" className="wide" disabled={busy}>Speichern</button>
          </form>
          <button type="button" className="danger onred-danger wide" disabled={busy} onClick={() => {
            const reason = window.prompt("Ausgabe stornieren? Sie bleibt mit ihren Belegen gespeichert, zählt aber nicht mehr mit.\n\nGrund (z. B. „doppelt erfasst“):");
            if (reason === null) return;
            void run(async () => { await voidExpense(x.id, reason); show({ ok: "Ausgabe storniert." }); reload(); });
          }}>Ausgabe stornieren</button>
        </>
      )}
    </>
  );
}

/** Verweise einer Ausgabe: wofür sie war, Belegnummer und Link zur Rechnung. */
function ExpenseReferences({ expense: x, parts }: { expense: Expense; parts: Part[] }) {
  if (!x.vehicle && !x.reference && !x.link) return null;
  const roller = x.vehicle ? parts.find((p) => p.kind === "roller" && p.title.trim().toLowerCase() === x.vehicle!.trim().toLowerCase()) : undefined;
  return (
    <div className="refs small">
      {x.vehicle && (
        <div className="spread"><span className="muted">Wofür</span>
          {roller ? <Link to={`/teile/${roller.id}`}>{x.vehicle}</Link> : <strong>{x.vehicle}</strong>}</div>
      )}
      {x.reference && <div className="spread"><span className="muted">Rechnungs- / Bestellnr.</span><strong>{x.reference}</strong></div>}
      {x.link && (
        <a className="btn secondary wide" href={x.link} target="_blank" rel="noopener noreferrer" style={{ marginTop: 8 }}>Rechnung öffnen ↗</a>
      )}
    </div>
  );
}
