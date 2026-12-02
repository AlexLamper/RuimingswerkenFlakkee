import {
  appPeopleOrder,
  type AvailabilityStatus,
  type PlanningItem,
  type PlanningPerson,
} from "@/data/planning";
import { addDays, daysBetween } from "@/lib/planning-dates";

// Rotatie "Volgende: …". Per persoon het aandeel in klussen en uren over de
// laatste 30 dagen (t/m vandaag); score = gemiddelde van die aandelen. De
// laagste score is als volgende aan de beurt. Verdiensten staan niet in de
// planning, dus die tellen niet mee.

export const ROTATION_DAYS = 30;
// Klus zonder tijden telt als een werkdag van 8 uur.
export const DEFAULT_DAY_HOURS = 8;

export type RotationEntry = {
  person: PlanningPerson;
  jobs: number;
  hours: number;
  score: number;
};

function minutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

// Uren per dag van een klus.
export function hoursPerDay(item: Pick<PlanningItem, "startTime" | "endTime">): number {
  if (item.startTime && item.endTime) {
    const diff = minutes(item.endTime) - minutes(item.startTime);
    if (diff > 0) return diff / 60;
  }
  return DEFAULT_DAY_HOURS;
}

// Uren van een klus binnen [from, to] (beide inclusief).
export function itemHoursBetween(
  item: Pick<PlanningItem, "startDate" | "endDate" | "startTime" | "endTime">,
  from: string,
  to: string
): number {
  const start = item.startDate > from ? item.startDate : from;
  const last = item.endDate ?? item.startDate;
  const end = last < to ? last : to;
  if (end < start) return 0;
  return (daysBetween(start, end) + 1) * hoursPerDay(item);
}

export function computeRotation(
  items: PlanningItem[],
  today: string,
  people: readonly PlanningPerson[] = appPeopleOrder
): RotationEntry[] {
  const from = addDays(today, -(ROTATION_DAYS - 1));
  const jobs = new Map<PlanningPerson, number>();
  const hours = new Map<PlanningPerson, number>();
  let totalJobs = 0;
  let totalHours = 0;

  for (const item of items) {
    if (item.kind !== "klus") continue;
    const h = itemHoursBetween(item, from, today);
    if (h <= 0) continue;
    for (const person of item.people) {
      if (!people.includes(person)) continue;
      jobs.set(person, (jobs.get(person) ?? 0) + 1);
      hours.set(person, (hours.get(person) ?? 0) + h);
      totalJobs += 1;
      totalHours += h;
    }
  }

  const entries = people.map((person, index) => {
    const j = jobs.get(person) ?? 0;
    const h = hours.get(person) ?? 0;
    const shares = [totalJobs ? j / totalJobs : 0, totalHours ? h / totalHours : 0];
    const score = shares.reduce((a, b) => a + b, 0) / shares.length;
    return { person, jobs: j, hours: Math.round(h * 10) / 10, score, index };
  });
  // Gelijke score: vaste teamvolgorde.
  entries.sort((a, b) => a.score - b.score || a.index - b.index);
  return entries.map(({ person, jobs, hours, score }) => ({
    person,
    jobs,
    hours,
    score: Math.round(score * 1000) / 1000,
  }));
}

function availabilityRank(status: AvailabilityStatus | undefined): number {
  switch (status) {
    case "beschikbaar":
      return 0;
    case "ochtend":
    case "avond":
      return 1;
    case "onbekend":
    case undefined:
      return 2;
    default:
      return 3; // niet beschikbaar
  }
}

// "Kies volgens rotatie": de laagste scores die op die datum beschikbaar
// zijn. Wie niet beschikbaar is, wordt nooit gekozen; daarna gaat
// beschikbaar vóór deels beschikbaar vóór onbekend.
export function pickByRotation(
  rotation: RotationEntry[],
  availability: Partial<Record<PlanningPerson, AvailabilityStatus>>,
  count: number
): PlanningPerson[] {
  return rotation
    .map((entry, order) => ({ entry, order, rank: availabilityRank(availability[entry.person]) }))
    .filter((x) => x.rank < 3)
    .sort((a, b) => a.rank - b.rank || a.order - b.order)
    .slice(0, Math.max(0, count))
    .map((x) => x.entry.person);
}
