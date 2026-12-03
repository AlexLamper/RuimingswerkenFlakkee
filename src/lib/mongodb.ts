import { MongoClient, type Db } from "mongodb";
import type { PlanningScope } from "@/lib/planning-auth";

// Hergebruik de client over hot-reloads (dev) en tussen route-invocaties
// (serverless), anders lekt elke request een nieuwe verbinding.
const globalForMongo = globalThis as unknown as {
  _mongoClientPromise?: Promise<MongoClient>;
};

export function isDatabaseConfigured(): boolean {
  return Boolean(process.env.MONGODB_URI);
}

async function getClient(): Promise<MongoClient> {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error(
      "MONGODB_URI ontbreekt. Zet de connection string in .env.local en in de Vercel-omgeving."
    );
  }
  if (!globalForMongo._mongoClientPromise) {
    globalForMongo._mongoClientPromise = new MongoClient(uri)
      .connect()
      .catch((error) => {
        // Mislukte verbinding niet cachen, anders blijft elke volgende
        // request dezelfde afgewezen promise teruggeven.
        globalForMongo._mongoClientPromise = undefined;
        throw error;
      });
  }
  return globalForMongo._mongoClientPromise;
}

export function databaseName(scope: PlanningScope): string {
  // Databasenaam mag ook in de URI staan; "ruimingswerken" is de fallback.
  const base = process.env.MONGODB_DB || "ruimingswerken";
  // De demo staat in een eigen database naast de echte. Zo kan een
  // App Review-tester alles doen (klussen aanmaken, wijzigen, verwijderen)
  // zonder de planning van het team te raken.
  return scope === "demo" ? `${base}_demo` : base;
}

// `scope` is expres verplicht: zo dwingt de compiler elke aanroep om te
// kiezen tussen de echte planning en de demo, in plaats van stilletjes op de
// echte uit te komen.
export async function getDb(scope: PlanningScope): Promise<Db> {
  const client = await getClient();
  return client.db(databaseName(scope));
}
