-- People the user talks about, and the spoken forms ("aliases") of their names.
-- The roster is added to each voice session's instructions so the agent knows
-- who "Amma" or "Kasun" is and whether they are a personal or work contact.

create table public.people (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  display_name      text not null check (length(trim(display_name)) between 1 and 80),
  relationship_type text not null check (relationship_type in ('personal', 'professional')),
  relationship      text not null check (length(trim(relationship)) between 1 and 60),
  created_at        timestamptz not null default now(),
  -- Target for the composite foreign key on person_aliases.
  unique (id, user_id)
);

create unique index people_user_name_key on public.people (user_id, lower(display_name));

comment on table public.people is 'People a user refers to in conversation. Max 5 per user (enforced by trigger).';

create table public.person_aliases (
  id         uuid primary key default gen_random_uuid(),
  person_id  uuid not null,
  user_id    uuid not null default auth.uid(),
  alias      text not null check (length(trim(alias)) between 1 and 60),
  source     text not null check (source in ('voice', 'typed')),
  created_at timestamptz not null default now(),
  -- An alias can only belong to a person owned by the same user.
  foreign key (person_id, user_id) references public.people (id, user_id) on delete cascade
);

create unique index person_aliases_person_alias_key on public.person_aliases (person_id, lower(alias));
create index person_aliases_user_id_idx on public.person_aliases (user_id);

comment on table public.person_aliases is 'How the user pronounces/refers to a person, captured by voice or typed. Max 10 per person.';

-- Limits keep the session prompt small. Keep MAX_PEOPLE / MAX_ALIASES in
-- frontend/lib/people.ts in sync with these numbers.
create function public.enforce_people_limit()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Serialize inserts per user so two concurrent requests cannot both pass the check.
  perform pg_advisory_xact_lock(hashtextextended('people:' || new.user_id::text, 0));
  if (select count(*) from public.people where user_id = new.user_id) >= 5 then
    raise exception 'You can add up to 5 people.' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger people_limit
  before insert on public.people
  for each row execute function public.enforce_people_limit();

create function public.enforce_alias_limit()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('aliases:' || new.person_id::text, 0));
  if (select count(*) from public.person_aliases where person_id = new.person_id) >= 10 then
    raise exception 'A person can have up to 10 name variations.' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger person_aliases_limit
  before insert on public.person_aliases
  for each row execute function public.enforce_alias_limit();

-- Trigger functions are not meant to be called directly.
revoke execute on function public.enforce_people_limit() from public, anon, authenticated;
revoke execute on function public.enforce_alias_limit() from public, anon, authenticated;

alter table public.people enable row level security;
alter table public.person_aliases enable row level security;

-- New tables are not exposed to the Data API automatically, so grant explicitly.
revoke all on public.people, public.person_aliases from anon, authenticated;
grant select, insert, update, delete on public.people, public.person_aliases to authenticated;
grant all on public.people, public.person_aliases to service_role;

create policy "Users can read their own people"
  on public.people for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can add their own people"
  on public.people for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users can update their own people"
  on public.people for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users can delete their own people"
  on public.people for delete to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can read their own aliases"
  on public.person_aliases for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can add their own aliases"
  on public.person_aliases for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users can update their own aliases"
  on public.person_aliases for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users can delete their own aliases"
  on public.person_aliases for delete to authenticated
  using ((select auth.uid()) = user_id);
