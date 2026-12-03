import { NextResponse } from "next/server";
import { planningScope } from "@/lib/planning-auth";
import { isDatabaseConfigured } from "@/lib/mongodb";
import { badRequest, databaseUnavailable, serverError, unauthorized } from "@/lib/planning-api";
import { getSettings, settingsCollection } from "@/lib/planning-push";
import { DEFAULT_SETTINGS, type NotifySettings } from "@/lib/planning-notify";
import { isPlanningPerson } from "@/data/planning";

const KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof NotifySettings)[];

// GET /api/planning/settings?person=Alex - meldingsinstellingen.
export async function GET(request: Request) {
  const scope = await planningScope();
  if (!scope) return unauthorized();
  const person = new URL(request.url).searchParams.get("person");
  if (!isPlanningPerson(person)) return badRequest();
  if (!isDatabaseConfigured()) return databaseUnavailable();
  try {
    return NextResponse.json({ settings: await getSettings(person, scope) });
  } catch (error) {
    console.error("Instellingen ophalen mislukt:", error);
    return serverError("Ophalen uit de database mislukt. Probeer het opnieuw.");
  }
}

// PUT /api/planning/settings  Body: { person, notifyEmpty?, notifyNew?, notifyDayBefore?, notifyChanges? }
export async function PUT(request: Request) {
  const scope = await planningScope();
  if (!scope) return unauthorized();
  let body: Record<string, unknown> = {};
  try {
    body = ((await request.json()) ?? {}) as Record<string, unknown>;
  } catch {}
  const { person } = body;
  if (!isPlanningPerson(person)) return badRequest();
  const set: Partial<NotifySettings> = {};
  for (const key of KEYS) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== "boolean") return badRequest();
    set[key] = body[key] as boolean;
  }
  if (!isDatabaseConfigured()) return databaseUnavailable();
  try {
    await (await settingsCollection(scope)).updateOne(
      { person },
      { $set: { ...set, person, updatedAt: new Date() } },
      { upsert: true }
    );
    return NextResponse.json({ settings: await getSettings(person, scope) });
  } catch (error) {
    console.error("Instellingen opslaan mislukt:", error);
    return serverError("Opslaan in de database mislukt. Probeer het opnieuw.");
  }
}
