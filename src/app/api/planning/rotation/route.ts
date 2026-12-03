import { NextResponse } from "next/server";
import { planningScope } from "@/lib/planning-auth";
import { getDb, isDatabaseConfigured } from "@/lib/mongodb";
import { DATE_RE, badRequest, databaseUnavailable, serverError, unauthorized } from "@/lib/planning-api";
import { itemsCollection, toPlanningItem } from "@/lib/planning-items";
import { ROTATION_DAYS, computeRotation, itemHoursBetween, pickByRotation } from "@/lib/planning-rotation";
import { addDays } from "@/lib/planning-dates";
import { appPeopleOrder, type AvailabilityStatus, type PlanningPerson } from "@/data/planning";

// GET /api/planning/rotation?today=YYYY-MM-DD[&date=YYYY-MM-DD&count=N]
// Rotatie over de laatste 30 dagen: { rotation, next }. Met `date` ook de
// beschikbaarheid op die dag en `picked`: de N laagste scores die dan kunnen.
// `month` per persoon: klussen en uren in de lopende maand (profiel).
export async function GET(request: Request) {
  const scope = await planningScope();
  if (!scope) return unauthorized();
  const params = new URL(request.url).searchParams;
  const today = params.get("today") ?? "";
  const date = params.get("date");
  const count = Math.min(6, Math.max(1, Number(params.get("count") ?? 2) || 2));
  if (!DATE_RE.test(today) || (date !== null && !DATE_RE.test(date))) {
    return badRequest("Ongeldige datum, verwacht YYYY-MM-DD.");
  }
  if (!isDatabaseConfigured()) return databaseUnavailable();

  try {
    const monthStart = `${today.slice(0, 7)}-01`;
    const from = [addDays(today, -(ROTATION_DAYS - 1)), monthStart].sort()[0];
    const docs = await (await itemsCollection(scope))
      .find({ kind: "klus", lastDate: { $gte: from }, startDate: { $lte: `${today.slice(0, 7)}-31` } })
      .toArray();
    const items = docs.map(toPlanningItem);
    const rotation = computeRotation(items, today);

    const month: Record<string, { jobs: number; hours: number }> = {};
    for (const person of appPeopleOrder) month[person] = { jobs: 0, hours: 0 };
    for (const item of items) {
      const h = itemHoursBetween(item, monthStart, `${today.slice(0, 7)}-31`);
      if (h <= 0) continue;
      for (const p of item.people) {
        month[p].jobs += 1;
        month[p].hours = Math.round((month[p].hours + h) * 10) / 10;
      }
    }

    let availability: Partial<Record<PlanningPerson, AvailabilityStatus>> | undefined;
    let picked: PlanningPerson[] | undefined;
    if (date) {
      const entries = await (await getDb(scope))
        .collection<{ person: PlanningPerson; date: string; status: AvailabilityStatus }>("planning_availability")
        .find({ date })
        .toArray();
      availability = {};
      for (const e of entries) availability[e.person] = e.status;
      picked = pickByRotation(rotation, availability, count);
    }

    return NextResponse.json({ rotation, next: rotation[0]?.person ?? null, month, availability, picked });
  } catch (error) {
    console.error("Rotatie ophalen mislukt:", error);
    return serverError("Ophalen uit de database mislukt. Probeer het opnieuw.");
  }
}
