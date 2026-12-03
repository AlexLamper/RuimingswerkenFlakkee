import { NextResponse } from "next/server";
import { planningActor, planningScope } from "@/lib/planning-auth";
import { isDatabaseConfigured } from "@/lib/mongodb";
import { badRequest, databaseUnavailable, serverError, unauthorized } from "@/lib/planning-api";
import { notifyPerson } from "@/lib/planning-push";
import { amsterdamParts, nudgeMessage } from "@/lib/planning-notify";
import { isPlanningPerson } from "@/data/planning";

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

// POST /api/planning/push/nudge  Body: { person, month?: "YYYY-MM" }
// "Nu porren": stuurt direct een beschikbaarheidsherinnering naar één persoon.
export async function POST(request: Request) {
  const scope = await planningScope();
  if (!scope) return unauthorized();
  let body: Record<string, unknown> = {};
  try {
    body = ((await request.json()) ?? {}) as Record<string, unknown>;
  } catch {}
  const { person, month } = body;
  if (!isPlanningPerson(person) || (month !== undefined && (typeof month !== "string" || !MONTH_RE.test(month)))) {
    return badRequest();
  }
  if (!isDatabaseConfigured()) return databaseUnavailable();
  const from = await planningActor();
  const target = (month as string | undefined) ?? amsterdamParts(new Date()).date.slice(0, 7);
  try {
    const sent = await notifyPerson(person, nudgeMessage(person, from, target), { scope, kind: "porren" });
    return NextResponse.json({
      ok: true,
      sent,
      message: sent
        ? `${person} krijgt een herinnering.`
        : `${person} heeft de app nog niet met meldingen aan.`,
    });
  } catch (error) {
    console.error("Porren mislukt:", error);
    return serverError("Versturen mislukt. Probeer het opnieuw.");
  }
}
