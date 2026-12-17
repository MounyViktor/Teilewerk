import { useEffect, useState } from "react";
import { ensureArchive } from "./lib/archive";
import { isInstalled, isIos, requestPersistence } from "./lib/device";
import { ArchivePage } from "./pages/Archive";
import { InfoPage } from "./pages/Info";
import { AppProvider, useRoute } from "./ui";
import { ContractDetail, ContractsList, NewContract } from "./pages/Contracts";
import { ExpenseDetail, ExpensesList, NewExpense } from "./pages/Expenses";
import { FormsPage } from "./pages/Forms";
import { Home } from "./pages/Home";
import { More, SettingsPage } from "./pages/More";
import { InvoicesPage } from "./pages/Invoices";
import { NewPart, PartDetail, PartsList } from "./pages/Parts";
import { NewSale, SaleDetail, SalesList } from "./pages/Sales";

const TABS = [
  { to: "/", label: "Übersicht", icon: "⌂", match: (r: string) => r === "/" },
  { to: "/teile", label: "Lager", icon: "▦", match: (r: string) => r.startsWith("/teile") },
  { to: "/verkaeufe", label: "Verkäufe", icon: "⇄", match: (r: string) => r.startsWith("/verkaeufe") },
  { to: "/rechnungen", label: "Rechnungen", icon: "≣", match: (r: string) => r.startsWith("/rechnungen") },
  { to: "/info", label: "Info", icon: "ⓘ", match: (r: string) => r.startsWith("/info") || r.includes("von=info") },
  { to: "/mehr", label: "Mehr", icon: "⋯", match: (r: string) => !r.includes("von=info") && ["/mehr", "/einstellungen", "/vorlagen", "/vertraege", "/ausgaben", "/archiv"].some((p) => r.startsWith(p)) },
];

function Page({ route }: { route: string }) {
  const [path, query = ""] = route.split("?");
  const params = new URLSearchParams(query);
  const seg = path.split("/").filter(Boolean);
  const id = Number(seg[1]);
  if (path === "/") return <Home />;
  if (seg[0] === "teile") {
    if (!seg[1]) return <PartsList initialStatus={params.get("status") ?? "lager"} />;
    if (seg[1] === "neu") {
      const kind = params.get("art") === "roller" ? "roller" : "teil";
      return <NewPart key={kind} kind={kind} />;
    }
    if (Number.isInteger(id)) return <PartDetail key={id} id={id} />;
  }
  if (seg[0] === "verkaeufe") {
    if (!seg[1]) return <SalesList />;
    if (seg[1] === "neu") return <NewSale preselect={Number(params.get("teil")) || null} />;
    if (Number.isInteger(id)) return <SaleDetail key={id} id={id} />;
  }
  if (seg[0] === "rechnungen") return <InvoicesPage />;
  if (seg[0] === "ausgaben") {
    if (!seg[1]) return <ExpensesList />;
    if (seg[1] === "neu") {
      return <NewExpense prefill={params.get("vertrag") === "1" ? {
        category: "vertrag", supplier: params.get("bei") ?? "", description: params.get("was") ?? "",
      } : undefined} />;
    }
    if (Number.isInteger(id)) return <ExpenseDetail key={id} id={id} />;
  }
  if (seg[0] === "vertraege") {
    if (!seg[1]) return <ContractsList />;
    if (seg[1] === "neu") return <NewContract />;
    if (Number.isInteger(id)) return <ContractDetail key={id} id={id} />;
  }
  if (seg[0] === "einstellungen") return <SettingsPage from={params.get("von")} />;
  if (seg[0] === "info") return <InfoPage />;
  if (seg[0] === "vorlagen") return <FormsPage />;
  if (seg[0] === "archiv") return <ArchivePage />;
  if (seg[0] === "mehr") return <More />;
  return <p className="muted">Seite nicht gefunden.</p>;
}

/** Auf dem iPhone trennt iOS die Daten von Safari und Home-Bildschirm-App. Deshalb gleich zu Beginn darauf hinweisen. */
function InstallHint() {
  // Eingebettet in Budgetwerk (iframe) entscheidet die äußere App über den Hinweis.
  const [show] = useState(() => window.self === window.top && isIos() && !isInstalled());
  if (!show) return null;
  return (
    <div className="notice err">
      <strong>Noch nicht installiert.</strong> Tippe in Safari auf das Teilen-Symbol und dann auf „Zum Home-Bildschirm“.
      Öffne Teilewerk danach nur noch über das neue Icon: Was du hier in Safari erfasst, erscheint dort nicht.
    </div>
  );
}

/**
 * Beim Start einmal: Altbestand nachträglich versiegeln und Belege ohne Prüfsumme ergänzen (GoBD).
 * Läuft still im Hintergrund; ist schon alles erledigt, wird nur das Protokoll kurz gelesen.
 */
function useArchiveSetup() {
  useEffect(() => { ensureArchive().catch((e) => console.error("Archiv:", e)); }, []);
}

/**
 * Nur die Seiten, ohne eigene Navigation – so baut Budgetwerk Teilewerk ein.
 * `route` ist die interne Adresse (ohne Präfix), siehe setRouteBase in ui.tsx.
 */
export function TeilewerkContent({ route }: { route: string }) {
  useArchiveSetup();
  return (
    <AppProvider route={route}>
      <div className="tw">
        <Page route={route} />
      </div>
    </AppProvider>
  );
}

export { setRouteBase } from "./ui";

export function App() {
  const route = useRoute();
  useEffect(() => { void requestPersistence(); }, []);
  useArchiveSetup();
  return (
    <AppProvider route={route}>
      <main className="tw">
        <InstallHint />
        <Page route={route} />
      </main>
      <nav className="tabs" aria-label="Hauptnavigation">
        {TABS.map((t) => (
          <a key={t.to} href={`#${t.to}`} className={t.match(route) ? "active" : ""} aria-current={t.match(route) ? "page" : undefined}>
            <span className="ico" aria-hidden="true">{t.icon}</span>
            {t.label}
          </a>
        ))}
      </nav>
    </AppProvider>
  );
}
