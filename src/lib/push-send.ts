import { connect, type ClientHttp2Session } from "node:http2";
import { createSign } from "node:crypto";

/**
 * Pushmeldingen voor de RF Team-app, zonder tussenpartij voor iOS:
 *
 * - iOS: rechtstreeks naar Apple (APNs), net als CamTrip en BijbelStudie.
 *   Env: APNS_KEY_ID, APNS_TEAM_ID, APNS_KEY_P8 (inhoud van de .p8),
 *   APNS_BUNDLE_ID (standaard nl.ruimingswerkenflakkee.team), optioneel
 *   APNS_SANDBOX=1 voor debug-builds.
 * - Android: Firebase Cloud Messaging HTTP v1.
 *   Env: FCM_SERVICE_ACCOUNT (JSON van het service-account, ruw of base64).
 *
 * Zonder deze variabelen staat push gewoon uit; de rest blijft werken.
 */

export type PushPlatform = "ios" | "android";
export type PushTarget = { token: string; platform: PushPlatform };
export type PushMessage = {
  title: string;
  body: string;
  data?: Record<string, string>;
};

function b64url(input: Buffer | string) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=+$/, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

// ---------------------------------------------------------------- APNs

let apnsCache: { token: string; issuedAt: number } | null = null;

function apnsJwt(): string | null {
  const keyId = process.env.APNS_KEY_ID;
  const teamId = process.env.APNS_TEAM_ID;
  const p8 = process.env.APNS_KEY_P8?.replace(/\\n/g, "\n");
  if (!keyId || !teamId || !p8) return null;
  // Apple wil het token hooguit elke 20-60 minuten vernieuwd hebben.
  if (apnsCache && Date.now() - apnsCache.issuedAt < 40 * 60 * 1000) {
    return apnsCache.token;
  }
  const iat = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "ES256", kid: keyId }));
  const claims = b64url(JSON.stringify({ iss: teamId, iat }));
  const signer = createSign("SHA256");
  signer.update(`${header}.${claims}`);
  const sig = signer.sign({ key: p8, dsaEncoding: "ieee-p1363" });
  apnsCache = { token: `${header}.${claims}.${b64url(sig)}`, issuedAt: Date.now() };
  return apnsCache.token;
}

function apnsSendOne(
  session: ClientHttp2Session,
  deviceToken: string,
  jwt: string,
  payload: object
): Promise<{ status: number; reason?: string }> {
  return new Promise((resolve) => {
    const req = session.request({
      ":method": "POST",
      ":path": `/3/device/${deviceToken}`,
      authorization: `bearer ${jwt}`,
      "apns-topic": process.env.APNS_BUNDLE_ID ?? "nl.ruimingswerkenflakkee.team",
      "apns-push-type": "alert",
      "apns-priority": "10",
      "content-type": "application/json",
    });
    let status = 0;
    let body = "";
    req.on("response", (h) => (status = Number(h[":status"])));
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let reason: string | undefined;
      try {
        reason = body ? (JSON.parse(body) as { reason?: string }).reason : undefined;
      } catch {}
      resolve({ status, reason });
    });
    req.on("error", () => resolve({ status: 0 }));
    req.end(JSON.stringify(payload));
  });
}

async function sendApns(tokens: string[], msg: PushMessage): Promise<string[]> {
  const jwt = apnsJwt();
  if (!jwt || !tokens.length) return [];
  const payload = {
    aps: { alert: { title: msg.title, body: msg.body }, sound: "default" },
    ...msg.data,
  };
  const host =
    process.env.APNS_SANDBOX === "1"
      ? "https://api.sandbox.push.apple.com"
      : "https://api.push.apple.com";
  const session = connect(host);
  session.on("error", () => {});
  try {
    const results = await Promise.all(
      tokens.map((t) => apnsSendOne(session, t, jwt, payload))
    );
    return tokens.filter(
      (_, i) =>
        results[i].status === 410 ||
        results[i].reason === "BadDeviceToken" ||
        results[i].reason === "Unregistered"
    );
  } finally {
    session.close();
  }
}

// ----------------------------------------------------------------- FCM

type ServiceAccount = { project_id: string; client_email: string; private_key: string };
let fcmCache: { token: string; expiresAt: number } | null = null;

function serviceAccount(): ServiceAccount | null {
  const raw = process.env.FCM_SERVICE_ACCOUNT?.trim();
  if (!raw) return null;
  try {
    const json = raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
    const sa = JSON.parse(json) as ServiceAccount;
    return sa.project_id && sa.client_email && sa.private_key ? sa : null;
  } catch {
    return null;
  }
}

async function fcmAccessToken(sa: ServiceAccount): Promise<string | null> {
  if (fcmCache && Date.now() < fcmCache.expiresAt) return fcmCache.token;
  const iat = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
      iat,
      exp: iat + 3600,
    })
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  const assertion = `${header}.${claims}.${b64url(signer.sign(sa.private_key.replace(/\\n/g, "\n")))}`;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) return null;
  fcmCache = {
    token: data.access_token,
    expiresAt: Date.now() + ((data.expires_in ?? 3600) - 300) * 1000,
  };
  return fcmCache.token;
}

async function sendFcm(tokens: string[], msg: PushMessage): Promise<string[]> {
  const sa = serviceAccount();
  if (!sa || !tokens.length) return [];
  const access = await fcmAccessToken(sa);
  if (!access) return [];
  const url = `https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`;
  const results = await Promise.all(
    tokens.map(async (token) => {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { authorization: `Bearer ${access}`, "content-type": "application/json" },
          body: JSON.stringify({
            message: {
              token,
              notification: { title: msg.title, body: msg.body },
              data: msg.data ?? {},
              android: {
                priority: "HIGH",
                notification: { channel_id: "rf_team", sound: "default" },
              },
            },
          }),
        });
        if (res.ok) return false;
        const text = await res.text();
        return res.status === 404 || /UNREGISTERED|INVALID_ARGUMENT/.test(text);
      } catch {
        return false;
      }
    })
  );
  return tokens.filter((_, i) => results[i]);
}

export function pushConfigured(): { ios: boolean; android: boolean } {
  let ios = false;
  try {
    ios = apnsJwt() !== null;
  } catch {}
  return { ios, android: serviceAccount() !== null };
}

/** Verstuurt naar alle targets; geeft de tokens terug die niet meer bestaan. */
export async function sendPush(targets: PushTarget[], msg: PushMessage): Promise<string[]> {
  const ios = targets.filter((t) => t.platform === "ios").map((t) => t.token);
  const android = targets.filter((t) => t.platform === "android").map((t) => t.token);
  const [deadIos, deadAndroid] = await Promise.all([
    sendApns(ios, msg).catch(() => []),
    sendFcm(android, msg).catch(() => []),
  ]);
  return [...deadIos, ...deadAndroid];
}
