-- The AI Patient Test ("Can AI book you?"), the second campaign line beside the
-- AI visibility test ("Does AI name you?"). Owner's brief of 29 November 2026.
--
-- An AI browsing agent gets one patient task and starts on a clinic's own
-- website. It tries to reach the last step before a booking would be made and
-- stops there. It never sends anything: no form, no chat message, no account,
-- no personal data, no time slot. The limits are enforced in code
-- (src/lib/patientTest); this file holds what a run leaves behind.
--
-- This migration is the data model only. The line is OFF by default and the
-- only mode the code runs is 'test' (fixture sites and intheanswer.ca).
-- Additive only.

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------
alter table app_settings
  add column if not exists patient_test_enabled boolean not null default false,          -- the switch for the whole line
  add column if not exists patient_test_mode text not null default 'test'
    check (patient_test_mode in ('test', 'live')),                                        -- 'live' is refused by the code until it is built
  add column if not exists patient_test_monthly_cap_usd numeric(8,2) not null default 25; -- agent spend per Toronto calendar month

-- ---------------------------------------------------------------------------
-- Crawler opt-outs: a site that asked our crawler to stay away. Checked before
-- every run, before following a booking link to another site, and by the
-- ordinary page reader (src/lib/adapters/http.ts).
-- ---------------------------------------------------------------------------
create table if not exists crawler_optouts (
  domain text primary key,                 -- host without "www."
  reason text not null,
  source text not null default 'owner',    -- owner, email, form
  note text,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- The task library: what a patient asks, word for word. No personal data.
-- ---------------------------------------------------------------------------
create table if not exists patient_tasks (
  id text primary key,                     -- a readable slug, used in reports and feeds
  sector_slug text not null,               -- dental, family, medspa (sectors.slug)
  text text not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

insert into patient_tasks (id, sector_slug, text) values
  ('dental-toothache-saturday', 'dental', 'I have a toothache. Find a time this Saturday morning at this clinic.'),
  ('dental-new-patient-checkup', 'dental', 'I am a new patient and I want a cleaning and a check-up. Find the earliest time I could come in at this clinic.'),
  ('dental-child-first-visit', 'dental', 'My child needs a first dental visit. Find a time after school next week at this clinic.'),
  ('family-sore-throat-this-week', 'family', 'I have had a sore throat for a few days. Find a time to be seen this week at this clinic.'),
  ('family-new-patient-first-visit', 'family', 'I am new to the area and I need a family doctor. Find how to book a first visit at this clinic.'),
  ('family-flu-shot', 'family', 'I want a flu shot. Find a time this week at this clinic.'),
  ('medspa-laser-consultation', 'medspa', 'I want a consultation about laser hair removal. Find a time next week at this clinic.'),
  ('medspa-facial-saturday', 'medspa', 'I want to book a facial this Saturday. Find a time at this clinic.'),
  ('medspa-skin-consult-evening', 'medspa', 'I want a first skin consultation. Find a time on a weekday evening at this clinic.')
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- One run: one agent, one task, one clinic's site, one day.
-- ---------------------------------------------------------------------------
create table if not exists patient_test_runs (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid references clinics(id) on delete cascade,   -- null for a run on a test site
  task_id text not null references patient_tasks(id),
  task_text text not null,                 -- the task as it was given, frozen
  website text not null,                   -- where the agent started
  domain text not null,                    -- that site's host without "www."
  provider_domain text,                    -- the one other site it followed a booking control to, if any
  mode text not null check (mode in ('test', 'live')),
  -- running: in progress
  -- done: finished with an outcome
  -- stopped: a login or a human check stood in the way (see blockers); no outcome is stated
  -- inconclusive: nothing may be concluded (the site did not load, or a request we cancelled may have hidden a booking tool)
  -- not_allowed: robots.txt keeps our crawler off the start page; nothing was opened
  -- failed: an error on our side
  status text not null default 'running'
    check (status in ('running', 'done', 'stopped', 'inconclusive', 'not_allowed', 'failed')),
  -- The one neutral outcome. Words: Reached the booking step / Reached a request form / Phone only / Found no way to book.
  outcome text check (outcome in ('booking_step', 'request_form', 'phone_only', 'no_way')),
  constraint patient_test_outcome_only_when_done check ((status = 'done') = (outcome is not null)),
  reason text,                             -- why it stopped, in one program-written sentence
  capped text check (capped in ('pages', 'time')),           -- a limit ended the run
  pages int not null default 0,
  duration_ms int,
  blockers jsonb not null default '[]',    -- [{kind, text, stepN, evidence}]: text is the program's, evidence is from the page
  facts jsonb not null default '{}',       -- {hours|new_patients|insurance|emergency: {value, quote, stepN}}: kept only with a word-for-word quote
  cancelled jsonb not null default '[]',   -- requests the agent's browser tried and we cancelled (anything that is not a plain page view)
  frames jsonb not null default '[]',      -- the screen recording as frames: [{n, atMs, file}]
  model text,
  cost_usd numeric(10,6) not null default 0,
  last_error text,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists patient_test_runs_clinic_idx on patient_test_runs (clinic_id, started_at desc);
create index if not exists patient_test_runs_status_idx on patient_test_runs (status, started_at desc);

-- Each step with its address, picture, time, what was on offer and what was chosen.
-- The page text is kept so every quote in a clip can be checked against it.
create table if not exists patient_test_steps (
  run_id uuid not null references patient_test_runs(id) on delete cascade,
  n int not null,                          -- 1-based, in the order taken
  url text not null,
  title text,
  caption text not null,                   -- one plain sentence, written by the program
  action text not null,                    -- open | follow | press
  pressed text,                            -- the words on the control that was pressed
  screenshot text,                         -- storage reference of the JPEG
  at_ms int not null,                      -- milliseconds since the run started
  http_status int,
  text text not null default '',           -- the page's visible text at this step (capped)
  offered jsonb not null default '[]',     -- the controls the agent could press here
  evidence jsonb not null default '{}',    -- what the program saw: slots, calendar, forms, phones, login, human check
  decision jsonb,                          -- what the model chose here, and its reason (for the log, never for a clinic)
  primary key (run_id, n)
);

-- ---------------------------------------------------------------------------
-- A private clip for one clinic, made from one run (/c/CODE). Every claim in
-- it passes the verification gate before it can be shown.
-- ---------------------------------------------------------------------------
create table if not exists clips (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,               -- unguessable; the only way in besides a magic link
  clinic_id uuid not null references clinics(id) on delete cascade,
  run_id uuid not null references patient_test_runs(id) on delete cascade,
  status text not null default 'draft' check (status in ('draft', 'ready', 'held', 'withdrawn')),
  gate_passed boolean not null default false,
  flags jsonb not null default '[]',       -- why the gate held it
  data jsonb not null default '{}',        -- the journey as shown: steps, outcome, blockers, facts
  first_view_at timestamptz,
  view_count int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists clips_clinic_idx on clips (clinic_id, created_at desc);
create unique index if not exists clips_one_per_run on clips (run_id);

-- ---------------------------------------------------------------------------
-- A public city episode: the task, the city, real counts, the date. No clinic
-- names, no footage of any clinic's site. Always reviewed by the owner: there
-- is no automatic mode for this table.
-- ---------------------------------------------------------------------------
create table if not exists episodes (
  id uuid primary key default gen_random_uuid(),
  task_id text not null references patient_tasks(id),
  city_id int not null references cities(id),
  sector_id int not null references sectors(id),
  ran_on date not null,                    -- the day of the runs it counts
  counts jsonb not null default '{}',      -- {tested, booking_step, request_form, phone_only, no_way}
  caption text,
  files jsonb not null default '{}',       -- {vertical, square, poster}: storage references
  status text not null default 'review' check (status in ('review', 'approved', 'rejected', 'published')),
  gate_passed boolean not null default false,
  flags jsonb not null default '[]',
  approved_by text,
  approved_at timestamptz,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- nothing is approved or published without a named person and a passed gate
  constraint episodes_reviewed check (status in ('review', 'rejected') or (approved_by is not null and approved_at is not null and gate_passed))
);
create index if not exists episodes_status_idx on episodes (status, created_at desc);

-- ---------------------------------------------------------------------------
-- Which campaign line a piece of outreach or a request belongs to.
-- ---------------------------------------------------------------------------
alter table messages
  add column if not exists campaign_line text not null default 'visibility' check (campaign_line in ('visibility', 'patient_test', 'both'));
alter table letters
  add column if not exists campaign_line text not null default 'visibility' check (campaign_line in ('visibility', 'patient_test', 'both'));
alter table self_serve_requests
  add column if not exists campaign_line text not null default 'visibility' check (campaign_line in ('visibility', 'patient_test', 'both'));

-- ---------------------------------------------------------------------------
-- Row level security: only the owner, as everywhere else.
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['crawler_optouts', 'patient_tasks', 'patient_test_runs', 'patient_test_steps', 'clips', 'episodes']
  loop
    execute format('alter table public.%I enable row level security', t);
    -- nothing is dropped here, so the file can be applied twice
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = 'owner_all') then
      execute format(
        'create policy owner_all on public.%I for all to authenticated using (public.is_owner()) with check (public.is_owner())', t);
    end if;
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end $$;
grant usage, select on all sequences in schema public to authenticated;
