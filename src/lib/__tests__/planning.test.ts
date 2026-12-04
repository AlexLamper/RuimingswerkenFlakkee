import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeRotation,
  hoursPerDay,
  itemHoursBetween,
  pickByRotation,
} from "@/lib/planning-rotation";
import {
  amsterdamToUtc,
  assignedMessage,
  dayBeforeMessage,
  dayBeforeTargets,
  diffItem,
  emptyMessage,
  emptyReminderTargets,
  placeOf,
  reminderDue,
  unknownSoonTargets,
  type AvailabilityMap,
} from "@/lib/planning-notify";
import { isAvailabilityStatus, type PlanningItem } from "@/data/planning";
import { parseItemInput } from "@/lib/planning-items";
import {
  bearerToken,
  isDemoConfigured,
  sessionToken,
  verifyLogin,
  verifyPassword,
} from "@/lib/planning-auth";
import { databaseName } from "@/lib/mongodb";
import { formatRange } from "@/lib/planning-dates";

function klus(p: Partial<PlanningItem>): PlanningItem {
  return {
    id: "a".repeat(24),
    kind: "klus",
    title: "Schuur leeghalen",
    startDate: "2026-12-03",
    people: [],
    responses: {},
    ...p,
  };
}

// ----------------------------------------------------------------- status

test("nieuwe status 'onbekend' is geldig, onzin niet", () => {
  assert.equal(isAvailabilityStatus("onbekend"), true);
  assert.equal(isAvailabilityStatus("beschikbaar"), true);
  assert.equal(isAvailabilityStatus("misschien"), false);
});

// ---------------------------------------------------------------- rotatie

test("uren per dag: tijden of standaard 8", () => {
  assert.equal(hoursPerDay({ startTime: "08:00", endTime: "16:00" }), 8);
  assert.equal(hoursPerDay({ startTime: "09:00", endTime: "13:00" }), 4);
  assert.equal(hoursPerDay({}), 8);
});

test("meerdaagse klus telt alleen dagen binnen het venster", () => {
  const item = klus({ startDate: "2026-11-30", endDate: "2026-12-02", startTime: "08:00", endTime: "12:00" });
  assert.equal(itemHoursBetween(item, "2026-12-01", "2026-12-31"), 8);
});

test("rotatie: wie het minst gedaan heeft is volgende", () => {
  const items = [
    klus({ startDate: "2026-11-20", people: ["Niels", "Derk"] }),
    klus({ startDate: "2026-11-25", people: ["Niels", "Jason", "Jouke", "Maarten"] }),
    klus({ startDate: "2026-11-28", people: ["Alex", "Derk", "Maarten", "Jouke"], startTime: "08:00", endTime: "10:00" }),
    // te oud, telt niet mee
    klus({ startDate: "2026-09-01", people: ["Jason", "Jason"] }),
    // afspraak telt niet mee
    { ...klus({ startDate: "2026-11-29", people: ["Jason"] }), kind: "afspraak" as const },
  ];
  const r = computeRotation(items, "2026-12-01");
  assert.equal(r[0].person, "Alex"); // 1 klus van 2 uur
  assert.equal(r[1].person, "Jason"); // 1 klus van 8 uur
  assert.equal(r[r.length - 1].person, "Niels");
  assert.equal(r.find((e) => e.person === "Niels")?.jobs, 2);
});

test("rotatie zonder klussen volgt de vaste teamvolgorde", () => {
  const r = computeRotation([], "2026-12-01");
  assert.deepEqual(
    r.map((e) => e.person),
    ["Niels", "Derk", "Jason", "Jouke", "Maarten", "Alex"]
  );
});

test("kies volgens rotatie slaat niet-beschikbaar over, beschikbaar eerst", () => {
  const r = computeRotation([], "2026-12-01");
  const picked = pickByRotation(
    r,
    { Niels: "niet-beschikbaar", Derk: "onbekend", Jason: "beschikbaar", Jouke: "ochtend", Alex: "beschikbaar" },
    3
  );
  assert.deepEqual(picked, ["Jason", "Alex", "Jouke"]);
});

// -------------------------------------------------- wie krijgt een melding

test("nieuw item: ingedeelden krijgen melding, maker niet", () => {
  const item = klus({ people: ["Alex", "Niels", "Jouke"] });
  const d = diffItem(null, item, "Niels");
  assert.deepEqual(d.assigned, ["Alex", "Jouke"]);
  assert.deepEqual(d.changed, []);
});

test("wijziging: nieuw ingedeelde + bestaande bij tijd/adres/team", () => {
  const before = klus({ people: ["Alex", "Niels"], location: "Molendijk 14, Den Bommel" });
  const after = klus({ people: ["Alex", "Niels", "Derk"], location: "Molendijk 16, Den Bommel" });
  const d = diffItem(before, after, "Niels");
  assert.deepEqual(d.assigned, ["Derk"]);
  assert.deepEqual(d.changed, ["Alex"]);
  assert.deepEqual(d.what, ["adres", "team"]);
});

test("wijziging van alleen notities geeft geen melding", () => {
  const before = klus({ people: ["Alex"], notes: "a" });
  const after = klus({ people: ["Alex"], notes: "b" });
  const d = diffItem(before, after, null);
  assert.deepEqual(d.changed, []);
  assert.deepEqual(d.assigned, []);
});

test("tekst nieuwe klus zoals in het ontwerp", () => {
  const item = klus({ title: "Woning leeghalen", startDate: "2026-12-14", endDate: "2026-12-16", location: "Voorstraat 12, Middelharnis" });
  const m = assignedMessage(item, "Niels");
  assert.equal(m.title, "Nieuwe klus: Woning leeghalen");
  assert.equal(m.body, "Niels heeft je ingedeeld voor ma 14 - wo 16 dec in Middelharnis. Ben jij erbij?");
  assert.equal(m.data.type, "klus");
});

test("dag van tevoren: niet naar wie 'nee' zei, niet voor afgeronde klus", () => {
  const items = [
    klus({ people: ["Alex", "Niels", "Jouke"], responses: { Jouke: "nee" } }),
    klus({ id: "b".repeat(24), people: ["Derk"], done: true }),
  ];
  const t = dayBeforeTargets(items, "2026-12-03");
  assert.deepEqual(t.map((x) => x.person), ["Alex", "Niels"]);
  const m = dayBeforeMessage(
    klus({ startTime: "08:00", location: "Molendijk 14, Den Bommel", notes: "Sleutel ligt bij de buren." }),
    "2026-12-03"
  );
  assert.equal(m.title, "Morgen: Schuur leeghalen");
  assert.equal(m.body, "Do 08:00 · Molendijk 14, Den Bommel. Sleutel ligt bij de buren.");
});

test("beschikbaarheid leeg: vanaf de 20e de volgende maand", () => {
  const map: AvailabilityMap = new Map();
  // Alex vult heel januari in (zondagen tellen niet mee)
  for (let d = 1; d <= 31; d++) map.set(`Alex|2027-01-${String(d).padStart(2, "0")}`, "beschikbaar");
  // en de komende week
  for (let d = 20; d <= 27; d++) map.set(`Alex|2026-12-${d}`, "onbekend");
  const t = emptyReminderTargets("2026-12-20", map);
  assert.equal(t.find((x) => x.person === "Alex"), undefined);
  const niels = t.find((x) => x.person === "Niels");
  assert.equal(niels?.month, "2027-01");
  assert.equal(niels?.days, 26); // 31 dagen min 5 zondagen
  assert.equal(emptyMessage("Alex", "2027-01").title, "Beschikbaarheid januari");
});

test("beschikbaarheid leeg voor de 20e: alleen komende 7 dagen", () => {
  const map: AvailabilityMap = new Map();
  for (let d = 1; d <= 7; d++) map.set(`Derk|2026-12-0${d}`, "beschikbaar");
  const t = emptyReminderTargets("2026-12-01", map);
  assert.equal(t.find((x) => x.person === "Derk"), undefined);
  assert.equal(t.find((x) => x.person === "Niels")?.month, "2026-12");
});

test("nog niet bekend binnen 3 dagen", () => {
  const map: AvailabilityMap = new Map([
    ["Jason|2026-12-03", "onbekend"],
    ["Jason|2026-12-09", "onbekend"],
    ["Derk|2026-12-02", "beschikbaar"],
  ]);
  assert.deepEqual(unknownSoonTargets("2026-12-01", map), [{ person: "Jason", dates: ["2026-12-03"] }]);
});

test("afspraak-herinnering valt in het juiste venster (Amsterdam-tijd)", () => {
  const item = { kind: "afspraak" as const, startDate: "2026-12-04", startTime: "19:30", reminder: "1u" as const };
  assert.equal(amsterdamToUtc("2026-12-04", "19:30").toISOString(), "2026-12-04T18:30:00.000Z");
  assert.equal(amsterdamToUtc("2026-07-04", "19:30").toISOString(), "2026-07-04T17:30:00.000Z");
  assert.equal(reminderDue(item, new Date("2026-12-04T17:45:00Z")), true);
  assert.equal(reminderDue(item, new Date("2026-12-04T17:00:00Z")), false);
  assert.equal(reminderDue({ ...item, reminder: "geen" }, new Date("2026-12-04T17:45:00Z")), false);
});

// ------------------------------------------------------- invoer en inloggen

test("klant-telefoon en herinnering worden gevalideerd", () => {
  const base = { kind: "afspraak", title: "Teamvergadering", startDate: "2026-12-04", people: ["Alex"] };
  const ok = parseItemInput({ ...base, clientPhone: "06 12345678", reminder: "1u" });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.input.clientPhone, "06 12345678");
    assert.equal(ok.input.reminder, "1u");
    assert.deepEqual(ok.keep, []);
  }
  assert.equal(parseItemInput({ ...base, clientPhone: "bel me" }).ok, false);
  assert.equal(parseItemInput({ ...base, reminder: "1w" }).ok, false);
  // De site stuurt deze velden niet mee: dan blijven ze bewaard.
  const site = parseItemInput(base);
  assert.equal(site.ok && site.keep.includes("clientPhone"), true);
});

test("foutmeldingen zoals de site", () => {
  const r = parseItemInput({ kind: "klus", title: "X", startDate: "2026-12-16", endDate: "2026-12-14", people: [] });
  assert.deepEqual(r, { ok: false, error: "De einddatum ligt vóór de begindatum." });
});

test("Bearer-token uit de header", () => {
  assert.equal(bearerToken("Bearer abc123"), "abc123");
  assert.equal(bearerToken("bearer  xyz "), "xyz");
  assert.equal(bearerToken("Basic abc"), null);
  assert.equal(bearerToken(null), null);
});

test("datumbereik met gewoon streepje", () => {
  assert.equal(formatRange("2026-12-14", "2026-12-16"), "ma 14 - wo 16 dec");
  assert.equal(placeOf("Molendijk 14, Den Bommel"), "Den Bommel");
});

// --- Demo-account (App Review) ---------------------------------------------
// De demo moet strikt gescheiden zijn van de echte planning: een andere
// database en een token dat nooit als teamtoken geldt.

function withEnv(env: Record<string, string | undefined>, fn: () => void) {
  const before = { ...process.env };
  // Let op: process.env.X = undefined zet de string "undefined", dus een
  // sleutel die weg moet, verwijderen we echt.
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    fn();
  } finally {
    for (const key of Object.keys(env)) delete process.env[key];
    Object.assign(process.env, before);
  }
}

test("demo-code geeft scope demo, teamcode geeft scope team", () => {
  withEnv({ PLANNING_PASSWORD: "echt-geheim", PLANNING_DEMO_PASSWORD: "demo-1234" }, () => {
    assert.equal(verifyLogin("echt-geheim"), "team");
    assert.equal(verifyLogin("demo-1234"), "demo");
    assert.equal(verifyLogin("iets-anders"), null);
    // verifyPassword blijft "alleen de echte teamcode".
    assert.equal(verifyPassword("demo-1234"), false);
    assert.equal(verifyPassword("echt-geheim"), true);
  });
});

test("demo-token is niet gelijk aan het teamtoken", () => {
  withEnv({ PLANNING_PASSWORD: "echt-geheim", PLANNING_DEMO_PASSWORD: "demo-1234" }, () => {
    assert.notEqual(sessionToken("team"), sessionToken("demo"));
  });
});

test("zonder demo-code is er geen demo", () => {
  withEnv({ PLANNING_PASSWORD: "echt-geheim", PLANNING_DEMO_PASSWORD: undefined }, () => {
    assert.equal(isDemoConfigured(), false);
    assert.equal(verifyLogin("demo-1234"), null);
  });
});

test("demo-code gelijk aan de teamcode schakelt de demo uit", () => {
  withEnv({ PLANNING_PASSWORD: "zelfde", PLANNING_DEMO_PASSWORD: "zelfde" }, () => {
    assert.equal(isDemoConfigured(), false);
    // De code blijft de echte teamcode, niet de demo.
    assert.equal(verifyLogin("zelfde"), "team");
  });
});

test("demo gebruikt een eigen database", () => {
  withEnv({ MONGODB_DB: "ruimingswerken" }, () => {
    assert.equal(databaseName("team"), "ruimingswerken");
    assert.equal(databaseName("demo"), "ruimingswerken_demo");
    assert.notEqual(databaseName("team"), databaseName("demo"));
  });
});

// --- "Vraag het de planning" (AI) ---------------------------------------
import { buildPlanningContext, cleanAnswer, longDate, parseAskInput } from "@/lib/planning-ask";

test("ask: overzicht per dag groepeert wie er kan", () => {
  const items: PlanningItem[] = [
    {
      id: "1",
      kind: "klus",
      title: "Woning ontruimen",
      location: "Kerkstraat 1, Middelharnis",
      startDate: "2026-12-21",
      endDate: "2026-12-22",
      people: ["Derk"],
      responses: { Derk: "ja" },
    },
  ];
  const text = buildPlanningContext({
    today: "2026-12-04",
    from: "2026-12-19",
    to: "2026-12-21",
    availability: [
      { person: "Alex", date: "2026-12-21", status: "beschikbaar" },
      { person: "Derk", date: "2026-12-21", status: "beschikbaar" },
      { person: "Niels", date: "2026-12-21", status: "ochtend", from: "08:00", to: "12:00" },
      { person: "Jouke", date: "2026-12-21", status: "niet-beschikbaar", note: "tandarts" },
    ],
    items,
  });
  const line = text.split("\n").find((l) => l.startsWith("2026-12-21"))!;
  assert.match(line, /maandag 21 december 2026/);
  assert.match(line, /hele dag beschikbaar: Derk \(al ingepland: klus "Woning ontruimen"\), Alex/);
  assert.match(line, /alleen 's ochtends: Niels \(08:00-12:00\)/);
  assert.match(line, /niet beschikbaar: Jouke \(notitie: "tandarts"\)/);
  assert.match(line, /niet ingevuld: Jason, Maarten/);
  assert.match(text, /2026-12-20 zondag 20 december 2026: zondag/);
  assert.match(text, /\[klus\] "Woning ontruimen" \| maandag 21 december 2026 t\/m dinsdag 22 december 2026/);
});

test("ask: invoer en antwoord opschonen", () => {
  assert.equal(parseAskInput({ question: "  " }).ok, false);
  assert.equal(parseAskInput({ question: "x".repeat(501) }).ok, false);
  const ok = parseAskInput({ question: "Wie kan er?", history: [{ role: "system", content: "x" }, { role: "user", content: "hoi" }] });
  assert.ok(ok.ok && ok.history.length === 1 && ok.question === "Wie kan er?");
  assert.equal(cleanAnswer("**Alex** kan\n* Derk\n\n\n\nklaar"), "Alex kan\n- Derk\n\nklaar");
  assert.equal(longDate("2026-12-21"), "maandag 21 december 2026");
});
