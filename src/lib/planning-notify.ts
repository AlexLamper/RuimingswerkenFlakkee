import {
  appPeopleOrder,
  type AvailabilityStatus,
  type PlanningItem,
  type PlanningPerson,
} from "@/data/planning";
import {
  MONTH_NAMES,
  WEEKDAY_SHORT,
  addDays,
  formatRange,
  formatTime,
  fromIso,
  pad,
} from "@/lib/planning-dates";

// Pure logica achter de pushmeldingen: wie krijgt wat. Geen database of
// netwerk hier, zodat dit goed te testen is.

export type NotifySettings = {
  notifyEmpty: boolean; // Beschikbaarheid nog leeg
  notifyNew: boolean; // Nieuwe klus of afspraak
  notifyDayBefore: boolean; // Dag van tevoren
  notifyChanges: boolean; // Wijzigingen door anderen
};

export const DEFAULT_SETTINGS: NotifySettings = {
  notifyEmpty: true,
  notifyNew: true,
  notifyDayBefore: true,
  notifyChanges: false,
};

export type Message = {
  title: string;
  body: string;
  data: Record<string, string>;
};

type ItemLike = Pick<
  PlanningItem,
  | "id"
  | "kind"
  | "title"
  | "location"
  | "startDate"
  | "endDate"
  | "startTime"
  | "endTime"
  | "people"
  | "notes"
  | "responses"
  | "done"
>;

// Plaats uit "Molendijk 14, Den Bommel" → "Den Bommel".
export function placeOf(location?: string): string | undefined {
  if (!location) return undefined;
  const parts = location.split(",").map((p) => p.trim()).filter(Boolean);
  return parts[parts.length - 1];
}

function itemData(item: Pick<PlanningItem, "id" | "kind">): Record<string, string> {
  return { type: item.kind, itemId: item.id };
}

// ------------------------------------------------ nieuw / ingedeeld / wijzigingen

export type ItemChange = {
  // Nieuw ingedeeld (of uitgenodigd), niet de maker zelf.
  assigned: PlanningPerson[];
  // Al ingedeeld en er is tijd, adres of team gewijzigd.
  changed: PlanningPerson[];
  // Wat er gewijzigd is (voor de tekst).
  what: ("tijd" | "adres" | "team")[];
};

export function diffItem(
  before: ItemLike | null,
  after: ItemLike,
  actor: PlanningPerson | null
): ItemChange {
  const prev = new Set(before?.people ?? []);
  const assigned = after.people.filter((p) => !prev.has(p) && p !== actor);
  if (!before) return { assigned, changed: [], what: [] };

  const what: ItemChange["what"] = [];
  if (
    before.startDate !== after.startDate ||
    (before.endDate ?? "") !== (after.endDate ?? "") ||
    (before.startTime ?? "") !== (after.startTime ?? "") ||
    (before.endTime ?? "") !== (after.endTime ?? "")
  ) {
    what.push("tijd");
  }
  if ((before.location ?? "") !== (after.location ?? "")) what.push("adres");
  const teamChanged =
    before.people.length !== after.people.length ||
    before.people.some((p) => !after.people.includes(p));
  if (teamChanged) what.push("team");

  const changed = what.length
    ? after.people.filter((p) => prev.has(p) && p !== actor)
    : [];
  return { assigned, changed, what };
}

export function assignedMessage(item: ItemLike, actor: PlanningPerson | null): Message {
  const Kind = item.kind === "klus" ? "klus" : "afspraak";
  const when = formatRange(item.startDate, item.endDate);
  const place = placeOf(item.location);
  const where = place ? ` in ${place}` : "";
  const who = actor ? `${actor} heeft je` : "Je bent";
  const verb = item.kind === "klus" ? "ingedeeld" : "uitgenodigd";
  const body = `${who} ${verb} voor ${when}${where}. Ben jij erbij?`;
  return { title: `Nieuwe ${Kind}: ${item.title}`, body, data: itemData(item) };
}

export function changedMessage(
  item: ItemLike,
  actor: PlanningPerson | null,
  what: ItemChange["what"]
): Message {
  const parts =
    what.length === 1 ? what[0] : `${what.slice(0, -1).join(", ")} en ${what[what.length - 1]}`;
  const time = formatTime(item.startTime, item.endTime);
  const now = [formatRange(item.startDate, item.endDate), time, item.location]
    .filter(Boolean)
    .join(" · ");
  const who = actor ?? "Iemand";
  return {
    title: `Gewijzigd: ${item.title}`,
    body: `${who} heeft de ${parts} aangepast. Nu: ${now}.`,
    data: itemData(item),
  };
}

// ---------------------------------------------------------- dag van tevoren

function capital(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function coversDate(item: Pick<PlanningItem, "startDate" | "endDate">, date: string): boolean {
  return item.startDate <= date && (item.endDate ?? item.startDate) >= date;
}

// Iedereen die bij een klus of afspraak van morgen is ingedeeld en niet
// "nee" heeft gezegd.
export function dayBeforeTargets(
  items: ItemLike[],
  tomorrow: string
): { person: PlanningPerson; item: ItemLike }[] {
  const out: { person: PlanningPerson; item: ItemLike }[] = [];
  for (const item of items) {
    if (item.done || !coversDate(item, tomorrow)) continue;
    for (const person of item.people) {
      if (item.responses?.[person] === "nee") continue;
      out.push({ person, item });
    }
  }
  return out;
}

export function dayBeforeMessage(item: ItemLike, tomorrow: string): Message {
  const day = capital(WEEKDAY_SHORT[fromIso(tomorrow).getDay()]);
  const first = [day, item.startTime].filter(Boolean).join(" ");
  const line = [first, item.location].filter(Boolean).join(" · ");
  const notes = item.notes ? ` ${item.notes.trim()}` : "";
  return {
    title: `Morgen: ${item.title}`,
    body: `${line}.${notes}`.trim(),
    data: itemData(item),
  };
}

// ------------------------------------------------------------- herinnering

// Start van een afspraak als UTC-tijdstip, uitgaande van Europe/Amsterdam.
export function amsterdamToUtc(date: string, time: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  // Verschil tussen UTC en Amsterdam op dat moment (1 of 2 uur).
  const local = amsterdamParts(new Date(guess));
  const asUtc = Date.UTC(
    Number(local.date.slice(0, 4)),
    Number(local.date.slice(5, 7)) - 1,
    Number(local.date.slice(8, 10)),
    local.hour,
    local.minute
  );
  return new Date(guess - (asUtc - guess));
}

export function amsterdamParts(now: Date): { date: string; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Amsterdam",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "0";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    hour: Number(get("hour")),
    minute: Number(get("minute")),
  };
}

// Is de herinnering van deze afspraak nu aan de beurt? Valt binnen het venster
// [start - vooraf, start). Ontdubbelen gebeurt met het verzendlog.
export function reminderDue(
  item: Pick<PlanningItem, "kind" | "startDate" | "startTime" | "reminder" | "done">,
  now: Date
): boolean {
  if (item.kind !== "afspraak" || item.done) return false;
  if (!item.reminder || item.reminder === "geen") return false;
  const start = amsterdamToUtc(item.startDate, item.startTime ?? "09:00").getTime();
  const before = item.reminder === "1u" ? 60 : 24 * 60;
  const t = now.getTime();
  return t >= start - before * 60_000 && t < start;
}

export function reminderMessage(item: ItemLike, reminder: "1u" | "1d"): Message {
  const time = formatTime(item.startTime, item.endTime);
  const when = reminder === "1u" ? "Over een uur" : "Morgen";
  const line = [when, time, item.location].filter(Boolean).join(" · ");
  return { title: `Herinnering: ${item.title}`, body: `${line}.`, data: itemData(item) };
}

// --------------------------------------------------- beschikbaarheid leeg

export type AvailabilityMap = Map<string, AvailabilityStatus>; // "person|date"

function isSunday(iso: string): boolean {
  return fromIso(iso).getDay() === 0;
}

function daysOfMonth(month: string): string[] {
  const [y, m] = month.split("-").map(Number);
  const count = new Date(y, m, 0).getDate();
  return Array.from({ length: count }, (_, i) => `${month}-${pad(i + 1)}`);
}

export function nextMonthKey(today: string): string {
  const [y, m] = today.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1)}`;
}

export function emptyDays(
  person: PlanningPerson,
  dates: string[],
  availability: AvailabilityMap
): string[] {
  return dates.filter((d) => !isSunday(d) && !availability.has(`${person}|${d}`));
}

export type EmptyTarget = { person: PlanningPerson; month: string; days: number };

// Vanaf de 20e: iedereen met lege dagen in de VOLGENDE maand. Altijd: iedereen
// met lege dagen in de komende 7 dagen. Eén melding per persoon.
export function emptyReminderTargets(
  today: string,
  availability: AvailabilityMap,
  people: readonly PlanningPerson[] = appPeopleOrder
): EmptyTarget[] {
  const day = Number(today.slice(8, 10));
  const next = nextMonthKey(today);
  const week = Array.from({ length: 7 }, (_, i) => addDays(today, i));
  const out: EmptyTarget[] = [];
  for (const person of people) {
    if (day >= 20) {
      const empty = emptyDays(person, daysOfMonth(next), availability);
      if (empty.length) {
        out.push({ person, month: next, days: empty.length });
        continue;
      }
    }
    const emptyWeek = emptyDays(person, week, availability);
    if (emptyWeek.length) {
      out.push({ person, month: emptyWeek[0].slice(0, 7), days: emptyWeek.length });
    }
  }
  return out;
}

export function emptyMessage(person: PlanningPerson, month: string): Message {
  const name = MONTH_NAMES[Number(month.slice(5, 7)) - 1];
  return {
    title: `Beschikbaarheid ${name}`,
    body: `Jo ${person}, zou je nog ff je beschikbaarheid in willen vullen? Weet je het nog niet? Vul dan 'nog niet bekend' in 👍`,
    data: { type: "beschikbaarheid", month },
  };
}

// "Nog niet bekend" binnen de komende 3 dagen.
export function unknownSoonTargets(
  today: string,
  availability: AvailabilityMap,
  people: readonly PlanningPerson[] = appPeopleOrder
): { person: PlanningPerson; dates: string[] }[] {
  const days = [1, 2, 3].map((n) => addDays(today, n));
  const out: { person: PlanningPerson; dates: string[] }[] = [];
  for (const person of people) {
    const dates = days.filter((d) => availability.get(`${person}|${d}`) === "onbekend");
    if (dates.length) out.push({ person, dates });
  }
  return out;
}

export function unknownMessage(person: PlanningPerson, dates: string[]): Message {
  const list = dates
    .map((d) => {
      const date = fromIso(d);
      return `${WEEKDAY_SHORT[date.getDay()]} ${date.getDate()}`;
    })
    .join(", ");
  return {
    title: "Weet je het al?",
    body: `Jo ${person}, je hebt voor ${list} nog 'nog niet bekend' staan. Vul je het definitief in?`,
    data: { type: "beschikbaarheid", month: dates[0].slice(0, 7) },
  };
}

export function nudgeMessage(person: PlanningPerson, from: PlanningPerson | null, month: string): Message {
  const base = emptyMessage(person, month);
  return from
    ? { ...base, body: `${from} port je: ${base.body}` }
    : base;
}
