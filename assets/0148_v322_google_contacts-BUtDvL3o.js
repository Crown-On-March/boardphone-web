const e=`-- 0148_v322_google_contacts: client contacts in Google Contacts, so WhatsApp Business on the shop phone shows the
-- same names (approved previews google-contacts-sync-previews 01-06, 2026-12-27).
--   1. gsync_account: the one connected Google account (the refresh token is encrypted by the Edge Function with the
--      secret GSYNC_KEY and never given out by an RPC), the label, on / paused, the last run and its counts
--   2. gsync_links: platform contact <-> Google person (resourceName, etag), the agreed name, state ok / conflict / gone
--   3. RPCs for the screens: bp_gsync_status (Settings, everyone who sees contacts gets on/off, the owner the account),
--      bp_gsync_links (the badge on each contact), bp_gsync_set (owner: pause, sync now, keep a name, re-add)
--   4. service-role helpers for the Edge Function google-contacts: claim / done, a log line
--   5. a «صحة المنصة» check 'gsync' (one line patched into bp_health_checks, the earlier checks kept)
--   6. pg_cron 'gsync' every 5 minutes, with the same x-cron-secret as notify-push
-- The Settings choices live in sales_rules.contacts_ui.google (shared/gsync.mjs). No sync change for the PCs: a name
-- that comes from Google changes the contact in the cloud and the PCs pull it like any other edit.
-- Paste in the Supabase SQL Editor after 0147; it is safe to run twice.

-- ============================================================================ 1-2. tables (no policies: functions only)
create table if not exists gsync_account (
  id int primary key default 1 check (id = 1),
  email text,
  token_enc text,                 -- AES-GCM (Edge Function, GSYNC_KEY): never returned by an RPC
  connected_by uuid,
  connected_at timestamptz,
  group_rn text,                  -- the label's resourceName in Google
  enabled boolean not null default false,  -- after «ابدأ المزامنة» in the connect window
  paused boolean not null default false,
  kick boolean not null default false,     -- «زامن الآن»
  running_until timestamptz,      -- one run at a time
  last_run timestamptz,
  last_ok timestamptz,
  last_error text,
  err_count int not null default 0,
  counts jsonb not null default '{}',
  test_rn text,                   -- the «✓ تجربة المنصة» test contact (phone check)
  updated_at timestamptz not null default now()
);
alter table gsync_account enable row level security;
revoke all on gsync_account from anon, authenticated;

create table if not exists gsync_links (
  contact_id uuid primary key,
  rn text not null,
  etag text,
  p_name text,                    -- the name both sides agreed at the last sync (as written in Google)
  p_stamp timestamptz,            -- contacts.updated_at at the last sync
  state text not null default 'ok' check (state in ('ok', 'conflict', 'gone', 'err')),
  conflict_name text,             -- the name Google has when state = conflict
  err text,
  synced_at timestamptz not null default now()
);
create unique index if not exists gsync_links_rn on gsync_links(rn);
alter table gsync_links enable row level security;
revoke all on gsync_links from anon, authenticated;

-- ============================================================================ 3. RPCs
-- the shop's Settings choices for Google (shared/gsync.mjs googleSync mirrors these defaults)
create or replace function bp_gsync_rules() returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'cats', case when jsonb_typeof(g->'cats') = 'array' then g->'cats'
                 else '["c0a70001-0000-4000-8000-000000000001","c0a70001-0000-4000-8000-000000000005","c0a70001-0000-4000-8000-000000000006"]'::jsonb end,
    'dir', case when g->>'dir' in ('both', 'push') then g->>'dir' else 'both' end,
    'wins', case when g->>'wins' in ('platform', 'last', 'ask') then g->>'wins' else 'platform' end,
    'on_delete', case when g->>'on_delete' in ('label', 'delete') then g->>'on_delete' else 'label' end,
    'alert', coalesce((g->>'alert')::boolean, true))
  from (select case when jsonb_typeof(bp_sale_rules()->'contacts_ui'->'google') = 'object' then bp_sale_rules()->'contacts_ui'->'google' else '{}'::jsonb end g) x
$$;

-- {} -> {connected, email (owner only), enabled, paused, last_run, last_ok, last_error, counts, manage, waiting}
create or replace function bp_gsync_status(a jsonb default '{}') returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r text := bp_require(array['owner', 'staff']); g gsync_account; own boolean;
begin
  if r <> 'owner' and not bp_can('customers', 'view') and not bp_can('settings', 'view') then perform bp_raise('FORBIDDEN'); end if;
  own := r = 'owner';
  select * into g from gsync_account where id = 1;
  return jsonb_build_object(
    'connected', g.token_enc is not null,
    'email', case when own then g.email end,
    'enabled', coalesce(g.enabled, false) and g.token_enc is not null,
    'paused', coalesce(g.paused, false),
    'connected_at', g.connected_at,
    'last_run', g.last_run, 'last_ok', g.last_ok, 'last_error', g.last_error, 'err_count', coalesce(g.err_count, 0),
    'counts', coalesce(g.counts, '{}'),
    'linked', (select count(*) from gsync_links where state = 'ok'),
    'conflicts', (select count(*) from gsync_links where state = 'conflict'),
    'test', g.test_rn is not null,
    'manage', own);
end $$;

-- {} -> [{id, s, at, cn}] for every contact in the chosen categories: s = ok | wait | conflict | gone | err
-- (wait = not copied yet or edited after the last sync); contacts outside the categories are left out
create or replace function bp_gsync_links(a jsonb default '{}') returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r text := bp_require(array['owner', 'staff']); wanted jsonb := bp_gsync_rules()->'cats'; on_ boolean;
begin
  if r <> 'owner' and not bp_can('customers', 'view') then perform bp_raise('FORBIDDEN'); end if;
  select coalesce(enabled, false) and token_enc is not null into on_ from gsync_account where id = 1;
  if not coalesce(on_, false) then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', c.id,
      's', case when l.contact_id is null then 'wait' when l.state <> 'ok' then l.state
                when l.p_stamp is null or c.updated_at > l.p_stamp then 'wait' else 'ok' end,
      'at', l.synced_at, 'cn', l.conflict_name))
    from contacts c left join gsync_links l on l.contact_id = c.id
   where c.deleted_at is null
     and exists (select 1 from jsonb_array_elements_text(case when c.cats ~ '^\\s*\\[' then c.cats::jsonb else '[]'::jsonb end) x
                  where lower(x) in (select lower(y) from jsonb_array_elements_text(wanted) y))), '[]'::jsonb);
end $$;

-- the owner's buttons: {paused: bool} | {kick: true} | {keep: {id, side: 'google'|'platform'}} | {readd: id}
create or replace function bp_gsync_set(a jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare r text := bp_require(array['owner', 'staff']); l gsync_links; cid uuid; side text; nm text;
begin
  if r <> 'owner' and not (a ? 'keep' and bp_can('customers', 'edit')) then perform bp_raise('FORBIDDEN'); end if;
  if not exists (select 1 from gsync_account where id = 1 and token_enc is not null) then perform bp_raise('GSYNC_NOT_CONNECTED'); end if;
  if a ? 'paused' then
    update gsync_account set paused = coalesce((a->>'paused')::boolean, false), updated_at = now() where id = 1;
    perform bp_log(case when (a->>'paused')::boolean then 'gsync.pause' else 'gsync.resume' end, 'contacts', 'gsync', null, 'Google', '{}');
  end if;
  if coalesce((a->>'kick')::boolean, false) then update gsync_account set kick = true, updated_at = now() where id = 1; end if;
  if a ? 'keep' then
    cid := bp_uuid_or_null(a->'keep'->>'id'); side := a->'keep'->>'side';
    select * into l from gsync_links where contact_id = cid;
    if l.contact_id is null or l.state <> 'conflict' or side not in ('google', 'platform') then perform bp_raise('INVALID_INPUT'); end if;
    if side = 'google' then
      nm := left(trim(coalesce(nullif(a->'keep'->>'name', ''), l.conflict_name)), 120);
      if nm = '' then perform bp_raise('INVALID_INPUT'); end if;
      update contacts set name = nm, updated_at = now() where id = cid;
      update gsync_links set state = 'ok', p_name = l.conflict_name, conflict_name = null, p_stamp = (select updated_at from contacts where id = cid), synced_at = now() where contact_id = cid;
    else
      -- the platform's name goes to Google at the next run
      update gsync_links set state = 'ok', p_name = coalesce(l.conflict_name, l.p_name), conflict_name = null, p_stamp = null, synced_at = now() - interval '1 hour' where contact_id = cid;
    end if;
    update gsync_account set kick = true where id = 1;
    perform bp_log('gsync.keep', 'contacts', 'contact', cid::text, nm, jsonb_build_object('side', side));
  end if;
  if a ? 'readd' then
    cid := bp_uuid_or_null(a->>'readd');
    delete from gsync_links where contact_id = cid and state = 'gone';
    update gsync_account set kick = true where id = 1;
  end if;
  return bp_gsync_status('{}');
end $$;

-- ============================================================================ 4. the Edge Function's helpers (service role)
-- take the run (one at a time; a run older than 4 minutes is taken over)
create or replace function bp_gsync_claim(p_force boolean default false) returns boolean language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update gsync_account set running_until = now() + interval '4 minutes', kick = false
   where id = 1 and token_enc is not null and (running_until is null or running_until < now())
     and (p_force or (enabled and not paused));
  get diagnostics n = row_count;
  return n > 0;
end $$;
-- {ok, error, counts} -> the run is over
create or replace function bp_gsync_done(a jsonb) returns void language plpgsql security definer set search_path = public as $$
declare ok_ boolean := coalesce((a->>'ok')::boolean, false); prev int;
begin
  select err_count into prev from gsync_account where id = 1;
  update gsync_account set running_until = null, last_run = now(),
    last_ok = case when ok_ then now() else last_ok end,
    last_error = case when ok_ then null else left(a->>'error', 300) end,
    err_count = case when ok_ then 0 else err_count + 1 end,
    counts = case when ok_ and jsonb_typeof(a->'counts') = 'object' then a->'counts' else counts end,
    updated_at = now() where id = 1;
  -- the third failure in a row tells the founders (bell / phone), once
  if not ok_ and coalesce(prev, 0) = 2 and (bp_gsync_rules()->>'alert')::boolean then
    perform bp_log('gsync.error', 'contacts', 'gsync', null, 'Google', jsonb_build_object('error', left(a->>'error', 300)), 'alert');
  end if;
end $$;
-- a line in the activity log from the Edge Function (connect / disconnect / a run that changed something)
create or replace function bp_gsync_note(p_action text, p_details jsonb default '{}', p_actor uuid default null) returns void language plpgsql security definer set search_path = public as $$
declare pr profiles;
begin
  if p_action not in ('gsync.connect', 'gsync.disconnect', 'gsync.start', 'gsync.run', 'gsync.import') then return; end if;
  select * into pr from profiles where user_id = p_actor;
  insert into activity_log(id, at, local_at, actor_id, actor_name, actor_role, device_code, device_label, source, action, category,
                           entity_type, entity_id, entity_label, severity, details)
  values (gen_random_uuid(), clock_timestamp(), bp_now_local(), p_actor, coalesce(pr.display_name, 'النظام'), pr.role, 'W', 'Google', 'web',
          p_action, 'contacts', 'gsync', null, 'Google', 'info', coalesce(p_details, '{}'));
end $$;

-- ============================================================================ 5. «صحة المنصة»: check 'gsync' (shared/health.mjs)
-- the entry itself; bp_health_checks gets one line (patched in place, like 0142, so later patches still find their text)
create or replace function bp_health_gsync() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare g gsync_account; lv text; nc int;
begin
  select * into g from gsync_account where id = 1;
  select count(*) into nc from gsync_links where state = 'conflict';
  lv := case when g.id is null or g.token_enc is null or not g.enabled then 'off'
             when g.paused then 'warn'
             when coalesce(g.err_count, 0) >= 3 or coalesce(g.last_ok, g.connected_at) < now() - interval '1 day' then 'err'
             when coalesce(g.err_count, 0) > 0 or nc > 0 then 'warn'
             else 'ok' end;
  return jsonb_build_object('id', 'gsync', 'lv', lv, 'n', coalesce(g.err_count, 0) + nc,
    'items', case when lv in ('warn', 'err') then jsonb_build_array(jsonb_build_object('label', coalesce(g.email, 'Google'),
      'text', coalesce(g.last_error, case when g.paused then 'paused' else nc || ' conflict' end))) else '[]'::jsonb end);
end $$;
do $$
declare f text := pg_get_functiondef('public.bp_health_checks()'::regprocedure);
  anchor text := '  -- snoozed checks keep their level, marked {snz: until}';
begin
  f := replace(f, chr(13), '');
  -- the live cloud lost the comment line when an earlier patch re-created the function: anchor on the return instead
  if position(anchor in f) = 0 then anchor := '  return (select coalesce(jsonb_agg(case when z.until is not null'; end if;
  if position('bp_health_gsync' in f) = 0 then
    if position(anchor in f) = 0 then raise exception 'bp_health_checks: the snooze step was not found'; end if;
    execute replace(f, anchor, '  out := out || jsonb_build_array(bp_health_gsync()); -- 0148 Google contacts sync' || chr(10) || anchor);
  end if;
end $$;

-- ============================================================================ grants
do $$ declare f text; begin
  foreach f in array array['bp_gsync_status(jsonb)', 'bp_gsync_links(jsonb)', 'bp_gsync_set(jsonb)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array['bp_gsync_rules()', 'bp_gsync_claim(boolean)', 'bp_gsync_done(jsonb)', 'bp_gsync_note(text,jsonb,uuid)', 'bp_health_gsync()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array['bp_gsync_claim(boolean)', 'bp_gsync_done(jsonb)', 'bp_gsync_note(text,jsonb,uuid)', 'bp_gsync_rules()'] loop
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- ============================================================================ 6. every 5 minutes (pg_cron + pg_net)
-- Needs the cron job 'notify-push' (0058 go-live). Without it, schedule it by hand:
--   select cron.schedule('gsync', '*/5 * * * *', $$ select net.http_post(
--     url := '<project url>/functions/v1/google-contacts', headers := jsonb_build_object('x-cron-secret', '<CRON_SECRET>'), body := '{}'::jsonb) $$);
do $$ declare cmd text; begin
  if to_regclass('cron.job') is null then return; end if;
  execute 'select command from cron.job where jobname = ''notify-push'' limit 1' into cmd;
  if cmd is null then return; end if;
  execute 'select cron.unschedule(''gsync'') from cron.job where jobname = ''gsync''';
  execute format('select cron.schedule(%L, %L, %L)', 'gsync', '*/5 * * * *', replace(cmd, '/functions/v1/notify-push', '/functions/v1/google-contacts'));
end $$;
`;export{e as default};
