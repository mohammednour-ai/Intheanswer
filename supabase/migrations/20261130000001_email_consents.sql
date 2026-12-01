-- "Email me my results": the block under a clinic's results page (/r/<token>, later /c/<code>).
--
-- A visitor types an address and gets ONE email with the link to that page; nothing follows it.
-- An unticked box beside it asks whether we may also send updates. Ticked, the address gets a
-- confirmation email and after that at most two emails a month (re-test results, service news).
-- Every submission is kept here as the record of what was asked and agreed to.
-- Additive only.

-- Three kinds of email, each in fixed wording or under its own rule:
--   results_link          the one email with the link; sent at once, like a receipt
--   updates_confirmation  what was agreed to, sent at once when the box was ticked
--   consented_update      a later update; the send rules allow two a month per address, and only
--                         while a consent stands (src/lib/sending/rules.ts)
alter type message_type add value if not exists 'results_link';
alter type message_type add value if not exists 'updates_confirmation';
alter type message_type add value if not exists 'consented_update';

create table if not exists email_consents (
  id uuid primary key default gen_random_uuid(),
  email text not null,                         -- lower case, as typed
  clinic_id uuid references clinics(id) on delete set null,
  report_id uuid references reports(id) on delete set null,
  page_kind text not null check (page_kind in ('report', 'clip')),
  page_url text not null,                      -- the page the block was on: the link that was emailed
  wording text not null,                       -- the exact text shown: field, button, what it sends, the box's sentence, the small print
  updates boolean not null,                    -- the state of the box when the form was sent
  -- The visitor's address itself, not a hash: the owner asked for it as part of the consent record
  -- (who agreed, when, from where). It is read by the owner only, like the rest of this table.
  ip text,
  -- emailed: the link (and the confirmation, when ticked) was queued.
  -- suppressed: the address or its domain asked us not to write; nothing was sent and no consent stands.
  -- limit: too many requests for this page, address or visitor that day. closed: the clinic asked for no contact.
  -- error: the email could not be queued.
  outcome text not null check (outcome in ('emailed', 'suppressed', 'limit', 'closed', 'error')),
  note text,
  link_message_id uuid references messages(id) on delete set null,
  confirmation_message_id uuid references messages(id) on delete set null,
  withdrawn_at timestamptz,                    -- set when the address unsubscribes: the consent no longer stands
  withdrawn_reason text,
  created_at timestamptz not null default now()
);
create index if not exists email_consents_email_idx on email_consents (email, created_at desc);
create index if not exists email_consents_page_idx on email_consents (page_url, created_at desc);
create index if not exists email_consents_ip_idx on email_consents (ip, created_at desc);
create index if not exists email_consents_created_idx on email_consents (created_at desc);

-- Row level security: only the owner, as everywhere else.
alter table public.email_consents enable row level security;
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'email_consents' and policyname = 'owner_all') then
    create policy owner_all on public.email_consents for all to authenticated using (public.is_owner()) with check (public.is_owner());
  end if;
end $$;
revoke all on public.email_consents from anon;
grant select, insert, update, delete on public.email_consents to authenticated;
