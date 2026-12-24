const e=`-- 0136_v319_recurring_unpay: the day close «⏳ لم يُدفع بعد» (approved preview dayclose-simple 08). An auto series
-- records its expense on the due day even when it was not paid; the close asks, and «not paid yet» takes that
-- expense away and leaves the payment due today (a 'moved' run dated today), so the drawer's expected cash is right
-- and the payment waits for «دفع» in the recurring expenses. Same rights as skip / move (bp_recurring_gate('pay')).
-- Safe to re-run.
create or replace function bp_recurring_unpay(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
#variable_conflict use_variable
declare s expense_series; due text := a->>'due'; cur expense_runs; x expense_runs; today text := to_char(now() at time zone 'Asia/Riyadh', 'YYYY-MM-DD');
begin
  perform bp_recurring_gate('pay');
  s := bp_recurring_series_for(bp_uuid_or_null(a->>'series_id'), false);
  perform bp_recurring_due_ok(s, due);
  select * into cur from expense_runs where id = bp_run_id(s.id, due) and deleted_at is null;
  if cur.id is null or cur.status <> 'paid' then perform bp_raise('INVALID_INPUT'); end if;
  if cur.expense_id is not null then
    update expenses set deleted_at = now(), updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = cur.expense_id and deleted_at is null;
  end if;
  update expense_runs set status = 'moved', expense_id = null, date_to = today, snooze_until = null, auto = 0, by_id = auth.uid(), by_name = bp_me_name(),
    updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = cur.id returning * into x;
  perform bp_log('recurring.unpay', 'expense', 'expense_series', s.id::text, s.description, jsonb_build_object('due', due, 'expense_id', cur.expense_id));
  return jsonb_build_object('ok', true, 'run', to_jsonb(x) - 'sync_xid');
end $$;
revoke all on function bp_recurring_unpay(jsonb) from public, anon;
grant execute on function bp_recurring_unpay(jsonb) to authenticated;
`;export{e as default};
