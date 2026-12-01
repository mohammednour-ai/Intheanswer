-- Crawler opt-out by form (owner's decision of 30 November 2026).
--
-- Two ways to keep our crawler off a site, both explained on /bot: a Disallow
-- for our user agent in robots.txt, and a short form (website address,
-- optional email). The form is honoured at once, with no verification. An
-- opt-out stops every test and all outreach to that clinic, and its recordings
-- and clips are deleted within 7 days. Lifting one needs a request from an
-- address at that domain, and only the owner can do it.
--
-- This file adds what the form needs to keep: who asked, when the recordings
-- must be gone and when they were, and a log that outlives a lifted opt-out.
-- Additive only; nothing is dropped.

alter table crawler_optouts
  add column if not exists email text,                                  -- the address typed in the form, when one was given
  add column if not exists ip text,                                     -- the visitor's address itself: part of the record of who asked
  add column if not exists suppressed_domain boolean not null default false, -- this opt-out put the domain on the email suppression list (lifted with it)
  add column if not exists purge_due_at timestamptz,                    -- recordings and clips are gone by this time: 7 days after the opt-out
  add column if not exists purged_at timestamptz,                       -- when the deletion finished
  add column if not exists purge_note text;                             -- what was deleted, or why the last try failed

-- Everything that happened to an opt-out, kept after the opt-out itself is lifted.
--   opted_out    an opt-out took effect (form, owner or email)
--   needs_owner  the form named an address shared by many sites (a public suffix or a website builder's own domain): not applied, the owner decides
--   over_limit   the form was used past its daily limit by one visitor: not applied, the owner is told
--   re_enabled   the owner lifted an opt-out on a request from an address at that domain
create table if not exists crawler_optout_events (
  id bigserial primary key,
  domain text not null,
  event text not null check (event in ('opted_out', 'needs_owner', 'over_limit', 're_enabled')),
  source text,                              -- form, owner, email
  email text,                               -- who asked: the form's optional address, or the address the lifting was asked from
  ip text,                                  -- the form's visitor
  actor text,                               -- the owner's sign-in, when the owner did it
  note text,
  at timestamptz not null default now()
);
create index if not exists crawler_optout_events_domain_idx on crawler_optout_events (domain, at desc);
create index if not exists crawler_optout_events_ip_idx on crawler_optout_events (ip, at desc);

-- Row level security: only the owner, as everywhere else.
alter table public.crawler_optout_events enable row level security;
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'crawler_optout_events' and policyname = 'owner_all') then
    create policy owner_all on public.crawler_optout_events for all to authenticated using (public.is_owner()) with check (public.is_owner());
  end if;
end $$;
revoke all on public.crawler_optout_events from anon;
grant select, insert, update, delete on public.crawler_optout_events to authenticated;
grant usage, select on all sequences in schema public to authenticated;
