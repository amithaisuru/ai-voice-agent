-- Tasks the voice agent captures from conversation, split into personal and work.
-- Written by the agent-tool Edge Function (as the signed-in user, so RLS applies)
-- and read by the app. See docs/TASKS.md.

create table public.tasks (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title        text not null check (length(trim(title)) between 1 and 120),
  notes        text check (length(notes) <= 500),
  category     text not null check (category in ('personal', 'work')),
  status       text not null default 'open' check (status in ('open', 'done')),
  priority     text not null default 'normal' check (priority in ('normal', 'high')),
  due_date     date,
  due_time     time,
  location     text check (length(location) <= 120),
  person_id    uuid,
  source       text not null default 'voice' check (source in ('voice', 'app')),
  completed_at timestamptz,
  deleted_at   timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  -- A task can only link to the same user's people; removing the person keeps the task.
  foreign key (person_id, user_id) references public.people (id, user_id) on delete set null (person_id),
  -- A time without a day is meaningless.
  check (due_time is null or due_date is not null)
);

comment on table public.tasks is 'Personal and work tasks captured by the voice agent. Soft-deleted via deleted_at.';

create index tasks_user_status_due_idx on public.tasks (user_id, status, due_date)
  where deleted_at is null;
create index tasks_user_category_idx on public.tasks (user_id, category)
  where deleted_at is null;

create function public.set_tasks_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger tasks_updated_at
  before update on public.tasks
  for each row execute function public.set_tasks_updated_at();

-- Caps open tasks so a misbehaving agent loop cannot flood the table.
create function public.enforce_open_tasks_limit()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('tasks:' || new.user_id::text, 0));
  if (
    select count(*) from public.tasks
    where user_id = new.user_id and status = 'open' and deleted_at is null
  ) >= 200 then
    raise exception 'You can have up to 200 open tasks.' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger tasks_open_limit
  before insert on public.tasks
  for each row execute function public.enforce_open_tasks_limit();

-- Trigger functions are not meant to be called directly.
revoke execute on function public.set_tasks_updated_at() from public, anon, authenticated;
revoke execute on function public.enforce_open_tasks_limit() from public, anon, authenticated;

alter table public.tasks enable row level security;

-- New tables are not exposed to the Data API automatically, so grant explicitly.
revoke all on public.tasks from anon, authenticated;
grant select, insert, update, delete on public.tasks to authenticated;
grant all on public.tasks to service_role;

create policy "Users can read their own tasks"
  on public.tasks for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can add their own tasks"
  on public.tasks for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users can update their own tasks"
  on public.tasks for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users can delete their own tasks"
  on public.tasks for delete to authenticated
  using ((select auth.uid()) = user_id);
