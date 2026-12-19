// Admin script: creates a user with a random, unique 6-digit PIN.
//
//   npm run create-user -- <username> ["Display Name"] [--email name@example.com]
//
// The user signs in with the PIN alone. Supabase Auth stores it as a bcrypt
// password hash, and pin_logins stores an HMAC of it so pin-login can find
// the user. The plain PIN is printed once here and never stored.

import {
  normalizeUsername,
  USERNAME_PATTERN,
  usernameToEmail,
} from "../lib/auth/username.ts";
import { adminClient, generateUniquePin } from "./pin.ts";

const USAGE = 'Usage: npm run create-user -- <username> ["Display Name"] [--email name@example.com]';
const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

const args = process.argv.slice(2);
const emailFlag = args.indexOf("--email");
const rawEmail = emailFlag === -1 ? undefined : args[emailFlag + 1];
if (emailFlag !== -1) args.splice(emailFlag, 2);
const [rawUsername, rawDisplayName] = args;

if (!rawUsername) {
  console.error(USAGE);
  process.exit(1);
}

const username = normalizeUsername(rawUsername);
if (!USERNAME_PATTERN.test(username)) {
  console.error("Username must be 3-32 characters: lowercase letters, digits or underscore.");
  process.exit(1);
}
const displayName = (rawDisplayName ?? rawUsername).trim();

const email = rawEmail?.trim().toLowerCase();
if (emailFlag !== -1 && (!email || !EMAIL_PATTERN.test(email))) {
  console.error(`Invalid email. ${USAGE}`);
  process.exit(1);
}

const supabase = adminClient();
const { pin, hash } = await generateUniquePin(supabase);

const { data: created, error: createError } = await supabase.auth.admin.createUser({
  // Without a real email, Supabase Auth gets a made-up one that never receives mail.
  email: email ?? usernameToEmail(username),
  password: pin,
  email_confirm: true,
  app_metadata: { username },
});
if (createError || !created.user) {
  console.error("Could not create auth user:", createError?.message);
  process.exit(1);
}
const userId = created.user.id;

const { error: profileError } = await supabase
  .from("profiles")
  .insert({ user_id: userId, username, display_name: displayName, email: email ?? null });
const { error: pinError } = profileError
  ? { error: null }
  : await supabase.from("pin_logins").insert({ user_id: userId, pin_hash: hash });

if (profileError || pinError) {
  // Roll back (profile and pin_logins cascade) so the command can be retried.
  await supabase.auth.admin.deleteUser(userId);
  console.error("Could not create user (rolled back):", (profileError ?? pinError)?.message);
  process.exit(1);
}

console.log("\nUser created. Share the PIN; it cannot be shown again.\n");
console.log(`  Username: ${username}`);
if (email) console.log(`  Email:    ${email}`);
console.log(`  PIN:      ${pin}\n`);
