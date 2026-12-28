import { NextRequest } from "next/server";
import { cookies } from "next/headers";

export async function POST(request: NextRequest) {
  const { SITE_PASSWORD, SESSION_SECRET } = process.env;
  if (!SITE_PASSWORD || !SESSION_SECRET) {
    console.error("SITE_PASSWORD and SESSION_SECRET must both be set");
    return Response.json({ error: "Login is not configured" }, { status: 500 });
  }

  const { password } = await request.json();

  if (password !== SITE_PASSWORD) {
    return Response.json({ error: "Incorrect password" }, { status: 401 });
  }

  const cookieStore = await cookies();
  cookieStore.set("savings_session", SESSION_SECRET, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 90, // 90 days
  });

  return Response.json({ ok: true });
}
