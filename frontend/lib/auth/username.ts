// Supabase Auth needs an email, so users created without one get a made-up
// address from their username that is never used for mail (scripts/create-user.ts).

export const USERNAME_PATTERN = /^[a-z0-9_]{3,32}$/;
export const PIN_LENGTH = 6;

export function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

export function usernameToEmail(username: string): string {
  const domain = process.env.NEXT_PUBLIC_AUTH_EMAIL_DOMAIN || "voice-agent.local";
  return `${normalizeUsername(username)}@${domain}`;
}
