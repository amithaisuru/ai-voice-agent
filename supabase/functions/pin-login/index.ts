// PIN-only sign-in. The browser sends just the PIN; this function finds the
// user it belongs to, signs them in with Supabase Auth, and returns the session
// for the browser to store (supabase.auth.setSession).
//
// The PIN is looked up by its HMAC (PIN_PEPPER) in pin_logins. Because any
// guessed PIN would open *someone's* account, failed attempts are rate limited
// per IP and overall.

import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";

const PIN_PEPPER = Deno.env.get("PIN_PEPPER");
const PIN_PATTERN = /^\d{6}$/;

const WINDOW_MINUTES = 15;
const MAX_FAILURES_PER_IP = 10;
// Stops a guessing attack spread across many IPs.
const MAX_FAILURES_TOTAL = 100;
// Slows down guessing; also hides whether the lookup or the sign-in failed.
const FAILURE_DELAY_MS = 600;

export default {
  // A publishable key gates this to our own app; there is no user JWT yet.
  fetch: withSupabase({ auth: "publishable:*" }, async (req, ctx) => {
    if (req.method !== "POST") {
      return Response.json({ error: "Method not allowed" }, { status: 405 });
    }
    if (!PIN_PEPPER) {
      console.error("PIN_PEPPER is not set");
      return Response.json({ error: "Server is not configured" }, { status: 500 });
    }

    const body = await req.json().catch(() => null);
    const pin = typeof body?.pin === "string" ? body.pin.trim() : "";
    if (!PIN_PATTERN.test(pin)) {
      return Response.json({ error: "Enter your 6-digit PIN." }, { status: 400 });
    }

    const admin = ctx.supabaseAdmin;
    const ip = clientIp(req);
    const since = new Date(Date.now() - WINDOW_MINUTES * 60_000).toISOString();

    const [perIp, total] = await Promise.all([
      admin.from("pin_login_failures").select("id", { count: "exact", head: true }).eq("ip", ip).gte("created_at", since),
      admin.from("pin_login_failures").select("id", { count: "exact", head: true }).gte("created_at", since),
    ]);
    if (perIp.error || total.error) {
      console.error("Rate limit lookup failed", perIp.error ?? total.error);
      return Response.json({ error: "Sign-in is unavailable right now." }, { status: 503 });
    }
    if ((perIp.count ?? 0) >= MAX_FAILURES_PER_IP || (total.count ?? 0) >= MAX_FAILURES_TOTAL) {
      return Response.json(
        { error: `Too many attempts. Try again in ${WINDOW_MINUTES} minutes.` },
        { status: 429 },
      );
    }

    const fail = async () => {
      await admin.from("pin_login_failures").insert({ ip });
      // Housekeeping: keep about a day of history.
      await admin
        .from("pin_login_failures")
        .delete()
        .lt("created_at", new Date(Date.now() - 24 * 60 * 60_000).toISOString());
      await new Promise((r) => setTimeout(r, FAILURE_DELAY_MS));
      return Response.json({ error: "Invalid PIN." }, { status: 401 });
    };

    const { data: login, error: lookupError } = await admin
      .from("pin_logins")
      .select("user_id")
      .eq("pin_hash", await hmacHex(PIN_PEPPER, pin))
      .maybeSingle();
    if (lookupError) {
      console.error("PIN lookup failed", lookupError);
      return Response.json({ error: "Sign-in is unavailable right now." }, { status: 503 });
    }
    if (!login) return fail();

    const { data: userData, error: userError } = await admin.auth.admin.getUserById(login.user_id);
    const email = userData?.user?.email;
    if (userError || !email) {
      console.error("PIN matched a user without an auth email", login.user_id, userError);
      return fail();
    }

    // Supabase Auth still checks the PIN against its own bcrypt hash.
    const { data: signIn, error: signInError } = await ctx.supabase.auth.signInWithPassword({
      email,
      password: pin,
    });
    if (signInError || !signIn.session) {
      if (signInError?.status === 429) {
        return Response.json({ error: "Too many attempts. Try again later." }, { status: 429 });
      }
      console.error("PIN matched but Supabase sign-in failed", login.user_id, signInError?.message);
      return fail();
    }

    return Response.json({
      access_token: signIn.session.access_token,
      refresh_token: signIn.session.refresh_token,
    });
  }),
};

function clientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return (forwarded || req.headers.get("cf-connecting-ip") || "unknown").slice(0, 64);
}

// Must match pinHash() in frontend/scripts/pin.ts.
async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}
