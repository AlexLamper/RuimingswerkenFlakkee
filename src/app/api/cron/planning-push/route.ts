import { NextResponse } from "next/server";
import { getDb, isDatabaseConfigured } from "@/lib/mongodb";
import { itemsCollection, toPlanningItem } from "@/lib/planning-items";
import { notifyPerson } from "@/lib/planning-push";
import { addDays } from "@/lib/planning-dates";
import {
  amsterdamParts,
  dayBeforeMessage,
  dayBeforeTargets,
  emptyMessage,
  emptyReminderTargets,
  nextMonthKey,
  reminderDue,
  reminderMessage,
  unknownMessage,
  unknownSoonTargets,
  type AvailabilityMap,
} from "@/lib/planning-notify";
import type { AvailabilityStatus, PlanningPerson } from "@/data/planning";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// De cron draait altijd op de echte planning; de demo-database krijgt nooit
// meldingen (daar staan alleen verzonnen gegevens en testtoestellen).
const SCOPE = "team" as const;

// Elk uur aangeroepen door GitHub Actions (.github/workflows/planning-push.yml). Elke run bekijkt welke meldingen nu aan de
// beurt zijn; het verzendlog voorkomt dubbele meldingen, dus vaker draaien
// kan geen kwaad. Tijden in Europe/Amsterdam:
// - vanaf 18:00: beschikbaarheid leeg (max 1x per persoon per dag) en
//   "nog niet bekend" binnen 3 dagen (1x per dag);
// - vanaf 20:00: "Morgen: <klus>" voor iedereen die erbij is;
// - altijd: afspraak-herinneringen (1 uur / 1 dag van tevoren).
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Geen toegang." }, { status: 401 });
  }
  if (!isDatabaseConfigured()) {
    return NextResponse.json({ error: "Database niet gekoppeld." }, { status: 503 });
  }

  const now = new Date();
  const { date: today, hour } = amsterdamParts(now);
  const tomorrow = addDays(today, 1);
  const sent: Record<string, number> = { leeg: 0, onbekend: 0, morgen: 0, herinnering: 0 };
  const count = async (kind: string, p: Promise<boolean>) => {
    if (await p.catch(() => false)) sent[kind] += 1;
  };

  if (hour >= 18) {
    const end = `${nextMonthKey(today)}-31`;
    const docs = await (await getDb(SCOPE))
      .collection<{ person: PlanningPerson; date: string; status: AvailabilityStatus }>("planning_availability")
      .find({ date: { $gte: today, $lte: end } })
      .toArray();
    const availability: AvailabilityMap = new Map(docs.map((d) => [`${d.person}|${d.date}`, d.status]));

    for (const t of emptyReminderTargets(today, availability)) {
      await count(
        "leeg",
        notifyPerson(t.person, emptyMessage(t.person, t.month), {
          scope: SCOPE,
          setting: "notifyEmpty",
          dedupeKey: `leeg|${t.person}|${today}`,
          kind: "leeg",
        })
      );
    }
    for (const t of unknownSoonTargets(today, availability)) {
      await count(
        "onbekend",
        notifyPerson(t.person, unknownMessage(t.person, t.dates), {
          scope: SCOPE,
          setting: "notifyEmpty",
          dedupeKey: `onbekend|${t.person}|${today}`,
          kind: "onbekend",
        })
      );
    }
  }

  const items = (
    await (await itemsCollection(SCOPE))
      .find({ lastDate: { $gte: today }, startDate: { $lte: addDays(today, 2) } })
      .toArray()
  ).map(toPlanningItem);

  if (hour >= 20) {
    for (const { person, item } of dayBeforeTargets(items, tomorrow)) {
      await count(
        "morgen",
        notifyPerson(person, dayBeforeMessage(item, tomorrow), {
          scope: SCOPE,
          setting: "notifyDayBefore",
          dedupeKey: `morgen|${person}|${item.id}|${tomorrow}`,
          kind: "morgen",
        })
      );
    }
  }

  for (const item of items) {
    if (!reminderDue(item, now) || (item.reminder !== "1u" && item.reminder !== "1d")) continue;
    for (const person of item.people) {
      if (item.responses[person] === "nee") continue;
      await count(
        "herinnering",
        notifyPerson(person, reminderMessage(item, item.reminder), {
          scope: SCOPE,
          dedupeKey: `herinnering|${person}|${item.id}|${item.reminder}|${item.startDate}`,
          kind: "herinnering",
        })
      );
    }
  }

  return NextResponse.json({ ok: true, today, hour, sent });
}
