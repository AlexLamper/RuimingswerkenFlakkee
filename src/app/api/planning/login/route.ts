import { NextResponse } from "next/server";
import {
  PLANNING_COOKIE,
  PLANNING_COOKIE_MAX_AGE,
  sessionToken,
  verifyLogin,
} from "@/lib/planning-auth";

export async function POST(request: Request) {
  let password = "";
  let wantsToken = false;
  try {
    const body = await request.json();
    password = typeof body?.password === "string" ? body.password : "";
    // De app vraagt het token expliciet op en stuurt het daarna als
    // "Authorization: Bearer"; de site blijft de httpOnly-cookie gebruiken.
    wantsToken = body?.client === "app";
  } catch {
    // Ongeldige JSON valt door naar de foutmelding hieronder.
  }

  const scope = password ? verifyLogin(password) : null;
  if (!scope) {
    // Kleine vertraging maakt brute-forcen onaantrekkelijk.
    await new Promise((resolve) => setTimeout(resolve, 750));
    return NextResponse.json(
      { error: "Onjuiste toegangscode." },
      { status: 401 }
    );
  }

  const token = sessionToken(scope);
  const response = NextResponse.json(
    wantsToken ? { ok: true, token, demo: scope === "demo" } : { ok: true }
  );
  response.cookies.set(PLANNING_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: PLANNING_COOKIE_MAX_AGE,
  });
  return response;
}
