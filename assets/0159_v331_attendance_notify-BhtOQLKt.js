const e=`-- 0159: Crown On March POS — staff clock in / clock off notifications (approved 2027-01-02, previews
--   staff-clock-notify-previews 1-2). The shop PC already writes 'attendance.in' / 'attendance.out' /
--   'attendance.auto_close' / 'attendance.undo' lines (category 'attendance') into activity_log.
--   * bp_push_attendance(): hands the last 30 minutes of those lines to notify-push (kind «attendance», founders' phones
--     by default; shared/notify.mjs attAlerts decides what is sent). Read only: no table, no data change.
--   Redeploy notify-push after running this.
-- Safe to run twice.

create or replace function bp_push_attendance() returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('attendance', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'action', l.action, 'entity_id', l.entity_id,
                          'entity_label', l.entity_label, 'actor_name', l.actor_name, 'device_label', l.device_label, 'at', l.at,
                          'local_at', l.local_at, 'details', l.details) order by l.at)
                        from activity_log l where l.category = 'attendance' and l.created_at > now() - interval '30 minutes'
                          and l.action in ('attendance.in', 'attendance.out', 'attendance.auto_close', 'attendance.undo')), '[]'))
$$;
revoke all on function bp_push_attendance() from public, anon, authenticated;
grant execute on function bp_push_attendance() to service_role;
`;export{e as default};
