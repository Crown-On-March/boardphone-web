const e=`-- 0142 (2026-12-26): «عمليات رفضتها السحابة» on a PC whose invoice letter was changed (Settings › الأجهزة, 3.13: A -> B).
-- The cloud checks that the activity log / attendance / new approvals a PC sends carry the letter of the PC's cloud account
-- (profiles.device_code), which is set once when the PC is linked. Changing the letter on the PC did not change it, so every
-- row the PC wrote after the change was refused (RESERVED_SERIES) and stayed only on that PC. Run after 0141. Safe to run
-- twice. No new table or column, no sync_rules change; an older app keeps working.
--   * bp_sync_push: such a row is also accepted when it names a PC of the shop (devices.id = device_id), with the letter the
--     PC had when it wrote the row; an approval names no PC: the letter of any PC of the shop. 'W' / 'PW' (the phone's and
--     the web's) stay refused, and so does a row of an unknown PC.
--   * bp_health_checks: «sync_rejected» counted a row twice (rejected + failed, a failed row is also a rejected one); it
--     now takes the larger of the two and shows the reason the PC reports (info.reject_why).
--   * bp_health_report: keeps info.reject_why («activity_log: RESERVED_SERIES ×74»).

do $$
declare f text := pg_get_functiondef('public.bp_sync_push(jsonb)'::regprocedure);
  old_chk constant text := 'or (me.device_code is not null and (r->>''device_code'') <> me.device_code) then';
  new_chk constant text := replace('or (me.device_code is not null and (r->>''device_code'') <> me.device_code
               and not ((r->>''device_code'') ~ ''^[A-VX-Z]$'' and exists (select 1 from devices dv where dv.kind = ''pc''
                          and case when bp_uuid_or_null(r->>''device_id'') is null then dv.code = r->>''device_code''
                                   else dv.id = bp_uuid_or_null(r->>''device_id'') end))) then', chr(13), '');
begin
  if position('from devices dv where dv.kind = ''pc''' in f) = 0 then
    if position(old_chk in f) = 0 then raise exception 'bp_sync_push: the device letter check was not found'; end if;
    execute replace(f, old_chk, new_chk);
  end if;
end $$;

do $$
declare f text := pg_get_functiondef('public.bp_health_checks()'::regprocedure);
  old_n constant text := replace('select coalesce(sum(coalesce((info->>''rejected'')::int, 0) + coalesce((info->>''failed'')::int, 0)), 0),
           coalesce(jsonb_agg(jsonb_build_object(''label'', coalesce(label, code), ''text'', coalesce(info->>''last_error'', ''''))) filter (where coalesce((info->>''rejected'')::int, 0) + coalesce((info->>''failed'')::int, 0) > 0), ''[]'')', chr(13), '');
  new_n constant text := replace('select coalesce(sum(greatest(coalesce((info->>''rejected'')::int, 0), coalesce((info->>''failed'')::int, 0))), 0),
           coalesce(jsonb_agg(jsonb_build_object(''label'', coalesce(label, code), ''text'', coalesce(info->>''reject_why'', info->>''last_error'', ''''))) filter (where greatest(coalesce((info->>''rejected'')::int, 0), coalesce((info->>''failed'')::int, 0)) > 0), ''[]'')', chr(13), '');
begin
  if position('reject_why' in f) = 0 then
    if position(old_n in f) = 0 then raise exception 'bp_health_checks: the sync_rejected count was not found'; end if;
    execute replace(f, old_n, new_n);
  end if;
end $$;

do $$
declare f text := pg_get_functiondef('public.bp_health_report(jsonb)'::regprocedure);
  old_k constant text := '''last_error'', left(i->>''last_error'', 60),';
  new_k constant text := '''last_error'', left(i->>''last_error'', 60), ''reject_why'', left(i->>''reject_why'', 120),';
begin
  if position('reject_why' in f) = 0 then
    if position(old_k in f) = 0 then raise exception 'bp_health_report: the info list was not found'; end if;
    execute replace(f, old_k, new_k);
  end if;
end $$;
`;export{e as default};
