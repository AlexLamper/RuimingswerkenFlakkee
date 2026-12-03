import { NextResponse, after } from "next/server";
import { planningActor, planningScope } from "@/lib/planning-auth";
import { isDatabaseConfigured } from "@/lib/mongodb";
import {
  badRequest,
  databaseUnavailable,
  notFound,
  serverError,
  unauthorized,
} from "@/lib/planning-api";
import {
  itemsCollection,
  parseItemInput,
  toObjectId,
  toPlanningItem,
  toUpdate,
} from "@/lib/planning-items";
import {
  isAttendanceResponse,
  isPlanningPerson,
  planningPeople,
} from "@/data/planning";
import { notifyPeople } from "@/lib/planning-push";
import { assignedMessage, changedMessage, diffItem } from "@/lib/planning-notify";

type Context = { params: Promise<{ id: string }> };

async function readJson(request: Request): Promise<unknown | undefined> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

// GET /api/planning/items/:id - één item (voor de app, bijv. na tik op een melding).
export async function GET(_request: Request, { params }: Context) {
  const scope = await planningScope();
  if (!scope) return unauthorized();
  const _id = toObjectId((await params).id);
  if (!_id) return notFound();
  if (!isDatabaseConfigured()) return databaseUnavailable();
  try {
    const doc = await (await itemsCollection(scope)).findOne({ _id });
    if (!doc) return notFound("Dit item bestaat niet meer.");
    return NextResponse.json({ item: toPlanningItem(doc) });
  } catch (error) {
    console.error("Planning-item ophalen mislukt:", error);
    return serverError("Ophalen uit de database mislukt. Probeer het opnieuw.");
  }
}

// PUT /api/planning/items/:id - item volledig bijwerken.
// Antwoorden van mensen die niet meer ingedeeld of uitgenodigd zijn worden
// gewist; de overige antwoorden blijven staan.
export async function PUT(request: Request, { params }: Context) {
  const scope = await planningScope();
  if (!scope) return unauthorized();

  const _id = toObjectId((await params).id);
  if (!_id) return notFound();

  const body = await readJson(request);
  if (body === undefined) return badRequest();
  const parsed = parseItemInput(body);
  if (!parsed.ok) return badRequest(parsed.error);
  if (!isDatabaseConfigured()) return databaseUnavailable();

  const { input, keep } = parsed;
  const { set, unset } = toUpdate(input, keep);
  for (const name of planningPeople) {
    if (!input.people.includes(name)) unset[`responses.${name}`] = "";
  }
  if (input.kind === "klus") unset.reminder = "";

  try {
    const collection = await itemsCollection(scope);
    const before = await collection.findOne({ _id });
    if (!before) return notFound("Dit item bestaat niet meer.");
    const doc = await collection.findOneAndUpdate(
      { _id },
      Object.keys(unset).length ? { $set: set, $unset: unset } : { $set: set },
      { returnDocument: "after" }
    );
    if (!doc) return notFound("Dit item bestaat niet meer.");
    const item = toPlanningItem(doc);
    const actor = await planningActor();
    after(async () => {
      const change = diffItem(toPlanningItem(before), item, actor);
      if (change.assigned.length) {
        await notifyPeople(change.assigned, assignedMessage(item, actor), {
          scope,
          setting: "notifyNew",
          kind: "nieuw",
        });
      }
      if (change.changed.length) {
        await notifyPeople(change.changed, changedMessage(item, actor, change.what), {
          scope,
          setting: "notifyChanges",
          kind: "wijziging",
        });
      }
    });
    return NextResponse.json({ item });
  } catch (error) {
    console.error("Planning-item bijwerken mislukt:", error);
    return serverError("Opslaan in de database mislukt. Probeer het opnieuw.");
  }
}

// PATCH /api/planning/items/:id
// - { person, response: "ja" | "misschien" | "nee" | null }: eigen reactie op
//   een klus of afspraak. Alleen het antwoord van deze persoon wordt aangepast,
//   zodat antwoorden van collega's die tegelijk reageren blijven staan.
// - { done: true | false }: klus afgerond (of weer open).
export async function PATCH(request: Request, { params }: Context) {
  const scope = await planningScope();
  if (!scope) return unauthorized();

  const _id = toObjectId((await params).id);
  if (!_id) return notFound();

  const body = ((await readJson(request)) ?? {}) as {
    person?: unknown;
    response?: unknown;
    done?: unknown;
    join?: unknown;
  };

  if (typeof body.done === "boolean") {
    if (!isDatabaseConfigured()) return databaseUnavailable();
    try {
      const update = body.done
        ? { $set: { done: true, doneAt: new Date().toISOString(), updatedAt: new Date() } }
        : { $unset: { done: "" as const, doneAt: "" as const }, $set: { updatedAt: new Date() } };
      const doc = await (await itemsCollection(scope)).findOneAndUpdate(
        { _id, kind: "klus" },
        update,
        { returnDocument: "after" }
      );
      if (!doc) return notFound("Deze klus bestaat niet meer.");
      return NextResponse.json({ ok: true, item: toPlanningItem(doc) });
    } catch (error) {
      console.error("Afronden opslaan mislukt:", error);
      return serverError("Opslaan in de database mislukt. Probeer het opnieuw.");
    }
  }

  // { person, join: true }: jezelf aanmelden voor een klus of afspraak (vooral
  // voor klussen waar nog niemand is ingedeeld). Zet je erbij met "ja".
  if (body.join === true) {
    if (!isPlanningPerson(body.person)) return badRequest();
    if (!isDatabaseConfigured()) return databaseUnavailable();
    try {
      const doc = await (await itemsCollection(scope)).findOneAndUpdate(
        { _id },
        {
          $addToSet: { people: body.person },
          $set: { [`responses.${body.person}`]: "ja", updatedAt: new Date() },
        },
        { returnDocument: "after" }
      );
      if (!doc) return notFound("Dit item bestaat niet meer.");
      return NextResponse.json({ ok: true, item: toPlanningItem(doc) });
    } catch (error) {
      console.error("Aanmelden opslaan mislukt:", error);
      return serverError("Opslaan in de database mislukt. Probeer het opnieuw.");
    }
  }

  const { person, response } = body;
  if (
    !isPlanningPerson(person) ||
    (response !== null && !isAttendanceResponse(response))
  ) {
    return badRequest();
  }
  if (!isDatabaseConfigured()) return databaseUnavailable();

  const field = `responses.${person}`;
  try {
    const result = await (await itemsCollection(scope)).updateOne(
      { _id, people: person },
      response === null
        ? { $unset: { [field]: "" }, $set: { updatedAt: new Date() } }
        : { $set: { [field]: response, updatedAt: new Date() } }
    );
    if (result.matchedCount === 0) {
      return notFound("Dit item bestaat niet meer of je bent niet ingedeeld.");
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("Aanwezigheid opslaan mislukt:", error);
    return serverError("Opslaan in de database mislukt. Probeer het opnieuw.");
  }
}

// DELETE /api/planning/items/:id
export async function DELETE(_request: Request, { params }: Context) {
  const scope = await planningScope();
  if (!scope) return unauthorized();

  const _id = toObjectId((await params).id);
  if (!_id) return notFound();
  if (!isDatabaseConfigured()) return databaseUnavailable();

  try {
    await (await itemsCollection(scope)).deleteOne({ _id });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("Planning-item verwijderen mislukt:", error);
    return serverError("Verwijderen uit de database mislukt. Probeer het opnieuw.");
  }
}
