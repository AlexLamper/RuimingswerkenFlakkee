import { NextResponse, after } from "next/server";
import { planningActor, planningScope } from "@/lib/planning-auth";
import { notifyPeople } from "@/lib/planning-push";
import { assignedMessage, diffItem } from "@/lib/planning-notify";
import { isDatabaseConfigured } from "@/lib/mongodb";
import {
  DATE_RE,
  badRequest,
  databaseUnavailable,
  serverError,
  unauthorized,
} from "@/lib/planning-api";
import {
  itemsCollection,
  parseItemInput,
  toPlanningItem,
  type PlanningItemDoc,
} from "@/lib/planning-items";

// GET /api/planning/items?from=YYYY-MM-DD[&to=YYYY-MM-DD][&done=1]
// Alle klussen en afspraken die op of na `from` nog lopen. `from` komt van de
// browser (lokale datum), zodat "vandaag" klopt ongeacht de tijdzone van de
// server. Met `to` alleen items die uiterlijk op die dag beginnen (voor
// "Geweest" in de app). Met done=1 alleen afgeronde klussen.
export async function GET(request: Request) {
  const scope = await planningScope();
  if (!scope) return unauthorized();

  const params = new URL(request.url).searchParams;
  const from = params.get("from") ?? "";
  const to = params.get("to");
  if (!DATE_RE.test(from) || (to !== null && !DATE_RE.test(to))) {
    return badRequest("Ongeldige datum, verwacht YYYY-MM-DD.");
  }
  if (!isDatabaseConfigured()) return databaseUnavailable();

  const filter: Record<string, unknown> = { lastDate: { $gte: from } };
  if (to) filter.startDate = { $lte: to };
  if (params.get("done") === "1") filter.done = true;

  try {
    const docs = await (await itemsCollection(scope))
      .find(filter)
      .sort({ startDate: 1, startTime: 1, title: 1 })
      .limit(500)
      .toArray();
    return NextResponse.json({ items: docs.map(toPlanningItem) });
  } catch (error) {
    console.error("Planning-items ophalen mislukt:", error);
    return serverError("Ophalen uit de database mislukt. Probeer het opnieuw.");
  }
}

// POST /api/planning/items
// Body: PlanningItemInput (zie src/data/planning.ts).
export async function POST(request: Request) {
  const scope = await planningScope();
  if (!scope) return unauthorized();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return badRequest();
  }

  const parsed = parseItemInput(body);
  if (!parsed.ok) return badRequest(parsed.error);
  if (!isDatabaseConfigured()) return databaseUnavailable();

  const { input } = parsed;
  const actor = await planningActor();
  const doc: PlanningItemDoc = {
    ...input,
    responses: {},
    createdBy: actor ?? undefined,
    lastDate: input.endDate ?? input.startDate,
    updatedAt: new Date(),
  };
  // Lege optionele velden niet opslaan.
  for (const key of Object.keys(doc) as (keyof PlanningItemDoc)[]) {
    if (doc[key] === undefined) delete doc[key];
  }

  try {
    const result = await (await itemsCollection(scope)).insertOne(doc);
    const item = toPlanningItem({ ...doc, _id: result.insertedId });
    // Meldingen na het antwoord versturen, zodat opslaan snel blijft.
    after(async () => {
      const { assigned } = diffItem(null, item, actor);
      if (assigned.length) {
        await notifyPeople(assigned, assignedMessage(item, actor), {
          scope,
          setting: "notifyNew",
          kind: "nieuw",
        });
      }
    });
    return NextResponse.json({ item }, { status: 201 });
  } catch (error) {
    console.error("Planning-item opslaan mislukt:", error);
    return serverError("Opslaan in de database mislukt. Probeer het opnieuw.");
  }
}
