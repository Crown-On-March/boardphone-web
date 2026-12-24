const e=`-- 0135_v3181_health_run_fix: «🩺 صحة المنصة» «افحص الآن» failed with HTTP 400 "DELETE requires a WHERE clause".
-- bp_health_checks() empties its temp table hc_pcs with a bare DELETE; calls that come through the cloud API
-- (PostgREST) run with the safeupdate guard, which refuses a DELETE without a WHERE. The daily pg_cron run was not
-- affected (it does not go through the API). Re-create the function with "where true". Safe to re-run.
do $$
declare f text := pg_get_functiondef('public.bp_health_checks()'::regprocedure);
begin
  if position('delete from hc_pcs;' in f) > 0 then
    execute replace(f, 'delete from hc_pcs;', 'delete from hc_pcs where true;');
  end if;
end $$;
`;export{e as default};
