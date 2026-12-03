import { getDb, isDatabaseConfigured } from "@/lib/mongodb";
import { sendPush, type PushPlatform } from "@/lib/push-send";
import {
  DEFAULT_SETTINGS,
  type Message,
  type NotifySettings,
} from "@/lib/planning-notify";
import { type PlanningPerson } from "@/data/planning";
import type { PlanningScope } from "@/lib/planning-auth";

// Opslag rond pushmeldingen: toestellen, meldingsinstellingen en een log om
// dubbele meldingen te voorkomen.

export type DeviceDoc = {
  person: PlanningPerson;
  token: string;
  platform: PushPlatform;
  updatedAt: Date;
};

export type SettingsDoc = NotifySettings & { person: PlanningPerson; updatedAt: Date };

type LogDoc = { key: string; person: PlanningPerson; kind: string; sentAt: Date };

export async function devicesCollection(scope: PlanningScope) {
  return (await getDb(scope)).collection<DeviceDoc>("planning_devices");
}

export async function settingsCollection(scope: PlanningScope) {
  return (await getDb(scope)).collection<SettingsDoc>("planning_settings");
}

async function logCollection(scope: PlanningScope) {
  const col = (await getDb(scope)).collection<LogDoc>("planning_push_log");
  await col.createIndex({ key: 1 }, { unique: true }).catch(() => {});
  // Na 60 dagen mag het log weg.
  await col.createIndex({ sentAt: 1 }, { expireAfterSeconds: 60 * 86400 }).catch(() => {});
  return col;
}

export async function getSettings(
  person: PlanningPerson,
  scope: PlanningScope
): Promise<NotifySettings> {
  const doc = await (await settingsCollection(scope)).findOne({ person });
  return {
    notifyEmpty: doc?.notifyEmpty ?? DEFAULT_SETTINGS.notifyEmpty,
    notifyNew: doc?.notifyNew ?? DEFAULT_SETTINGS.notifyNew,
    notifyDayBefore: doc?.notifyDayBefore ?? DEFAULT_SETTINGS.notifyDayBefore,
    notifyChanges: doc?.notifyChanges ?? DEFAULT_SETTINGS.notifyChanges,
  };
}

export async function getAllSettings(
  scope: PlanningScope
): Promise<Map<PlanningPerson, NotifySettings>> {
  const docs = await (await settingsCollection(scope)).find({}).toArray();
  const map = new Map<PlanningPerson, NotifySettings>();
  for (const d of docs) {
    map.set(d.person, {
      notifyEmpty: d.notifyEmpty ?? DEFAULT_SETTINGS.notifyEmpty,
      notifyNew: d.notifyNew ?? DEFAULT_SETTINGS.notifyNew,
      notifyDayBefore: d.notifyDayBefore ?? DEFAULT_SETTINGS.notifyDayBefore,
      notifyChanges: d.notifyChanges ?? DEFAULT_SETTINGS.notifyChanges,
    });
  }
  return map;
}

/**
 * Stuurt [msg] naar alle toestellen van [person]. Met [setting] alleen als die
 * schakelaar aan staat; met [dedupeKey] hooguit één keer per sleutel.
 * Geeft true terug als er (een poging tot) verzending was.
 */
export async function notifyPerson(
  person: PlanningPerson,
  msg: Message,
  opts: {
    scope: PlanningScope;
    setting?: keyof NotifySettings;
    dedupeKey?: string;
    kind?: string;
  }
): Promise<boolean> {
  if (!isDatabaseConfigured()) return false;
  if (opts.setting) {
    const settings = await getSettings(person, opts.scope);
    if (!settings[opts.setting]) return false;
  }
  const devices = await (await devicesCollection(opts.scope)).find({ person }).toArray();
  if (!devices.length) return false;

  if (opts.dedupeKey) {
    try {
      await (await logCollection(opts.scope)).insertOne({
        key: opts.dedupeKey,
        person,
        kind: opts.kind ?? "push",
        sentAt: new Date(),
      });
    } catch {
      return false; // al verstuurd
    }
  }

  const dead = await sendPush(
    devices.map((d) => ({ token: d.token, platform: d.platform })),
    msg
  );
  if (dead.length) {
    await (await devicesCollection(opts.scope)).deleteMany({ token: { $in: dead } });
  }
  return true;
}

export async function notifyPeople(
  people: PlanningPerson[],
  msg: Message,
  opts: { scope: PlanningScope; setting?: keyof NotifySettings; kind?: string }
): Promise<void> {
  await Promise.all(
    people.map((p) => notifyPerson(p, msg, opts).catch((e) => console.error("Push mislukt:", e)))
  );
}
