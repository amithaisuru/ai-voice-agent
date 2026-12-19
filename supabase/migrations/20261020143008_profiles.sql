-- Profiles: one row per auth user, created by frontend/scripts/create-user.ts.
-- The PIN itself lives in auth.users as Supabase Auth's bcrypt password hash.

create table public.profiles (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  username     text not null unique
               check (username ~ '^[a-z0-9_]{3,32}$'),
  display_name text not null check (length(display_name) between 1 and 80),
  created_at   timestamptz not null default now()
);

comment on table public.profiles is 'App profile for each user. Login is username + PIN via Supabase Auth.';

alter table public.profiles enable row level security;

-- New tables are not exposed to the Data API automatically, so grant explicitly.
-- Users can only read their own profile; writes go through the service role.
revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant all on public.profiles to service_role;

create policy "Users can read their own profile"
  on public.profiles
  for select
  to authenticated
  using ((select auth.uid()) = user_id);
