const e=`-- 0157: Crown On March POS — watching the cash drawer must never stop silently (approved 2027-01-02, previews
--   drawer-sensor-fix 1-2). The shop PC writes 'drawer.watch_off' (watching is on but the printer has not answered the
--   drawer sensor for 2 minutes: a key opening would go unseen) and 'drawer.watch_on' (it answers: once after the app
--   starts, and when it answers again) in the existing category 'drawer' of activity_log.
--   * bp_push_drawer(): also hands 'drawer.watch_off' to notify-push (kind «drawer_watch», founders' phones)
--   * bp_health_drawer(): the «صحة المنصة» line «مراقبة الدرج» (shop PCs): warn when a PC's latest watch line in 3 days
--     is watch_off, ok when one answered, off when no PC watches a drawer; one line patched into bp_health_checks
--     after the 0148 gsync line (the earlier checks kept)
-- Safe to run twice.

create or replace function bp_push_drawer() returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('drawer_key', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'action', l.action, 'actor_name', l.actor_name,
                          'device_label', l.device_label, 'device_code', l.device_code, 'at', l.at, 'details', l.details) order by l.at)
                        from activity_log l where l.category = 'drawer' and l.created_at > now() - interval '30 minutes'
                          and l.action in ('drawer.key','drawer.left','drawer.watch_off')), '[]'))
$$;
revoke all on function bp_push_drawer() from public, anon, authenticated;
grant execute on function bp_push_drawer() to service_role;

create or replace function bp_health_drawer() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare n bigint; it jsonb; seen bigint;
begin
  with last as (
    select distinct on (coalesce(nullif(device_code, ''), device_label)) device_label, device_code, action, local_at
      from activity_log where category = 'drawer' and action in ('drawer.watch_off', 'drawer.watch_on') and created_at > now() - interval '3 days'
     order by coalesce(nullif(device_code, ''), device_label), created_at desc)
  select count(*) filter (where action = 'drawer.watch_off'),
         coalesce(jsonb_agg(jsonb_build_object('label', coalesce(device_label, device_code), 'text', left(coalesce(local_at::text, ''), 16))) filter (where action = 'drawer.watch_off'), '[]'),
         count(*)
    into n, it, seen from last;
  return jsonb_build_object('id', 'drawer_watch', 'lv', case when seen = 0 then 'off' when n > 0 then 'warn' else 'ok' end, 'n', n, 'items', it);
end $$;
revoke all on function bp_health_drawer() from public, anon, authenticated;

do $$
declare f text := pg_get_functiondef('public.bp_health_checks()'::regprocedure);
  anchor text := '  out := out || jsonb_build_array(bp_health_gsync()); -- 0148 Google contacts sync';
begin
  f := replace(f, chr(13), '');
  if position('bp_health_drawer' in f) = 0 then
    if position(anchor in f) = 0 then raise exception 'bp_health_checks: the 0148 gsync line was not found'; end if;
    execute replace(f, anchor, anchor || chr(10) || '  out := out || jsonb_build_array(bp_health_drawer()); -- 0157 drawer watching');
  end if;
end $$;
`;export{e as default};
