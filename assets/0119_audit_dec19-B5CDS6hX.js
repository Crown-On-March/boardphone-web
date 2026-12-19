const e=`-- Audit 2026-12-19 (cloud part). Safe to run more than once.
--
-- #9 The notification jobs (pg_cron -> pg_net -> Edge functions notify-push / notify-email) gave up after pg_net's
--    default 5 s while the cloud was busy (63 of ~414 calls on 19 Dec). Give them 15 s. The command is copied from the
--    job as it is (its secret header is never written here), only the timeout is added.
do $$ declare j record; begin
  if to_regclass('cron.job') is null then return; end if;
  for j in execute 'select jobid, command from cron.job where jobname in (''notify-push'', ''notify-email'')' loop
    if j.command not like '%timeout_milliseconds%' then
      execute 'select cron.alter_job(job_id := $1, command := $2)'
        using j.jobid, regexp_replace(j.command, 'body\\s*:=\\s*''\\{\\}''::jsonb\\s*\\)', 'body := ''{}''::jsonb, timeout_milliseconds := 15000)');
    end if;
  end loop;
end $$;

-- #13 A fixed search_path for the helper functions written in plpgsql that had none (security advisor «function search
--    path mutable»). The plain SQL helpers of notes / tasks (bp_note_visible, bp_task_mine…) keep none on purpose:
--    with one Postgres can no longer fold them into the notes / tasks lists, which would make those lists slower. None
--    of them is SECURITY DEFINER, so they run with the caller's own rights either way.
alter function public.bp_note_cal_ok(text) set search_path = public;
alter function public.bp_note_keep_ments(jsonb, text, jsonb) set search_path = public;
alter function public.bp_note_ments(text) set search_path = public;
alter function public.bp_note_tick_body(text, integer, boolean, boolean) set search_path = public;
alter function public.bp_perf_args(jsonb) set search_path = public;
alter function public.bp_task_j(text) set search_path = public;
alter function public.bp_task_missing(jsonb, text) set search_path = public;

-- Approved preview 3 (audit 2026-12-19): «هذه السلة بيعت قبل قليل» for the phone / web, the same check as the PC's
-- electron/resale.js. {items:[{productId, qty}], minutes} -> the latest sale with the same products and quantities in
-- the last minutes (fee lines without a product left out), or null. It only informs: the sale is never refused.
create or replace function bp_sales_recent_same(a jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare sig text; mins int; s record; lines jsonb; byn text;
begin
  perform bp_require(array['owner','staff']);
  perform bp_need('pos', 'add');
  select string_agg(pid || ':' || q, '|' order by pid) into sig from (
    select x->>'productId' pid, sum((x->>'qty')::numeric) q from jsonb_array_elements(coalesce(a->'items', '[]')) x
     where coalesce(x->>'productId', '') ~ '^[0-9a-fA-F-]{36}$' and coalesce(x->>'qty', '') ~ '^[0-9]+(\\.[0-9]+)?$' and (x->>'qty')::numeric > 0
     group by 1) z;
  if sig is null then return 'null'::jsonb; end if;
  mins := least(240, greatest(1, coalesce(case when coalesce(a->>'minutes', '') ~ '^\\d{1,3}$' then (a->>'minutes')::int end, 10)));
  for s in select * from sales where created_at >= now() - make_interval(mins => mins) and status <> 'void' and deleted_at is null
            order by created_at desc limit 30 loop
    if (select string_agg(pid || ':' || q, '|' order by pid) from (
          select product_id::text pid, sum(qty) q from sale_items where sale_id = s.id and deleted_at is null and product_id is not null group by 1) z) is distinct from sig then
      continue;
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('name', name, 'qty', qty, 'line_total', line_total) order by created_at, id), '[]') into lines
      from sale_items where sale_id = s.id and deleted_at is null;
    select display_name into byn from staff_access where id = s.created_by;
    return jsonb_build_object('id', s.id, 'label', coalesce(s.device_code, 'A') || '-' || s.invoice_no, 'total', s.total, 'payment_method', s.payment_method,
      'created_at', s.created_at, 'by_name', byn, 'mins_ago', greatest(0, floor(extract(epoch from now() - s.created_at) / 60))::int, 'lines', lines);
  end loop;
  return 'null'::jsonb;
end $$;
revoke all on function bp_sales_recent_same(jsonb) from public, anon;
grant execute on function bp_sales_recent_same(jsonb) to authenticated;

-- Approved preview 1 (audit 2026-12-19): the founders' phone is told when a shop PC has not reached the cloud for
-- pcguard.shift_m minutes (30 by default, 0 = off) WHILE someone is clocked in, i.e. the shop is open and selling
-- (on 18-19 Dec two PCs sold for hours signed out and nobody knew). It adds 'pc_silent' to the existing PC data;
-- the old «offline for hours» alert (offline_h) stays as it was.
create or replace function bp_push_pcguard() returns jsonb language sql stable security definer set search_path = public as $$
  with cfg as (select coalesce(bp_sale_rules()->'pcguard', '{}'::jsonb) g),
  sm as (select case when coalesce((select g->>'shift_m' from cfg), '') ~ '^\\d{1,3}$' then (select (g->>'shift_m')::int from cfg) else 30 end m)
  select jsonb_build_object(
    'pc_guard', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'action', l.action, 'actor_name', l.actor_name,
                          'device_label', l.device_label, 'device_code', l.device_code, 'at', l.at))
                        from activity_log l where l.category = 'pcguard' and l.created_at > now() - interval '30 minutes'
                          and l.action in ('pcguard.attempt','pcguard.bad_code','pcguard.allowed','pcguard.autostart_blocked')), '[]'),
    'pc_requests', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'device_code', p.device_code, 'requested_by_name', p.requested_by_name,
                          'device_label', p.details->>'device_label'))
                        from approvals p where p.kind = 'uninstall' and p.status = 'pending' and p.deleted_at is null
                          and p.created_at > now() - interval '15 minutes'), '[]'),
    'pc_offline', case when coalesce(nullif((select g->>'offline_h' from cfg), '')::int, 12) = 0 then '[]'::jsonb
                  else coalesce((select jsonb_agg(jsonb_build_object('code', s.code, 'label', s.label, 'seen_at', s.seen_at))
                        from pc_seen s where s.seen_at < now() - make_interval(hours => coalesce(nullif((select g->>'offline_h' from cfg), '')::int, 12))
                          and s.seen_at > now() - interval '7 days'), '[]') end,
    'pc_silent', case when (select m from sm) = 0 then '[]'::jsonb
                  else coalesce((select jsonb_agg(jsonb_build_object('code', s.code, 'label', s.label, 'seen_at', s.seen_at,
                          'mins', floor(extract(epoch from now() - s.seen_at) / 60)::int, 'on_shift', w.names))
                        from pc_seen s,
                             (select string_agg(z.user_name, '، ' order by z.user_name) names from (
                                select distinct on (user_id) user_id, user_name, kind from attendance
                                 where deleted_at is null and created_at > now() - interval '14 hours' order by user_id, created_at desc) z
                               where z.kind = 'in') w
                        where w.names is not null and s.seen_at < now() - make_interval(mins => (select m from sm))
                          and s.seen_at > now() - interval '24 hours'), '[]') end,
    'backup', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'action', l.action, 'device_label', l.device_label, 'details', l.details, 'at', l.at))
                        from activity_log l where l.category = 'backup' and l.created_at > now() - interval '30 minutes'
                          and l.action in ('backup.failed','backup.missing','backup.place','backup.space','backup.done')), '[]'))
$$;

-- Approved preview 4 (audit 2026-12-19): Settings › Devices shows each shop PC's engine (Electron) so the owner sees
-- which PC still needs the new installer. Only the engine version leaves the user agent (the rest stays hidden).
create or replace function bp_device_json(d devices) returns jsonb language sql stable set search_path = public, extensions as $$
  select (to_jsonb(d) - 'sync_xid' - 'user_agent') || jsonb_build_object('self', d.id = bp_header_device(),
    'engine', case when d.kind = 'pc' then substring(coalesce(d.user_agent, '') from 'Electron/(\\d+\\.\\d+\\.\\d+)') end)
$$;
revoke all on function bp_device_json(devices) from public, anon, authenticated;
`;export{e as default};
