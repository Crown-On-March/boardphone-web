const e=`-- 0133: Crown On March POS 3.19 — the cash drawer opened without the app (a key or a hand), approved 2026-12-21
--   (previews drawer-key-watch 1-3b). The shop PC watches the drawer's sensor through the receipt printer and writes
--   'drawer.key' (opened without a sale / button / count), 'drawer.closed' (how long), 'drawer.left' (open too long),
--   'drawer.reason' (why, stops the warning) in the existing category 'drawer' of activity_log.
--   * bp_log_resolved: a 'drawer.reason' resolves its 'drawer.key' alert, like alert.ack.
--   * bp_push_drawer(): the last 30 minutes of drawer.key / drawer.left for the founders' phones (notify-push, kind
--     «🔑 فتح الدرج بدون عملية» in Settings › Notifications).
-- Run after 0132_v318_edit_all.sql. Safe to run twice. Redeploy notify-push after it.

create or replace function bp_log_resolved(lid uuid) returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from activity_log x where x.ref_id = lid and x.action in ('alert.ack','approval.approve','approval.reject','drawer.reason')) $$;

create or replace function bp_push_drawer() returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('drawer_key', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'action', l.action, 'actor_name', l.actor_name,
                          'device_label', l.device_label, 'device_code', l.device_code, 'at', l.at, 'details', l.details) order by l.at)
                        from activity_log l where l.category = 'drawer' and l.created_at > now() - interval '30 minutes'
                          and l.action in ('drawer.key','drawer.left')), '[]'))
$$;
revoke all on function bp_push_drawer() from public, anon, authenticated;
grant execute on function bp_push_drawer() to service_role;
`;export{e as default};
