-- Test calls: the signed calls we make ourselves to check the phone line after a deploy.
--
-- They were stored like any other call, so they showed in the results, raised tasks and sent the
-- owner alert emails. A test call is now marked when it arrives (its call id starts with
-- "CAsetuptest", which no real call id can: those are "CA" and 32 hex digits). A marked call is
-- shown in Portal > Calls with a "Test call" label, is counted in no report, raises no task and no
-- alert, sends no email, and suppresses no number.
-- Additive only.

alter table calls add column if not exists is_test boolean not null default false;

-- The test calls made before this existed.
update calls set is_test = true where provider_call_sid like 'CAsetuptest%' and not is_test;

-- The tasks those calls raised are not for the owner to do.
update owner_tasks t set status = 'done', done_at = now()
where t.status = 'open'
  and exists (select 1 from calls c where c.is_test and t.body like '%/portal/calls#call-' || c.id::text || '%');
