"use client";

import { useCallback, useEffect, useState } from "react";
import { Apple, Download, Loader2, Smartphone } from "lucide-react";
import { PlanningLogin } from "./PlanningLogin";

type GateState = "loading" | "in" | "out";

// De iPhone-app staat niet in de App Store (Apple: app voor één bedrijf),
// maar wordt via TestFlight verspreid. Dit is de openbare link van de
// TestFlight-groep "Team" (zie .github/workflows/testflight-team.yml in de app-repo).
const TESTFLIGHT_LINK = "https://testflight.apple.com/join/bknkAHM9";
const TESTFLIGHT_STORE = "https://apps.apple.com/app/testflight/id899247664";

export function AppDownload() {
  const [state, setState] = useState<GateState>("loading");

  const check = useCallback(async () => {
    try {
      const res = await fetch("/api/planning/session", { cache: "no-store" });
      const data = (await res.json().catch(() => null)) as { loggedIn?: boolean } | null;
      setState(data?.loggedIn ? "in" : "out");
    } catch {
      setState("out");
    }
  }, []);

  useEffect(() => {
    void check();
  }, [check]);

  if (state === "loading") {
    return (
      <div className="flex items-center justify-center gap-2 rounded-2xl border border-steel-200 bg-white px-4 py-16 text-sm text-steel-500 shadow-card">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        Laden…
      </div>
    );
  }
  if (state === "out") return <PlanningLogin onSuccess={() => setState("in")} />;

  return (
    <div className="mx-auto grid max-w-3xl gap-5 sm:grid-cols-2">
      <div className="rounded-2xl border border-steel-200 bg-white p-6 shadow-card">
        <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-full bg-navy-50 text-navy-700">
          <Smartphone className="h-5 w-5" aria-hidden />
        </div>
        <h2 className="text-lg font-bold text-navy-900">Android</h2>
        <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-sm leading-relaxed text-steel-600">
          <li>Open deze pagina op je Android-telefoon.</li>
          <li>Tik op de knop hieronder en open het bestand.</li>
          <li>Vraagt je telefoon om toestemming voor &quot;onbekende apps&quot;? Sta het toe voor je browser.</li>
          <li>Open de app Ruimingswerken Flakkee, kies je naam en vul de teamcode in.</li>
        </ol>
        <a
          href="/app/rf-team.apk"
          className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-navy-800 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-navy-700"
        >
          <Download className="h-4 w-4" aria-hidden />
          Download de app (Android)
        </a>
        <p className="mt-3 text-xs text-steel-500">
          Een nieuwe versie installeer je op dezelfde manier, je gegevens blijven staan.
        </p>
      </div>
      <div className="rounded-2xl border border-steel-200 bg-white p-6 shadow-card">
        <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-full bg-navy-50 text-navy-700">
          <Apple className="h-5 w-5" aria-hidden />
        </div>
        <h2 className="text-lg font-bold text-navy-900">iPhone</h2>
        <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-sm leading-relaxed text-steel-600">
          <li>Open deze pagina op je iPhone.</li>
          <li>
            Installeer eerst de gratis app{" "}
            <a href={TESTFLIGHT_STORE} className="font-semibold text-navy-800 underline">
              TestFlight
            </a>{" "}
            van Apple.
          </li>
          <li>Tik op de knop hieronder en kies &quot;Accepteer&quot; en daarna &quot;Installeer&quot;.</li>
          <li>Open de app Ruimingswerken Flakkee, kies je naam en vul de teamcode in.</li>
        </ol>
        <a
          href={TESTFLIGHT_LINK}
          className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-navy-800 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-navy-700"
        >
          <Apple className="h-4 w-4" aria-hidden />
          Installeer de app (iPhone)
        </a>
        <p className="mt-3 text-xs text-steel-500">
          Nieuwe versies krijg je vanzelf via TestFlight. Zegt de link &quot;Deze bèta accepteert geen
          nieuwe testers&quot;? Dan keurt Apple de nieuwste versie nog goed; probeer het later opnieuw.
        </p>
      </div>
    </div>
  );
}
