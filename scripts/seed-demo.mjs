// Vult de demo-database met verzonnen planning, voor App Review van Apple en
// Google. De demo staat in een eigen database (<MONGODB_DB>_demo) en raakt de
// echte planning nooit.
//
// Draaien:
//   MONGODB_URI="..." node scripts/seed-demo.mjs
//
// Het script is idempotent: het wist de demo-database en vult hem opnieuw.
// Draai het opnieuw als de review lang duurt, zodat de data weer bij "vandaag"
// staat. Met --keep blijft bestaande data staan en wordt alleen aangevuld.

import { MongoClient } from "mongodb";

const uri = process.env.MONGODB_URI;
if (!uri) {
  console.error("MONGODB_URI ontbreekt. Zet hem in de omgeving en probeer opnieuw.");
  process.exit(1);
}
const base = process.env.MONGODB_DB || "ruimingswerken";
const dbName = `${base}_demo`;
const keep = process.argv.includes("--keep");

// Zelfde namen als het echte team: de app toont deze lijst op het
// startscherm en valideert erop. De gegevens eronder zijn verzonnen.
const PEOPLE = ["Niels", "Derk", "Jason", "Jouke", "Maarten", "Alex"];

const pad = (n) => String(n).padStart(2, "0");
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = new Date();
today.setHours(12, 0, 0, 0);
const day = (offset) => {
  const d = new Date(today);
  d.setDate(d.getDate() + offset);
  return d;
};
// Op zondag wordt niet gewerkt; schuif zo'n dag een dag op.
const workday = (offset) => {
  let d = day(offset);
  if (d.getDay() === 0) d = day(offset + 1);
  return iso(d);
};

const item = (o) => ({
  responses: {},
  ...o,
  lastDate: o.endDate ?? o.startDate,
  updatedAt: new Date(),
});

const items = [
  item({
    kind: "klus",
    title: "Woning leegruimen na verhuizing",
    client: "Fam. de Waal",
    location: "Molenweg 12, Sommelsdijk",
    startDate: workday(1),
    startTime: "08:00",
    endTime: "16:00",
    people: ["Niels", "Derk"],
    responses: { Niels: "ja", Derk: "ja" },
    notes: "Container staat al op de oprit. Sleutel bij de buren op nummer 14.",
    clientPhone: "0187 123456",
    createdBy: "Alex",
  }),
  item({
    kind: "klus",
    title: "Schuur slopen en afvoeren",
    client: "Dhr. Kraaijeveld",
    location: "Zuiddijk 4, Middelharnis",
    startDate: workday(2),
    endDate: workday(3),
    startTime: "07:30",
    endTime: "17:00",
    people: ["Jason", "Jouke", "Maarten"],
    responses: { Jason: "ja", Jouke: "ja", Maarten: "misschien" },
    notes: "Asbestvrij verklaard. Grote container nodig.",
    createdBy: "Alex",
  }),
  item({
    kind: "klus",
    title: "Tuin opruimen en snoeiafval afvoeren",
    client: "Mevr. Stolk",
    location: "Beatrixlaan 31, Dirksland",
    startDate: workday(4),
    startTime: "09:00",
    endTime: "14:00",
    people: [],
    notes: "Nog niemand ingedeeld; wie kan?",
    createdBy: "Niels",
  }),
  item({
    kind: "klus",
    title: "Inboedel ophalen zolder",
    client: "Fam. Tanis",
    location: "Voorstraat 88, Stellendam",
    startDate: workday(6),
    startTime: "08:30",
    endTime: "12:00",
    people: ["Alex", "Derk"],
    responses: { Alex: "ja" },
    createdBy: "Derk",
  }),
  item({
    kind: "afspraak",
    title: "Bezichtiging en offerte bespreken",
    client: "Dhr. van Es",
    location: "Havenkade 2, Ouddorp",
    startDate: workday(2),
    startTime: "19:00",
    endTime: "20:00",
    people: ["Alex", "Niels"],
    responses: { Alex: "ja", Niels: "misschien" },
    reminder: "1u",
    createdBy: "Alex",
  }),
  item({
    kind: "afspraak",
    title: "Teamoverleg planning volgende week",
    location: "Loods, Middelharnis",
    startDate: workday(5),
    startTime: "17:30",
    endTime: "18:30",
    people: PEOPLE,
    responses: { Alex: "ja", Niels: "ja", Derk: "ja", Jason: "misschien" },
    reminder: "1d",
    createdBy: "Alex",
  }),
  // Twee afgeronde klussen, zodat "Geweest" en het maandoverzicht in het
  // profiel gevuld zijn.
  item({
    kind: "klus",
    title: "Garage leegruimen",
    client: "Dhr. Hameeteman",
    location: "Industrieweg 7, Middelharnis",
    startDate: workday(-3),
    startTime: "08:00",
    endTime: "15:00",
    people: ["Niels", "Jason"],
    responses: { Niels: "ja", Jason: "ja" },
    done: true,
    doneAt: new Date(day(-3)).toISOString(),
    createdBy: "Alex",
  }),
  item({
    kind: "klus",
    title: "Puin afvoeren verbouwing",
    client: "Bouwbedrijf Noordzij",
    location: "Nieuwstraat 19, Sommelsdijk",
    startDate: workday(-6),
    startTime: "07:30",
    endTime: "16:30",
    people: ["Derk", "Maarten", "Jouke"],
    responses: { Derk: "ja", Maarten: "ja", Jouke: "ja" },
    done: true,
    doneAt: new Date(day(-6)).toISOString(),
    createdBy: "Niels",
  }),
];

// Beschikbaarheid voor de komende vier weken. Een vast patroon per persoon,
// met een paar gaten zodat het scherm er echt uitziet (en "nog niet bekend"
// en lege dagen ook voorkomen).
const availability = [];
const PATTERN = {
  Niels: ["beschikbaar", "beschikbaar", "beschikbaar", "ochtend", "beschikbaar", "niet-beschikbaar"],
  Derk: ["beschikbaar", "avond", "beschikbaar", "beschikbaar", "onbekend", "beschikbaar"],
  Jason: ["ochtend", "beschikbaar", "beschikbaar", "niet-beschikbaar", "beschikbaar", "beschikbaar"],
  Jouke: ["beschikbaar", "beschikbaar", "onbekend", "beschikbaar", "beschikbaar", "ochtend"],
  Maarten: ["niet-beschikbaar", "beschikbaar", "beschikbaar", "beschikbaar", "avond", "beschikbaar"],
  Alex: ["beschikbaar", "beschikbaar", "avond", "beschikbaar", "beschikbaar", "onbekend"],
};
for (let offset = 0; offset < 28; offset += 1) {
  const d = day(offset);
  if (d.getDay() === 0) continue; // zondag
  for (const person of PEOPLE) {
    // Een paar dagen bewust leeglaten, zodat de herinnering "beschikbaarheid
    // nog leeg" ook iets te doen heeft.
    if (offset > 20 && (offset + person.length) % 3 === 0) continue;
    const status = PATTERN[person][(offset + person.length) % 6];
    const doc = { person, date: iso(d), status, updatedAt: new Date() };
    if (status === "ochtend") Object.assign(doc, { from: "07:00", to: "12:30" });
    if (status === "avond") Object.assign(doc, { from: "17:00", to: "21:00" });
    availability.push(doc);
  }
}

const client = new MongoClient(uri);
try {
  await client.connect();
  const db = client.db(dbName);

  if (!keep) {
    for (const name of ["planning_items", "planning_availability", "planning_devices", "planning_settings", "planning_push_log"]) {
      await db.collection(name).deleteMany({});
    }
  }

  await db.collection("planning_items").insertMany(items);
  await db.collection("planning_availability").insertMany(availability);

  console.log(`Demo-database "${dbName}" gevuld:`);
  console.log(`  ${items.length} klussen en afspraken`);
  console.log(`  ${availability.length} beschikbaarheidsdagen`);
  console.log(`  vandaag = ${iso(today)}`);
} finally {
  await client.close();
}
