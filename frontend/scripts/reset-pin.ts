// Admin script: gives an existing user a new random, unique PIN.
//
//   npm run reset-pin -- <username>
//
// Also used once for users created before PIN-only sign-in existed.

import { normalizeUsername } from "../lib/auth/username.ts";
import { adminClient, generateUniquePin } from "./pin.ts";

const [rawUsername] = process.argv.slice(2);
if (!rawUsername) {
  console.error("Usage: npm run reset-pin -- <username>");
  process.exit(1);
}
const username = normalizeUsername(rawUsername);

const supabase = adminClient();
const { data: profile, error: profileError } = await supabase
  .from("profiles")
  .select("user_id")
  .eq("username", username)
  .maybeSingle();
if (profileError || !profile) {
  console.error(`No user named "${username}".`, profileError?.message ?? "");
  process.exit(1);
}

const { pin, hash } = await generateUniquePin(supabase);

const { error: authError } = await supabase.auth.admin.updateUserById(profile.user_id, { password: pin });
if (authError) {
  console.error("Could not update the PIN:", authError.message);
  process.exit(1);
}
const { error: pinError } = await supabase
  .from("pin_logins")
  .upsert({ user_id: profile.user_id, pin_hash: hash, created_at: new Date().toISOString() });
if (pinError) {
  console.error("PIN changed in Auth but the lookup was not saved; run this again:", pinError.message);
  process.exit(1);
}

console.log(`\nNew PIN for ${username}: ${pin}\nThe old PIN no longer works.\n`);
