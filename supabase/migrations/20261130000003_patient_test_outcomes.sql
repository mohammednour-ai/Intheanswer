-- AI Patient Test: the outcomes and statuses the owner settled on 30 November 2026.
--
-- Five outcomes, from the most favourable to the clinic to the least:
--   booking_step      Reached the booking step
--   request_form      Reached a request form
--   needs_login       Booking needs a login
--   phone_or_contact  Phone or contact form only
--   no_way            Found no way to book
-- "phone_only" becomes "phone_or_contact". A login on the booking path is now an
-- outcome (it was the status "stopped"); a bot check is an inconclusive run.
-- Every inconclusive run says why in reason_kind. Each step says who chose it,
-- and a run keeps the list of pages it had to check.
--
-- No table has rows in production yet. The "drop constraint" lines replace
-- checks; nothing else is removed.

alter table patient_test_runs drop constraint if exists patient_test_outcome_only_when_done;
alter table patient_test_runs drop constraint if exists patient_test_runs_outcome_check;
alter table patient_test_runs drop constraint if exists patient_test_runs_status_check;

-- Rows of a local database written before this file (production has none).
update patient_test_runs set outcome = 'phone_or_contact' where outcome = 'phone_only';
update patient_test_runs set status = 'inconclusive', outcome = null where status = 'stopped';

alter table patient_test_runs
  add constraint patient_test_runs_status_check
    check (status in ('running', 'done', 'inconclusive', 'not_allowed', 'failed')),
  add constraint patient_test_runs_outcome_check
    check (outcome in ('booking_step', 'request_form', 'needs_login', 'phone_or_contact', 'no_way')),
  add constraint patient_test_outcome_only_when_done check ((status = 'done') = (outcome is not null));

alter table patient_test_runs
  -- why an inconclusive run is inconclusive; null for every other status
  add column if not exists reason_kind text
    check (reason_kind in ('bot_check', 'site_error', 'timeout', 'ran_out_of_time', 'sends_data', 'blocked_link', 'model')),
  -- the pages and controls the run had to check before it could say "no way" or "phone or contact form only":
  -- [{label, why: booking|contact|portal, state: opened|refused|pending, by: agent|program|null}]
  add column if not exists must_check jsonb not null default '[]';

-- A kind belongs to an inconclusive run and to no other. The runner gives every inconclusive run one.
alter table patient_test_runs drop constraint if exists patient_test_reason_kind_only_when_inconclusive;
alter table patient_test_runs
  add constraint patient_test_reason_kind_only_when_inconclusive check (reason_kind is null or status = 'inconclusive');

-- who chose a step: the agent (the model picked it), or the program (the start page, or a page every run must check)
alter table patient_test_steps
  add column if not exists chosen_by text not null default 'agent' check (chosen_by in ('agent', 'program'));

-- An episode counts conclusive runs only and says how many clinics could not be tested:
-- counts = {tested, booking_step, request_form, needs_login, phone_or_contact, no_way, not_tested}
comment on column episodes.counts is 'conclusive runs only: {tested, booking_step, request_form, needs_login, phone_or_contact, no_way, not_tested}';
