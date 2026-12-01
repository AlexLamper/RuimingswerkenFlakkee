import { NextResponse } from "next/server";
import { hasPlanningAccess } from "@/lib/planning-auth";

// Download van de Android-app (RF Team). Alleen met de teamcode: zonder
// sessie terug naar /app, waar je de code invult. De APK staat als release
// in de (private) app-repo; we sturen door naar een kortlevende,
// ondertekende download-URL van GitHub.
export const dynamic = "force-dynamic";

const REPO = process.env.RF_APP_REPO || "AlexLamper/RuimingswerkenFlakkee-app";

type Asset = { name: string; url: string };

export async function GET(request: Request) {
  if (!(await hasPlanningAccess())) {
    return NextResponse.redirect(new URL("/app", request.url));
  }
  const token = process.env.RF_APP_RELEASES_TOKEN;
  if (!token) {
    return NextResponse.json({ error: "Download is nog niet ingesteld." }, { status: 503 });
  }
  const gh = {
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "rf-team-download",
  };
  const latest = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { ...gh, Accept: "application/vnd.github+json" },
    cache: "no-store",
  });
  if (!latest.ok) {
    return NextResponse.json({ error: "Nog geen Android-versie beschikbaar." }, { status: 404 });
  }
  const release = (await latest.json()) as { assets?: Asset[] };
  const asset = release.assets?.find((a) => a.name.endsWith(".apk"));
  if (!asset) {
    return NextResponse.json({ error: "Nog geen Android-versie beschikbaar." }, { status: 404 });
  }
  const file = await fetch(asset.url, {
    headers: { ...gh, Accept: "application/octet-stream" },
    redirect: "manual",
    cache: "no-store",
  });
  const location = file.headers.get("location");
  if (!location) {
    return NextResponse.json({ error: "Download mislukt. Probeer het later opnieuw." }, { status: 502 });
  }
  const res = NextResponse.redirect(location, 302);
  res.headers.set("Cache-Control", "no-store");
  return res;
}
