import { NextResponse } from "next/server";
import { hasPlanningAccess } from "@/lib/planning-auth";
import { getDb, isDatabaseConfigured } from "@/lib/mongodb";
import {
  DATE_RE,
  badRequest,
  databaseUnavailable,
  serverError,
  unauthorized,
} from "@/lib/planning-api";
import {
  isAvailabilityStatus,
  isPlanningPerson,
  type AvailabilityStatus,
} from "@/data/planning";

const COLLECTION = "planning_availability";
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

type AvailabilityDoc = {
  person: string;
  date: string; // YYYY-MM-DD
  status: AvailabilityStatus;
  updatedAt: Date;
};

// GET /api/planning/availability?month=YYYY-MM
// of   /api/planning/availability?from=YYYY-MM-DD&to=YYYY-MM-DD (app: weken
// die over een maandgrens lopen).
export async function GET(request: Request) {
  if (!(await hasPlanningAccess())) return unauthorized();

  const params = new URL(request.url).searchParams;
  const month = params.get("month") ?? "";
  let from: string;
  let to: string;
  if (MONTH_RE.test(month)) {
    from = `${month}-01`;
    to = `${month}-31`;
  } else {
    from = params.get("from") ?? "";
    to = params.get("to") ?? "";
    if (!DATE_RE.test(from) || !DATE_RE.test(to) || to < from) {
      return badRequest("Ongeldige maand, verwacht YYYY-MM.");
    }
  }
  if (!isDatabaseConfigured()) return databaseUnavailable();

  try {
    const db = await getDb();
    const docs = await db
      .collection<AvailabilityDoc>(COLLECTION)
      .find(
        { date: { $gte: from, $lte: to } },
        { projection: { _id: 0, person: 1, date: 1, status: 1 } }
      )
      .toArray();
    return NextResponse.json({ entries: docs });
  } catch (error) {
    console.error("Planning ophalen mislukt:", error);
    return serverError("Ophalen uit de database mislukt. Probeer het opnieuw.");
  }
}

// PUT /api/planning/availability
// Body: { person, date: "YYYY-MM-DD" (of dates: [...] voor meerdere dagen),
//         status: "beschikbaar" | "ochtend" | "avond" | "niet-beschikbaar"
//                 | "onbekend" | null }
// status null wist de invulling voor die dag. Zondagen in `dates` worden
// overgeslagen.
export async function PUT(request: Request) {
  if (!(await hasPlanningAccess())) return unauthorized();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return badRequest();
  }

  const { person, date, dates, status } = (body ?? {}) as {
    person?: unknown;
    date?: unknown;
    dates?: unknown;
    status?: unknown;
  };

  const isSunday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay() === 0;
  let targets: string[];
  if (Array.isArray(dates)) {
    if (
      dates.length === 0 ||
      dates.length > 62 ||
      !dates.every((d) => typeof d === "string" && DATE_RE.test(d))
    ) {
      return badRequest();
    }
    targets = [...new Set(dates as string[])].filter((d) => !isSunday(d));
  } else if (typeof date === "string" && DATE_RE.test(date)) {
    // Op zondag wordt nooit gewerkt; die dag staat vast op "niet
    // beschikbaar" en is dus ook via de API niet aan te passen.
    if (isSunday(date)) {
      return badRequest("Op zondag wordt niet gewerkt; deze dag ligt vast.");
    }
    targets = [date];
  } else {
    return badRequest();
  }

  if (!isPlanningPerson(person) || (status !== null && !isAvailabilityStatus(status))) {
    return badRequest();
  }
  if (!isDatabaseConfigured()) return databaseUnavailable();

  try {
    const collection = (await getDb()).collection<AvailabilityDoc>(COLLECTION);
    if (targets.length === 0) return NextResponse.json({ ok: true });
    if (status === null) {
      await collection.deleteMany({ person, date: { $in: targets } });
    } else {
      await collection.bulkWrite(
        targets.map((d) => ({
          updateOne: {
            filter: { person, date: d },
            update: { $set: { status, updatedAt: new Date() } },
            upsert: true,
          },
        }))
      );
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("Planning opslaan mislukt:", error);
    return serverError("Opslaan in de database mislukt. Probeer het opnieuw.");
  }
}
