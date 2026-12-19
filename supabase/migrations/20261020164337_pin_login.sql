-- PIN-only sign-in: the PIN alone identifies the user.
--
-- Supabase Auth keeps the PIN as a salted bcrypt password, which cannot be
-- searched. pin_logins stores a keyed hash (HMAC-SHA256 with the PIN_PEPPER
-- secret) that can be looked up, and its unique index guarantees no two users
-- share a PIN. Only the service role (pin-login Edge Function, admin scripts)
-- can read these tables. See frontend/scripts/create-user.ts.

-- Optional real email for the user (also used as their Supabase Auth email).
alter table public.profiles
  add column email text unique
  check (email is null or email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$');

create table public.pin_logins (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  pin_hash   text not null unique check (pin_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);

comment on table public.pin_logins is 'HMAC of each user''s PIN for PIN-only sign-in. Service role only.';

-- Failed sign-in attempts, for rate limiting by IP and overall.
create table public.pin_login_failures (
  id         bigint generated always as identity primary key,
  ip         text not null,
  created_at timestamptz not null default now()
);

create index pin_login_failures_ip_time_idx on public.pin_login_failures (ip, created_at);
create index pin_login_failures_time_idx on public.pin_login_failures (created_at);

comment on table public.pin_login_failures is 'Failed PIN sign-ins, kept for about a day. Service role only.';

-- RLS on with no policies: anon and authenticated can never read these rows.
alter table public.pin_logins enable row level security;
alter table public.pin_login_failures enable row level security;

revoke all on public.pin_logins, public.pin_login_failures from anon, authenticated;
grant all on public.pin_logins, public.pin_login_failures to service_role;
