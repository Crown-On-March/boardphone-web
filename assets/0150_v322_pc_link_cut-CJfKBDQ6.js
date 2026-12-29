const e=`-- 0150 (3.22, approved previews cloud-link-warning 05 + 06, 2026-12-27): a shop PC whose cloud link is cut says so itself, and
-- «sign out from all devices» names the PCs it would cut. Run after 0147. Safe to run twice. No new table or column, no
-- sync_rules change; an older app keeps working.
--   * bp_pc_link_cut    a PC without a link cannot sign in, so nobody saw that the shop PC had sent nothing for half a day
--                       (2026-12-26). It proves who it is with a word that only that PC knows: the word's print (sha-256)
--                       comes with the PC's health report while the link works (info.cut_key), the word itself when the link
--                       is cut. Open to everyone (anon), so it answers the same whatever it is given and writes no more than
--                       one alert per cut and 8 a day per PC: 'pcguard.link_lost' in the activity log, which also reaches
--                       the bell of the other PCs and the web. info.cut_log marks the cut until the PC's next report, which
--                       comes only with a link that works again
--   * bp_push_pcguard   gives the owner's phone that alert while the PC is still cut (also after quiet hours). It takes the
--                       place of 'pc_silent' (0119), which needed a colleague clocked in and never came when they clock in on
--                       the cut PC itself. A PC known to be cut is not reported as «offline» as well
--   * bp_log_resolved   'pcguard.link_back' closes its 'pcguard.link_lost'
--   * bp_health_report  keeps info.cut_key, and which sign-in a PC linked with a founder's own account uses (info.sid);
--                       bp_health_get does not give them out
--   * bp_signout_sessions  a sign-in that is a PC's cloud link names that PC ('pc'): ending it cuts the PC. pc_links counts
--                       the PC accounts that are signed in (an account left over from an earlier link counted too)
-- Go-live: redeploy the Edge Function notify-push after this file.

-- ============================================================================ the PC says that its link is cut
create or replace function bp_pc_link_cut(a jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare word text := coalesce(a->>'key', ''); since text := coalesce(a->>'since', ''); pc record; log_id uuid;
  n int := case when coalesce(a->>'pending', '') ~ '^\\d{1,6}$' then (a->>'pending')::int else 0 end;
begin
  if length(word) between 40 and 200 and since ~ '^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d(\\.\\d{1,6})?Z$'
     and bp_sale_rules()->'pcguard'->>'cut_alert' is distinct from 'off' then
    for pc in select h.* from health_devices h where h.info->>'cut_key' = encode(sha256(convert_to(word, 'UTF8')), 'hex')
               order by h.at desc limit 1 for update loop
      exit when pc.info ? 'cut_log' and pc.info->>'auth_lost_at' = since; -- this cut is known
      if (select count(*) from activity_log l where l.action = 'pcguard.link_lost' and l.device_code = pc.code
             and l.created_at > now() - interval '24 hours') < 8 then
        log_id := gen_random_uuid();
        insert into activity_log(id, at, local_at, actor_name, device_code, device_label, device_id, device_type, source, action, category,
                                 entity_type, entity_id, entity_label, severity, details)
        values (log_id, clock_timestamp(), bp_now_local(), '—', pc.code, pc.label, pc.device_id, (select d.type_id from devices d where d.id = pc.device_id),
                'pc', 'pcguard.link_lost', 'pcguard', 'device', pc.code, pc.label, 'alert', jsonb_build_object('pending', n, 'since', since));
      end if;
      update health_devices h set info = h.info || jsonb_build_object('auth_lost', true, 'auth_lost_at', since, 'pending', n, 'cut_log', log_id)
       where h.key = pc.key;
    end loop;
  end if;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function bp_pc_link_cut(jsonb) from public;
grant execute on function bp_pc_link_cut(jsonb) to anon, authenticated;

create or replace function bp_log_resolved(lid uuid) returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from activity_log x where x.ref_id = lid
     and x.action in ('alert.ack','approval.approve','approval.reject','drawer.reason','pcguard.link_back')) $$;

-- ============================================================================ the owner's phone (Edge Function notify-push)
create or replace function bp_push_pcguard() returns jsonb language sql stable security definer set search_path = public as $$
  with cfg as (select coalesce(bp_sale_rules()->'pcguard', '{}'::jsonb) g),
  cut as (select h.code, h.info->>'cut_log' log_id from health_devices h where h.info ? 'cut_log')
  select jsonb_build_object(
    'pc_guard', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'action', l.action, 'actor_name', l.actor_name,
                          'device_label', l.device_label, 'device_code', l.device_code, 'pending', l.details->'pending', 'at', l.at))
                        from activity_log l where l.category = 'pcguard' and l.created_at > now() - interval '24 hours'
                          and case when l.action = 'pcguard.link_lost' then l.id::text in (select c.log_id from cut c)
                                   else l.created_at > now() - interval '30 minutes'
                                    and l.action in ('pcguard.attempt','pcguard.bad_code','pcguard.allowed','pcguard.autostart_blocked') end), '[]'),
    'pc_requests', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'device_code', p.device_code, 'requested_by_name', p.requested_by_name,
                          'device_label', p.details->>'device_label'))
                        from approvals p where p.kind = 'uninstall' and p.status = 'pending' and p.deleted_at is null
                          and p.created_at > now() - interval '15 minutes'), '[]'),
    'pc_offline', case when coalesce(nullif((select g->>'offline_h' from cfg), '')::int, 12) = 0 then '[]'::jsonb
                  else coalesce((select jsonb_agg(jsonb_build_object('code', s.code, 'label', s.label, 'seen_at', s.seen_at))
                        from pc_seen s where s.seen_at < now() - make_interval(hours => coalesce(nullif((select g->>'offline_h' from cfg), '')::int, 12))
                          and s.seen_at > now() - interval '7 days' and not exists (select 1 from cut c where c.code = s.code)), '[]') end,
    'backup', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'action', l.action, 'device_label', l.device_label, 'details', l.details, 'at', l.at))
                        from activity_log l where l.category = 'backup' and l.created_at > now() - interval '30 minutes'
                          and l.action in ('backup.failed','backup.missing','backup.place','backup.space','backup.done')), '[]'))
$$;

-- ============================================================================ the PC's report
do $$
declare f text := pg_get_functiondef('public.bp_health_report(jsonb)'::regprocedure);
  old_k constant text := '''owner_linked'', r = ''owner'',';
  new_k constant text := '''owner_linked'', r = ''owner'', ''sid'', case when r = ''owner'' then bp_platform_sid() end, ''cut_key'', substring(i->>''cut_key'' from ''^[0-9a-f]{64}$''),';
begin
  if position('cut_key' in f) = 0 then
    if position(old_k in f) = 0 then raise exception 'bp_health_report: the info list was not found'; end if;
    execute replace(f, old_k, new_k);
  end if;
end $$;

do $$
declare f text := pg_get_functiondef('public.bp_health_get(jsonb)'::regprocedure);
  old_i constant text := '''info'', d.info)';
  new_i constant text := '''info'', d.info - array[''sid'',''cut_key'',''cut_log''])';
begin
  if position('cut_key' in f) = 0 then
    if position(old_i in f) = 0 then raise exception 'bp_health_get: the PC list was not found'; end if;
    execute replace(f, old_i, new_i);
  end if;
end $$;

-- ============================================================================ «sign out from all devices»
create or replace function bp_signout_sessions(a jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := bp_signout_owner(a); cur uuid;
begin
  cur := case when auth.uid() = uid then bp_platform_sid() end;
  perform bp_signout_idle();
  return jsonb_build_object(
    'user_id', uid,
    'current', cur,
    'cfg', bp_signout_cfg(),
    'sessions', coalesce((select jsonb_agg(x order by (x->>'current')::boolean desc, x->>'last_at' desc) from (
      select jsonb_build_object('id', s.id, 'ua', left(to_jsonb(s)->>'user_agent', 300), 'ip', to_jsonb(s)->>'ip', 'aal', to_jsonb(s)->>'aal',
               'created_at', s.created_at, 'last_at', bp_session_last(to_jsonb(s)), 'current', s.id is not distinct from cur,
               'account', exists (select 1 from platform_pins p where p.session_id = s.id),
               'pc', (select coalesce(h.label, h.code) from health_devices h where h.info->>'sid' = s.id::text order by h.at desc limit 1)) x
        from auth.sessions s where s.user_id = uid) q), '[]'),
    -- the shop PCs where this founder signed in lately (his sign-in there is a PIN / password on the PC itself)
    'pcs_used', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'code', d.code, 'name', d.name, 'type_id', d.type_id,
               'last_seen_at', d.last_seen_at) order by d.last_seen_at desc)
        from devices d where d.kind = 'pc' and d.deleted_at is null and d.last_user_id = uid and d.last_seen_at > now() - interval '7 days'), '[]'),
    -- the shop PC links with an account of the PC's own (2.1.3)
    'pc_links', (select count(*) from profiles p where p.role = 'device' and p.active and exists (select 1 from auth.sessions s where s.user_id = p.user_id)),
    'staff', (select count(*) from profiles p where p.role = 'staff' and p.active));
end $$;
`;export{e as default};
