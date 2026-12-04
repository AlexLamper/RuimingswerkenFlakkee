import {
  appPeopleOrder,
  type AvailabilityStatus,
  type PlanningItem,
  type PlanningPerson,
} from "@/data/planning";
import { addDays, daysBetween, fromIso, MONTH_NAMES } from "@/lib/planning-dates";
import type { RotationEntry } from "@/lib/planning-rotation";

// "Vraag het de planning": een vraag in gewone taal ("wie kan er op 21
// december?") beantwoorden met de gegevens uit de planning. We geven het
// taalmodel geen database-toegang, maar een kant-en-klaar overzicht per dag.
// Zo hoeft het model niet te rekenen of te zoeken, alleen op te zoeken en
// netjes te verwoorden, en kan het niets aanpassen.

// Hoe ver terug en vooruit de AI de planning ziet.
export const ASK_DAYS_BACK = 30;
export const ASK_DAYS_AHEAD = 180;
export const ASK_QUESTION_MAX = 500;
export const ASK_HISTORY_MAX = 6;

const WEEKDAY_LONG = ["zondag", "maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag"];

export type AskAvailability = {
  person: PlanningPerson;
  date: string;
  status: AvailabilityStatus;
  from?: string;
  to?: string;
  note?: string;
};

export type AskTurn = { role: "user" | "assistant"; content: string };

// "maandag 21 december 2026"
export function longDate(iso: string): string {
  const d = fromIso(iso);
  return `${WEEKDAY_LONG[d.getDay()]} ${d.getDate()} ${MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`;
}

const STATUS_LABEL: Record<AvailabilityStatus, string> = {
  beschikbaar: "hele dag beschikbaar",
  ochtend: "alleen 's ochtends",
  avond: "alleen 's avonds",
  "niet-beschikbaar": "niet beschikbaar",
  onbekend: "nog niet bekend",
};
// Vaste volgorde van de groepen in een dagregel.
const GROUP_ORDER = [...Object.values(STATUS_LABEL), "niet ingevuld"];

function itemOnDay(item: PlanningItem, date: string): boolean {
  return item.startDate <= date && (item.endDate ?? item.startDate) >= date;
}

function itemLine(item: PlanningItem): string {
  const parts: string[] = [];
  const range = item.endDate
    ? `${longDate(item.startDate)} t/m ${longDate(item.endDate)}`
    : longDate(item.startDate);
  parts.push(`[${item.kind}] "${item.title}"`);
  parts.push(range);
  if (item.startTime) parts.push(item.endTime ? `${item.startTime}-${item.endTime}` : `vanaf ${item.startTime}`);
  if (item.client) parts.push(`klant: ${item.client}`);
  if (item.location) parts.push(`locatie: ${item.location}`);
  if (item.clientPhone) parts.push(`tel. klant: ${item.clientPhone}`);
  if (item.people.length) {
    const who = item.people.map((p) => {
      const r = item.responses[p];
      return r ? `${p} (${r === "ja" ? "gaat" : r === "nee" ? "kan niet" : "misschien"})` : p;
    });
    parts.push(`${item.kind === "klus" ? "ingedeeld" : "uitgenodigd"}: ${who.join(", ")}`);
  } else if (item.kind === "klus") {
    parts.push("nog niemand ingedeeld");
  }
  if (item.done) parts.push("afgerond");
  if (item.createdBy) parts.push(`aangemaakt door ${item.createdBy}`);
  if (item.notes) parts.push(`notities: ${item.notes.replace(/\s+/g, " ").slice(0, 400)}`);
  return `- ${parts.join(" | ")}`;
}

// Het overzicht dat het model als feiten krijgt.
export function buildPlanningContext(input: {
  today: string;
  from: string;
  to: string;
  availability: AskAvailability[];
  items: PlanningItem[];
  rotation?: RotationEntry[];
  people?: readonly PlanningPerson[];
}): string {
  const people = input.people ?? appPeopleOrder;
  const byKey = new Map<string, AskAvailability>();
  for (const a of input.availability) byKey.set(`${a.person}|${a.date}`, a);
  const items = [...input.items].sort(
    (a, b) => a.startDate.localeCompare(b.startDate) || (a.startTime ?? "").localeCompare(b.startTime ?? "")
  );

  const lines: string[] = [];
  lines.push(`Vandaag is het ${longDate(input.today)} (${input.today}).`);
  lines.push(`Team: ${people.join(", ")}.`);
  lines.push(
    `De gegevens hieronder lopen van ${longDate(input.from)} t/m ${longDate(input.to)}. Over dagen daarbuiten is niets bekend.`
  );
  lines.push("Op zondag wordt nooit gewerkt; dan is niemand beschikbaar.");
  lines.push("");
  lines.push("## Beschikbaarheid en planning per dag");

  const total = daysBetween(input.from, input.to);
  for (let i = 0; i <= total; i++) {
    const date = addDays(input.from, i);
    if (fromIso(date).getDay() === 0) {
      lines.push(`${date} ${longDate(date)}: zondag, er wordt niet gewerkt.`);
      continue;
    }
    const groups = new Map<string, string[]>();
    for (const person of people) {
      const entry = byKey.get(`${person}|${date}`);
      const label = entry ? STATUS_LABEL[entry.status] : "niet ingevuld";
      const details: string[] = [];
      if (entry?.from && entry.to) details.push(`${entry.from}-${entry.to}`);
      if (entry?.note) details.push(`notitie: "${entry.note}"`);
      const busy = items
        .filter((it) => itemOnDay(it, date) && it.people.includes(person) && it.responses[person] !== "nee")
        .map((it) => `${it.kind} "${it.title}"`);
      if (busy.length) details.push(`al ingepland: ${busy.join(", ")}`);
      const list = groups.get(label) ?? [];
      list.push(details.length ? `${person} (${details.join("; ")})` : person);
      groups.set(label, list);
    }
    const parts = GROUP_ORDER.filter((label) => groups.has(label)).map(
      (label) => `${label}: ${groups.get(label)!.join(", ")}`
    );
    const dayItems = items.filter((it) => itemOnDay(it, date)).map((it) => `${it.kind} "${it.title}"`);
    const itemsPart = dayItems.length ? ` || Gepland: ${dayItems.join(", ")}` : "";
    lines.push(`${date} ${longDate(date)}: ${parts.join(" | ")}${itemsPart}`);
  }

  lines.push("");
  lines.push("## Klussen en afspraken (details)");
  if (items.length === 0) lines.push("Geen klussen of afspraken in deze periode.");
  for (const item of items) lines.push(itemLine(item));

  if (input.rotation?.length) {
    lines.push("");
    lines.push(
      "## Rotatie (wie is als volgende aan de beurt voor een klus; laagste score eerst, over de laatste 30 dagen)"
    );
    input.rotation.forEach((r, i) =>
      lines.push(`${i + 1}. ${r.person}: ${r.jobs} klussen, ${r.hours} uur, score ${r.score}`)
    );
  }

  return lines.join("\n");
}

export function systemPrompt(person: PlanningPerson | null): string {
  return [
    "Je bent de planningsassistent in de interne app van Ruimingswerken Flakkee (sloop, ruiming en demontage op Goeree-Overflakkee).",
    person ? `Je praat met ${person}, een teamlid.` : "Je praat met een teamlid.",
    "Beantwoord vragen over beschikbaarheid, klussen, afspraken en de rotatie uitsluitend op basis van de PLANNING hieronder.",
    "Regels:",
    "- Antwoord altijd in kort, duidelijk Nederlands. Geen inleiding, kom meteen tot de kern.",
    "- Gebruik geen markdown (geen **, #, tabellen). Voor opsommingen: regels die beginnen met '- '.",
    "- Noem bij een vraag over beschikbaarheid op een dag per groep wie er hele dag kan, wie deels (met dagdeel/tijd), wie niet, wie 'nog niet bekend' heeft en wie niets heeft ingevuld. Noem ook notities en of iemand die dag al ingepland is.",
    "- Noem de datum voluit met weekdag, zodat duidelijk is welke dag je bedoelt. Een datum zonder jaar is de eerstvolgende keer dat die datum valt (vanaf vandaag).",
    "- Verzin niets. Staat iets niet in de planning of valt een datum buiten de periode, zeg dat dan eerlijk.",
    "- Je kunt niets aanpassen in de planning. Vraagt iemand om iets te wijzigen, leg dan uit dat dat in de app zelf moet.",
    "- Vragen die niets met de planning of het werk te maken hebben, beantwoord je kort of verwijs je vriendelijk terug naar de planning.",
  ].join("\n");
}

// Valideert de vraag en (optionele) eerdere beurten uit de app.
export function parseAskInput(
  body: unknown
): { ok: true; question: string; history: AskTurn[] } | { ok: false; error: string } {
  const raw = (body ?? {}) as Record<string, unknown>;
  const question = typeof raw.question === "string" ? raw.question.trim() : "";
  if (!question) return { ok: false, error: "Stel een vraag." };
  if (question.length > ASK_QUESTION_MAX) {
    return { ok: false, error: `Je vraag is te lang (max. ${ASK_QUESTION_MAX} tekens).` };
  }
  const history: AskTurn[] = [];
  if (Array.isArray(raw.history)) {
    for (const turn of raw.history.slice(-ASK_HISTORY_MAX)) {
      const t = (turn ?? {}) as Record<string, unknown>;
      if ((t.role === "user" || t.role === "assistant") && typeof t.content === "string" && t.content.trim()) {
        history.push({ role: t.role, content: t.content.trim().slice(0, 2000) });
      }
    }
  }
  return { ok: true, question, history };
}

// Markdown die het model toch meestuurt, weghalen: de app toont platte tekst.
export function cleanAnswer(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[*•]\s+/gm, "- ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
