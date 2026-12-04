import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { planningActor, planningScope } from "@/lib/planning-auth";
import { getDb, isDatabaseConfigured } from "@/lib/mongodb";
import { DATE_RE, badRequest, databaseUnavailable, serverError, unauthorized } from "@/lib/planning-api";
import { itemsCollection, toPlanningItem } from "@/lib/planning-items";
import { computeRotation, ROTATION_DAYS } from "@/lib/planning-rotation";
import { addDays } from "@/lib/planning-dates";
import { isPlanningPerson } from "@/data/planning";
import {
  ASK_DAYS_AHEAD,
  ASK_DAYS_BACK,
  buildPlanningContext,
  cleanAnswer,
  parseAskInput,
  systemPrompt,
  type AskAvailability,
} from "@/lib/planning-ask";
import { AiError, chat, resolveProvider, type ChatMessage } from "@/lib/ai-client";

export const runtime = "nodejs";
export const maxDuration = 30;

// POST /api/planning/ask
// Body: { question: string, today: "YYYY-MM-DD", history?: [{ role, content }] }
// Antwoord: { answer: string }
// Beantwoordt een vraag in gewone taal ("wie kan er op 21 december?") met de
// beschikbaarheid, klussen en afspraken uit de planning. Alleen lezen.
export async function POST(request: Request) {
  const scope = await planningScope();
  if (!scope) return unauthorized();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return badRequest();
  }
  const parsed = parseAskInput(body);
  if (!parsed.ok) return badRequest(parsed.error);
  const today = (body as Record<string, unknown>).today;
  if (typeof today !== "string" || !DATE_RE.test(today)) {
    return badRequest("Ongeldige datum, verwacht YYYY-MM-DD.");
  }
  if (!isDatabaseConfigured()) return databaseUnavailable();

  const provider = resolveProvider((await headers()).get("x-vercel-oidc-token"));
  if (!provider) {
    return NextResponse.json(
      { error: "De AI-assistent is nog niet ingesteld (AI_GATEWAY_API_KEY of GEMINI_API_KEY ontbreekt)." },
      { status: 503 }
    );
  }

  let context: string;
  try {
    const from = addDays(today, -ASK_DAYS_BACK);
    const to = addDays(today, ASK_DAYS_AHEAD);
    const db = await getDb(scope);
    const [availability, docs] = await Promise.all([
      db
        .collection<AskAvailability>("planning_availability")
        .find({ date: { $gte: from, $lte: to } }, { projection: { _id: 0, person: 1, date: 1, status: 1, from: 1, to: 1, note: 1 } })
        .toArray(),
      (await itemsCollection(scope))
        .find({ lastDate: { $gte: from }, startDate: { $lte: to } })
        .sort({ startDate: 1, startTime: 1 })
        .limit(500)
        .toArray(),
    ]);
    const items = docs.map(toPlanningItem);
    const rotationItems = items.filter((i) => (i.endDate ?? i.startDate) >= addDays(today, -(ROTATION_DAYS - 1)));
    context = buildPlanningContext({
      today,
      from,
      to,
      availability: availability.filter((a) => isPlanningPerson(a.person)),
      items,
      rotation: computeRotation(rotationItems, today),
    });
  } catch (error) {
    console.error("Planning voor AI ophalen mislukt:", error);
    return serverError("Ophalen uit de database mislukt. Probeer het opnieuw.");
  }

  const actor = await planningActor();
  const messages: ChatMessage[] = [
    { role: "system", content: `${systemPrompt(actor)}\n\n=== PLANNING ===\n${context}\n=== EINDE PLANNING ===` },
    ...parsed.history,
    { role: "user", content: parsed.question },
  ];

  try {
    const answer = cleanAnswer(await chat(provider, messages));
    return NextResponse.json({ answer });
  } catch (error) {
    const e = error instanceof AiError ? error : new AiError("De AI gaf geen antwoord. Probeer het opnieuw.", 502);
    return NextResponse.json({ error: e.message }, { status: e.status });
  }
}
