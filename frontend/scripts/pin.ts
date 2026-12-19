// Shared by the admin scripts (create-user, reset-pin).

import { createHmac, randomInt } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { PIN_LENGTH } from "../lib/auth/username.ts";

export function adminClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secretKey) {
    console.error("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY in frontend/.env.local.");
    process.exit(1);
  }
  return createClient(url, secretKey, { auth: { autoRefreshToken: false, persistSession: false } });
}

function pepper(): string {
  const value = process.env.PIN_PEPPER;
  if (!value) {
    console.error("Set PIN_PEPPER in frontend/.env.local (the same value as the Supabase secret).");
    process.exit(1);
  }
  return value;
}

/** Lookup hash of a PIN. Must match hmacHex() in supabase/functions/pin-login. */
export function pinHash(pin: string): string {
  return createHmac("sha256", pepper()).update(pin).digest("hex");
}

/** A random PIN no other user has. */
export async function generateUniquePin(supabase: SupabaseClient): Promise<{ pin: string; hash: string }> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const pin = randomInt(0, 10 ** PIN_LENGTH).toString().padStart(PIN_LENGTH, "0");
    const hash = pinHash(pin);
    const { count, error } = await supabase
      .from("pin_logins")
      .select("user_id", { count: "exact", head: true })
      .eq("pin_hash", hash);
    if (error) throw new Error(`Could not check PIN uniqueness: ${error.message}`);
    if (count === 0) return { pin, hash };
  }
  throw new Error("Could not find an unused PIN");
}
