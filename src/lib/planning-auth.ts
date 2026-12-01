import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies, headers } from "next/headers";
import { isPlanningPerson, type PlanningPerson } from "@/data/planning";

export const PLANNING_COOKIE = "planning_session";
// 30 dagen; daarna moet de code opnieuw ingevoerd worden.
export const PLANNING_COOKIE_MAX_AGE = 60 * 60 * 24 * 30;

function getPassword(): string | null {
  // Bewust geen fallback: zonder PLANNING_PASSWORD in de omgeving is de
  // pagina dicht (fail closed).
  return process.env.PLANNING_PASSWORD || null;
}

// Het sessietoken is een HMAC afgeleid van het wachtwoord. Wachtwoord
// wijzigen maakt dus meteen alle bestaande sessies ongeldig.
export function sessionToken(): string {
  const password = getPassword();
  if (!password) {
    throw new Error("PLANNING_PASSWORD ontbreekt in de omgeving.");
  }
  return createHmac("sha256", password)
    .update("planning-access-v1")
    .digest("hex");
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function verifyPassword(input: string): boolean {
  const password = getPassword();
  if (!password) return false;
  return safeEqual(input, password);
}

// Haalt het token uit "Authorization: Bearer <token>" (de app).
export function bearerToken(authorization: string | null): string | null {
  if (!authorization) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  return match ? match[1].trim() : null;
}

// Toegang via de cookie (site) of via een Bearer-token (RF Team-app). Beide
// gebruiken hetzelfde token, afgeleid van de teamcode.
export async function hasPlanningAccess(): Promise<boolean> {
  if (!getPassword()) return false;
  const expected = sessionToken();
  const headerStore = await headers();
  const bearer = bearerToken(headerStore.get("authorization"));
  if (bearer) return safeEqual(bearer, expected);
  const cookieStore = await cookies();
  const token = cookieStore.get(PLANNING_COOKIE)?.value;
  if (!token) return false;
  return safeEqual(token, expected);
}

// Wie de wijziging doet (header "X-Planning-Person"); zo sturen we geen
// melding naar degene die zelf iets aanmaakt of aanpast.
export async function planningActor(): Promise<PlanningPerson | null> {
  const value = (await headers()).get("x-planning-person");
  return isPlanningPerson(value) ? value : null;
}
