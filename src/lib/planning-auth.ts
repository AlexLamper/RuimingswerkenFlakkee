import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies, headers } from "next/headers";
import { isPlanningPerson, type PlanningPerson } from "@/data/planning";

export const PLANNING_COOKIE = "planning_session";
// 30 dagen; daarna moet de code opnieuw ingevoerd worden.
export const PLANNING_COOKIE_MAX_AGE = 60 * 60 * 24 * 30;

// "team" = de echte planning. "demo" = een los oefenaccount met verzonnen
// gegevens, in een eigen database. Bedoeld voor App Review van Apple en
// Google: die kunnen zo de app volledig gebruiken zonder de echte klant- en
// teamgegevens te zien of aan te passen.
export type PlanningScope = "team" | "demo";

function getPassword(): string | null {
  // Bewust geen fallback: zonder PLANNING_PASSWORD in de omgeving is de
  // pagina dicht (fail closed).
  return process.env.PLANNING_PASSWORD || null;
}

function getDemoPassword(): string | null {
  const demo = process.env.PLANNING_DEMO_PASSWORD || null;
  if (!demo) return null;
  // Een demo-code die gelijk is aan de teamcode zou de demo onbedoeld de
  // echte planning geven. Dan liever geen demo.
  if (demo === getPassword()) return null;
  return demo;
}

export function isDemoConfigured(): boolean {
  return getDemoPassword() !== null;
}

// Het sessietoken is een HMAC afgeleid van het wachtwoord. Wachtwoord
// wijzigen maakt dus meteen alle bestaande sessies ongeldig. De demo heeft
// een eigen bericht, zodat een demo-token nooit als teamtoken geldt.
export function sessionToken(scope: PlanningScope = "team"): string {
  const password = scope === "demo" ? getDemoPassword() : getPassword();
  if (!password) {
    throw new Error(
      scope === "demo"
        ? "PLANNING_DEMO_PASSWORD ontbreekt in de omgeving."
        : "PLANNING_PASSWORD ontbreekt in de omgeving."
    );
  }
  return createHmac("sha256", password)
    .update(scope === "demo" ? "planning-demo-v1" : "planning-access-v1")
    .digest("hex");
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

// Welke code is ingevuld: de teamcode, de demo-code, of geen van beide.
export function verifyLogin(input: string): PlanningScope | null {
  const password = getPassword();
  if (password && safeEqual(input, password)) return "team";
  const demo = getDemoPassword();
  if (demo && safeEqual(input, demo)) return "demo";
  return null;
}

export function verifyPassword(input: string): boolean {
  return verifyLogin(input) === "team";
}

// Haalt het token uit "Authorization: Bearer <token>" (de app).
export function bearerToken(authorization: string | null): string | null {
  if (!authorization) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  return match ? match[1].trim() : null;
}

// Bij welke omgeving hoort dit verzoek: de echte planning, de demo, of geen
// toegang. Toegang via de cookie (site) of via een Bearer-token (RF
// Team-app). Beide gebruiken hetzelfde token, afgeleid van de code.
export async function planningScope(): Promise<PlanningScope | null> {
  const scopes: PlanningScope[] = getDemoPassword() ? ["team", "demo"] : ["team"];

  const headerStore = await headers();
  const bearer = bearerToken(headerStore.get("authorization"));
  if (bearer) {
    for (const scope of scopes) {
      if (scope === "team" && !getPassword()) continue;
      if (safeEqual(bearer, sessionToken(scope))) return scope;
    }
    return null;
  }

  const cookieStore = await cookies();
  const token = cookieStore.get(PLANNING_COOKIE)?.value;
  if (!token) return null;
  for (const scope of scopes) {
    if (scope === "team" && !getPassword()) continue;
    if (safeEqual(token, sessionToken(scope))) return scope;
  }
  return null;
}

export async function hasPlanningAccess(): Promise<boolean> {
  return (await planningScope()) !== null;
}

// Wie de wijziging doet (header "X-Planning-Person"); zo sturen we geen
// melding naar degene die zelf iets aanmaakt of aanpast.
export async function planningActor(): Promise<PlanningPerson | null> {
  const value = (await headers()).get("x-planning-person");
  return isPlanningPerson(value) ? value : null;
}
