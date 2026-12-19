-- DUMMY DATA FOR LOCAL TESTING ONLY. Never run this against production.
-- Fills every guide's listing fields, paces, highlights, vehicle pricing and reviews.
-- Only fills what is empty, so it can be run more than once.
begin;

-- 0. Needs the listing fields migration; adds the reviews table and highlight columns if missing.
do $$
begin
  if to_regclass('public.paces') is null then
    raise exception 'Run supabase/migrations/20261218090000_guide_listing_fields.sql first.';
  end if;
end;
$$;

alter table public.guides
  add column if not exists industry_experience text
    check (char_length(industry_experience) between 1 and 1000),
  add column if not exists local_knowledge text
    check (char_length(local_knowledge) between 1 and 1000);

create table if not exists public.guide_reviews (
  id uuid primary key default gen_random_uuid(),
  guide_user_id uuid not null references public.guides (user_id) on delete cascade,
  reviewer_name text not null check (char_length(reviewer_name) between 1 and 100),
  platform text check (char_length(platform) between 1 and 100),
  review_text text not null check (char_length(review_text) between 1 and 3000),
  rating smallint check (rating between 1 and 5),
  reviewed_on date not null,
  is_published boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists guide_reviews_guide_published_idx
  on public.guide_reviews (guide_user_id, reviewed_on desc) where is_published;
drop trigger if exists guide_reviews_set_updated_at on public.guide_reviews;
create trigger guide_reviews_set_updated_at before update on public.guide_reviews
  for each row execute function public.set_updated_at();
alter table public.guide_reviews enable row level security;
revoke all on public.guide_reviews from anon, authenticated;
grant all on public.guide_reviews to service_role;

-- 1. Every guide, numbered, so the dummy values vary from guide to guide.
create temporary table dummy_guides on commit drop as
select g.user_id,
       u.first_name,
       u.last_name,
       coalesce(g.base_region, 'Colombo') as city,
       g.reference_number,
       row_number() over (order by g.created_at, g.user_id) as n
from public.guides g
join public.users u on u.id = g.user_id;

-- 2. Slugs from names, the same rule the site uses: the reference number is added on a clash.
with base as (
  select d.user_id,
         trim(both '-' from regexp_replace(lower(d.first_name || ' ' || d.last_name), '[^a-z0-9]+', '-', 'g')) as slug,
         coalesce(d.reference_number::text, left(d.user_id::text, 8)) as ref
  from dummy_guides d
  join public.guides g on g.user_id = d.user_id
  where g.slug is null
),
checked as (
  select b.user_id,
         case
           when b.slug = '' then 'guide-' || b.ref
           when count(*) over (partition by b.slug) > 1
             or exists (select 1 from public.guides o where o.slug = b.slug) then b.slug || '-' || b.ref
           else b.slug
         end as slug
  from base b
)
update public.guides g
set slug = c.slug
from checked c
where g.user_id = c.user_id;

-- 3. Experience level (only guides still on the default), bio and the two highlights.
update public.guides g
set experience_level_key = case
      when g.experience_level_key = 'introduced'
        then (array['signature', 'trusted', 'introduced'])[1 + (d.n % 3)::int]
      else g.experience_level_key
    end,
    guide_description = coalesce(g.guide_description, format(
      'Hi, I''m %s, a driver-guide based in %s. I love showing travellers the island''s temples, '
      || 'tea country and beaches, and I keep every journey safe, comfortable and relaxed.',
      d.first_name, d.city)),
    industry_experience = coalesce(g.industry_experience, format(
      'Holds a Sri Lanka Tourism (SLTDA) chauffeur tourist guide licence and is First-Aid certified. '
      || 'A chauffeur-guide since %s.', 2008 + (d.n % 14)::int)),
    local_knowledge = coalesce(g.local_knowledge, format(
      'Based in %s, and knows the roads, the quiet viewpoints and the best places to stop for lunch around it.',
      d.city))
from dummy_guides d
where g.user_id = d.user_id;

-- 4. Paces, for guides that have none.
insert into public.guide_paces (guide_user_id, pace_key)
select d.user_id, p.pace_key
from dummy_guides d
cross join lateral unnest(case (d.n % 4)::int
    when 0 then array['classic', 'balanced']
    when 1 then array['balanced', 'unhurried']
    when 2 then array['classic']
    else array['balanced']
  end) as p(pace_key)
where not exists (select 1 from public.guide_paces x where x.guide_user_id = d.user_id);

-- 5. Vehicle luggage and prices, by category.
update public.vehicles v
set luggage = coalesce(v.luggage, format('%s Checked & %s Cabin',
      coalesce(v.max_passengers, 2), coalesce(v.max_passengers, 2))),
    daily_price_usd = coalesce(v.daily_price_usd, round((case v.category_key
        when 'sedan' then 65 when 'suv' then 85 when 'van' then 95 when 'mini_coach' then 150 else 70
      end + (d.n % 5) * 2.5)::numeric, 2)),
    per_km_rate_usd = coalesce(v.per_km_rate_usd, case v.category_key
        when 'sedan' then 0.45 when 'suv' then 0.55 when 'van' then 0.64 when 'mini_coach' then 0.90 else 0.50
      end)
from dummy_guides d
where v.guide_user_id = d.user_id;

-- 6. Three published reviews each, for guides that have none.
insert into public.guide_reviews
  (guide_user_id, reviewer_name, platform, review_text, rating, reviewed_on, is_published)
select d.user_id,
       (array['Sarah Whitfield', 'Lukas Becker', 'Priya Raman', 'Tom Hughes', 'Emma Laurent',
              'Kenji Sato', 'Anna Kowalski', 'Daniel Ortiz', 'Grace Mensah'])[1 + ((d.n * 3 + r.k) % 9)::int],
       r.platform,
       replace(r.review_text, '{name}', d.first_name),
       case when (d.n + r.k) % 4 = 0 then 4 else 5 end,
       date '2026-11-30' - ((d.n * 11 + r.k * 45) % 330)::int,
       true
from dummy_guides d
cross join (values
  (0, 'Trustpilot',
   '{name} was a wonderful guide. Always on time, knew the best hour to visit every site, and the car was spotless.'),
  (1, 'Travel Lanka Compass',
   'Safe, calm driving and great local tips. {name} found us places we would never have found ourselves.'),
  (2, null,
   'Very friendly and flexible when we changed our plans. We would happily travel with {name} again.')
) as r(k, platform, review_text)
where not exists (select 1 from public.guide_reviews x where x.guide_user_id = d.user_id);

-- 7. Check before committing.
select u.first_name || ' ' || u.last_name as guide,
       g.status, g.slug, g.experience_level_key,
       (select string_agg(p.pace_key, ', ') from public.guide_paces p where p.guide_user_id = g.user_id) as paces,
       v.luggage, v.daily_price_usd, v.per_km_rate_usd,
       (select count(*) from public.guide_reviews r where r.guide_user_id = g.user_id and r.is_published) as reviews,
       (select round(avg(r.rating), 1) from public.guide_reviews r where r.guide_user_id = g.user_id and r.is_published) as public_rating
from public.guides g
join public.users u on u.id = g.user_id
left join public.vehicles v on v.guide_user_id = g.user_id
order by guide;

commit;