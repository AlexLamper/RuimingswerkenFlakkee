import { NextResponse } from "next/server";
import { planningScope } from "@/lib/planning-auth";
import { isDatabaseConfigured } from "@/lib/mongodb";
import { badRequest, databaseUnavailable, serverError, unauthorized } from "@/lib/planning-api";
import { devicesCollection } from "@/lib/planning-push";
import { isPlanningPerson } from "@/data/planning";

async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    return ((await request.json()) ?? {}) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function validToken(value: unknown): value is string {
  return typeof value === "string" && value.length >= 20 && value.length <= 4096;
}

// POST /api/planning/push/register
// Body: { person, token, platform: "ios" | "android" }
// Meerdere toestellen per persoon mogen; een token hoort altijd bij één persoon.
export async function POST(request: Request) {
  const scope = await planningScope();
  if (!scope) return unauthorized();
  const { person, token, platform } = await readBody(request);
  if (!isPlanningPerson(person) || !validToken(token) || (platform !== "ios" && platform !== "android")) {
    return badRequest();
  }
  if (!isDatabaseConfigured()) return databaseUnavailable();
  try {
    await (await devicesCollection(scope)).updateOne(
      { token },
      { $set: { person, token, platform, updatedAt: new Date() } },
      { upsert: true }
    );
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("Push-token opslaan mislukt:", error);
    return serverError("Opslaan in de database mislukt. Probeer het opnieuw.");
  }
}

// DELETE /api/planning/push/register  Body: { token }
// Bij uitloggen of wisselen van persoon.
export async function DELETE(request: Request) {
  const scope = await planningScope();
  if (!scope) return unauthorized();
  const { token } = await readBody(request);
  if (!validToken(token)) return badRequest();
  if (!isDatabaseConfigured()) return databaseUnavailable();
  try {
    await (await devicesCollection(scope)).deleteMany({ token });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("Push-token verwijderen mislukt:", error);
    return serverError("Verwijderen uit de database mislukt. Probeer het opnieuw.");
  }
}
