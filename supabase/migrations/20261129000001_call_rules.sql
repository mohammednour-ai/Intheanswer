-- Calling rules, 29 November 2026.
--
-- No unsolicited call to a clinic number by anyone: not the phone assistant,
-- not the owner, not a contractor. (CRTC Unsolicited Telecommunications Rules,
-- Part III s. 28 bars telemarketing to healthcare facilities, and the term may
-- cover clinics. Until a lawyer has reviewed it, the default is no.)
--
-- Until now only the assistant's calls needed a stored request. A call back by
-- a person now needs one too, and each stored request says who was asked for.
-- Every call that is refused is kept in call_refusals.
-- Additive only.

-- Who the clinic asked to hear from. A request for the assistant does not
-- allow a person's call, and the other way round.
alter table call_consents
  add column if not exists caller text not null default 'agent' check (caller in ('agent', 'person')),
  add column if not exists call_id uuid references calls(id) on delete set null;   -- the call on which a call back was asked for

-- Two more ways a request is stored: asked on a call with the assistant, and
-- left on the quote page a report links to.
alter table call_consents drop constraint if exists call_consents_source_check;
alter table call_consents add constraint call_consents_source_check
  check (source in ('web_form', 'email_reply', 'phone_request', 'in_person', 'call', 'quote_form'));

-- Who dials. A person's call is recorded here too, so one table holds every
-- outbound call we make and what it rested on.
alter table calls
  add column if not exists placed_by text not null default 'agent' check (placed_by in ('agent', 'person')),
  add column if not exists actor text;                                             -- a person's call: the portal user who started it

-- Every outbound call the dial check refused, by the assistant or by a person.
create table if not exists call_refusals (
  id bigserial primary key,
  at timestamptz not null default now(),
  placed_by text not null check (placed_by in ('agent', 'person')),
  phone text not null,
  clinic_id uuid references clinics(id) on delete set null,
  call_id uuid references calls(id) on delete set null,
  consent_id uuid,
  actor text,
  reason text not null
);
create index if not exists call_refusals_at_idx on call_refusals (at desc);

alter table public.call_refusals enable row level security;
drop policy if exists owner_all on public.call_refusals;
create policy owner_all on public.call_refusals for all to authenticated using (public.is_owner()) with check (public.is_owner());
revoke all on public.call_refusals from anon;
grant select, insert, update, delete on public.call_refusals to authenticated;
grant usage, select on all sequences in schema public to authenticated;
