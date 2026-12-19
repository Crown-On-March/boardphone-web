const e=`-- 2026-12-19 («مسح الحضور» previews 1-3, approved): the owner can clear clock-in / clock-out records.
--   * bp_attendance_clear_count (owner): how many live punches a filter covers, per person (the card's summary)
--   * bp_attendance_clear (owner, the word مسح, the owner PIN when one is set): soft-deletes the punches of the filter
--     (deleted_at, so every PC drops them with the next pull) and keeps the list of ids in attendance_clears
--   * bp_attendance_clears (owner): the last clears, for «استرجاع آخر مسح»
--   * bp_attendance_clear_restore (owner, within 30 days): brings the punches of one clear back
--   * the trial reset gets a new pick 'attendance' (punches made up to the reset point, soft-deleted, copied to trial_backup)
-- Same rules as electron/attendance.js clear / clearRestore and shared/attclear.mjs.
-- filter a: {mode: 'all' | 'before' | 'range', from: 'YYYY-MM-DD', to: 'YYYY-MM-DD', user_ids: [uuid] | null}
--   all: every live punch; before: work_date < to; range: from <= work_date <= to

create table if not exists attendance_clears (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  by_id uuid, by_name text,
  filter jsonb not null default '{}',
  ids uuid[] not null default '{}',
  counts jsonb not null default '{}',
  restored_at timestamptz, restored_by uuid);
alter table attendance_clears enable row level security;
revoke all on attendance_clears from public, anon, authenticated;

create or replace function bp_att_clear_ids(a jsonb) returns uuid[] language plpgsql stable security definer set search_path = public as $$
declare m text := coalesce(a->>'mode', 'all'); f text := a->>'from'; t text := a->>'to'; u uuid[];
begin
  if m not in ('all', 'before', 'range') then perform bp_raise('INVALID_INPUT'); end if;
  if m in ('before', 'range') and coalesce(t, '') !~ '^\\d{4}-\\d{2}-\\d{2}$' then perform bp_raise('INVALID_INPUT'); end if;
  if m = 'range' and (coalesce(f, '') !~ '^\\d{4}-\\d{2}-\\d{2}$' or f > t) then perform bp_raise('INVALID_INPUT'); end if;
  if jsonb_typeof(a->'user_ids') = 'array' then
    if jsonb_array_length(a->'user_ids') = 0 or jsonb_array_length(a->'user_ids') > 500 then perform bp_raise('INVALID_INPUT'); end if;
    u := array(select bp_uuid_or_null(x) from jsonb_array_elements_text(a->'user_ids') x);
    if array_position(u, null) is not null then perform bp_raise('INVALID_INPUT'); end if;
  end if;
  return array(select id from attendance
                where deleted_at is null
                  and (m = 'all' or (m = 'before' and work_date < t) or (m = 'range' and work_date >= f and work_date <= t))
                  and (u is null or user_id = any (u)));
end $$;

create or replace function bp_attendance_clear_count(a jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare ids uuid[];
begin
  perform bp_require(array['owner']);
  ids := bp_att_clear_ids(coalesce(a, '{}'));
  return jsonb_build_object('n', cardinality(ids),
    'from', (select min(work_date) from attendance where id = any (ids)),
    'to', (select max(work_date) from attendance where id = any (ids)),
    'people', coalesce((select jsonb_agg(jsonb_build_object('user_id', user_id, 'user_name', nm, 'n', c) order by c desc, nm)
                          from (select user_id, max(user_name) nm, count(*)::int c from attendance where id = any (ids) group by user_id) z), '[]'));
end $$;

create or replace function bp_attendance_clear(a jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare ids uuid[]; cid uuid := gen_random_uuid(); m staff_access; pin text := coalesce(a->>'pin', ''); cnt jsonb; f jsonb;
begin
  perform bp_require(array['owner']);
  if coalesce(trim(a->>'confirm'), '') <> 'مسح' then perform bp_raise('CONFIRM_REQUIRED'); end if;
  if exists (select 1 from staff_access where role = 'owner' and active = 1 and deleted_at is null and pin_hash is not null) then
    if bp_pin_failures() >= 5 then return bp_fail('PIN_LOCKED'); end if;
    if pin ~ '^\\d{4,6}$' then
      select * into m from staff_access where role = 'owner' and active = 1 and deleted_at is null and pin_hash is not null
         and extensions.crypt(pin, pin_hash) = pin_hash order by created_at limit 1;
    end if;
    if m.id is null then return bp_pin_failed('attendance_clear'); end if;
  end if;
  f := jsonb_build_object('mode', coalesce(a->>'mode', 'all'), 'from', a->'from', 'to', a->'to', 'user_ids', a->'user_ids');
  ids := bp_att_clear_ids(f);
  if cardinality(ids) = 0 then perform bp_raise('NOTHING_TO_CLEAR'); end if;
  cnt := bp_attendance_clear_count(f);
  update attendance set deleted_at = now(), updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = any (ids);
  insert into attendance_clears(id, by_id, by_name, filter, ids, counts)
  values (cid, auth.uid(), (select display_name from profiles where user_id = auth.uid()), f, ids, cnt);
  perform bp_log('attendance.clear', 'attendance', 'attendance', cid::text, null, f || jsonb_build_object('n', cardinality(ids), 'from', cnt->'from', 'to', cnt->'to'), 'alert');
  return jsonb_build_object('id', cid, 'n', cardinality(ids), 'from', cnt->'from', 'to', cnt->'to', 'people', cnt->'people');
end $$;

create or replace function bp_attendance_clears(a jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform bp_require(array['owner']);
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'at', at, 'by_name', by_name, 'filter', filter, 'n', cardinality(ids),
                                                       'from', counts->'from', 'to', counts->'to', 'restored_at', restored_at,
                                                       'can_restore', restored_at is null and at > now() - interval '30 days') order by at desc)
                     from (select * from attendance_clears order by at desc limit 10) z), '[]');
end $$;

create or replace function bp_attendance_clear_restore(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c attendance_clears; n int;
begin
  perform bp_require(array['owner']);
  select * into c from attendance_clears where id = bp_id_arg(a) for update;
  if c.id is null then perform bp_raise('NOT_FOUND'); end if;
  if c.restored_at is not null or c.at <= now() - interval '30 days' then perform bp_raise('RESTORE_EXPIRED'); end if;
  update attendance set deleted_at = null, updated_at = greatest(now(), updated_at + interval '1 millisecond')
   where id = any (c.ids) and deleted_at is not null;
  get diagnostics n = row_count;
  update attendance_clears set restored_at = now(), restored_by = auth.uid() where id = c.id;
  perform bp_log('attendance.clear_restore', 'attendance', 'attendance', c.id::text, null, jsonb_build_object('n', n), 'alert');
  return jsonb_build_object('id', c.id, 'n', n);
end $$;

-- the trial reset: a new pick 'attendance'
create or replace function bp_trial_check(t jsonb) returns void language plpgsql immutable set search_path = public as $$
begin
  if t is null or jsonb_typeof(t) = 'null' then return; end if;
  if jsonb_typeof(t) <> 'object'
     or (t ? 'start' and jsonb_typeof(t->'start') <> 'null' and coalesce(t->>'start', '') !~ '^\\d{4}-\\d{2}-\\d{2}$')
     or (t ? 'days' and (jsonb_typeof(t->'days') <> 'number' or (t->>'days')::numeric not between 7 and 30 or (t->>'days')::numeric <> round((t->>'days')::numeric)))
     or (t ? 'remind' and (jsonb_typeof(t->'remind') <> 'number' or (t->>'remind')::numeric not between 0 and 14 or (t->>'remind')::numeric <> round((t->>'remind')::numeric)))
     or (t ? 'pick' and (jsonb_typeof(t->'pick') <> 'array'
                         or exists (select 1 from jsonb_array_elements(t->'pick') p where jsonb_typeof(p) <> 'string' or p #>> '{}' not in ('sales','numbers','vaults','stock','expenses','attendance')))) then
    perform bp_raise('TEMPLATE_INVALID');
  end if;
end $$;

create or replace function bp_trial_picks(a jsonb) returns text[] language plpgsql immutable set search_path = public as $$
declare s text[] := array(select distinct p #>> '{}' from jsonb_array_elements(case when jsonb_typeof(a) = 'array' then a else '[]' end) p
                          where jsonb_typeof(p) = 'string' and p #>> '{}' in ('sales','numbers','vaults','stock','expenses','attendance'));
begin
  if 'numbers' = any (s) and not ('sales' = any (s)) then s := array_append(s, 'sales'); end if;
  if 'sales' = any (s) and not ('vaults' = any (s)) then s := array_append(s, 'vaults'); end if;
  if 'stock' = any (s) and not ('sales' = any (s) or 'expenses' = any (s)) then s := array_remove(s, 'stock'); end if;
  return array(select x from unnest(array['sales','numbers','vaults','stock','expenses','attendance']) x where x = any (s));
end $$;

-- bp_trial_reset as in 0031, plus the attendance pick at the end
create or replace function bp_trial_reset(a jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare p text[]; rid uuid := gen_random_uuid(); cut timestamptz := now(); m staff_access; pin text := coalesce(a->>'pin', '');
  cnt jsonb := '{}'; n int; sales_ids uuid[]; adj_ids uuid[]; edit_ids uuid[]; pur_ids uuid[]; exp_ids uuid[]; mv record;
begin
  perform bp_require(array['owner']);
  if coalesce(a->>'confirm', '') <> 'تصفير' then perform bp_raise('CONFIRM_REQUIRED'); end if;
  if not bp_trial_open() then perform bp_raise('TRIAL_OVER'); end if;
  p := bp_trial_picks(a->'picks');
  if cardinality(p) = 0 then perform bp_raise('INVALID_INPUT'); end if;
  if exists (select 1 from staff_access where role = 'owner' and active = 1 and deleted_at is null and pin_hash is not null) then
    if bp_pin_failures() >= 5 then return bp_fail('PIN_LOCKED'); end if;
    if pin ~ '^\\d{4,6}$' then
      select * into m from staff_access where role = 'owner' and active = 1 and deleted_at is null and pin_hash is not null
         and extensions.crypt(pin, pin_hash) = pin_hash order by created_at limit 1;
    end if;
    if m.id is null then return bp_pin_failed('trial_reset'); end if;
  end if;
  perform set_config('bp.trial_wipe', '1', true);
  insert into trial_resets(id, kind, at, picks, by_id, by_name, note)
  values (rid, 'reset', cut, to_jsonb(p), auth.uid(), (select display_name from profiles where user_id = auth.uid()), left(nullif(trim(a->>'note'), ''), 200));

  if 'sales' = any (p) then
    sales_ids := array(select id from sales where created_at <= cut);
    adj_ids := array(select id from adjustments where created_at <= cut or sale_id = any (sales_ids));
    edit_ids := array(select id from sale_edits where created_at <= cut or sale_id = any (sales_ids));
  end if;
  if 'expenses' = any (p) then
    pur_ids := array(select id from purchases where created_at <= cut);
    exp_ids := array(select id from expenses where created_at <= cut);
  end if;

  insert into trial_backup(reset_id, tbl, row)
  select rid, 'sales', to_jsonb(x) from sales x where x.id = any (sales_ids)
  union all select rid, 'sale_items', to_jsonb(x) from sale_items x where x.sale_id = any (sales_ids)
  union all select rid, 'adjustments', to_jsonb(x) from adjustments x where x.id = any (adj_ids)
  union all select rid, 'adjustment_items', to_jsonb(x) from adjustment_items x where x.adjustment_id = any (adj_ids)
  union all select rid, 'sale_edits', to_jsonb(x) from sale_edits x where x.id = any (edit_ids)
  union all select rid, 'purchases', to_jsonb(x) from purchases x where x.id = any (pur_ids)
  union all select rid, 'purchase_items', to_jsonb(x) from purchase_items x where x.purchase_id = any (pur_ids)
  union all select rid, 'expenses', to_jsonb(x) from expenses x where x.id = any (exp_ids);
  if 'vaults' = any (p) then
    insert into trial_backup(reset_id, tbl, row)
    select rid, 'vault_moves', to_jsonb(x) from vault_moves x where x.created_at <= cut
    union all select rid, 'sale_vaults', to_jsonb(x) from sale_vaults x where x.created_at <= cut or x.sale_id = any (sales_ids)
    union all select rid, 'day_closes', to_jsonb(x) from day_closes x where x.created_at <= cut;
  end if;

  if 'stock' = any (p) then
    for mv in select product_id, sum(change) ch, count(*) c from stock_moves
               where deleted_at is null and ref_id = any (coalesce(sales_ids, '{}') || coalesce(adj_ids, '{}') || coalesce(edit_ids, '{}') || coalesce(pur_ids, '{}'))
               group by product_id loop
      update products set stock = stock - mv.ch, updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = mv.product_id;
    end loop;
    insert into trial_backup(reset_id, tbl, row)
    select rid, 'stock_moves', to_jsonb(x) from stock_moves x
     where x.ref_id = any (coalesce(sales_ids, '{}') || coalesce(adj_ids, '{}') || coalesce(edit_ids, '{}') || coalesce(pur_ids, '{}'));
    delete from stock_moves where ref_id = any (coalesce(sales_ids, '{}') || coalesce(adj_ids, '{}') || coalesce(edit_ids, '{}') || coalesce(pur_ids, '{}'));
    get diagnostics n = row_count; cnt := cnt || jsonb_build_object('stock_moves', n);
  end if;

  if 'vaults' = any (p) then
    delete from sale_vaults where created_at <= cut or sale_id = any (sales_ids);
    delete from vault_moves where created_at <= cut;
    get diagnostics n = row_count; cnt := cnt || jsonb_build_object('vault_moves', n);
    delete from day_closes where created_at <= cut;
    get diagnostics n = row_count; cnt := cnt || jsonb_build_object('day_closes', n);
  end if;

  if 'sales' = any (p) then
    delete from adjustment_items where adjustment_id = any (adj_ids);
    update sale_edits set cn_id = null, dn_id = null where id = any (edit_ids);
    delete from adjustments where id = any (adj_ids);
    delete from sale_edits where id = any (edit_ids);
    delete from sale_items where sale_id = any (sales_ids);
    delete from invoice_links where sale_id = any (sales_ids);
    update repairs set sale_id = null, updated_at = greatest(now(), updated_at + interval '1 millisecond') where sale_id = any (sales_ids);
    update notes set sale_id = null, updated_at = greatest(now(), updated_at + interval '1 millisecond') where sale_id = any (sales_ids);
    delete from sales where id = any (sales_ids);
    cnt := cnt || jsonb_build_object('sales', cardinality(sales_ids), 'total', (select coalesce(sum((row->>'total')::bigint), 0) from trial_backup where reset_id = rid and tbl = 'sales' and row->>'status' <> 'void'),
                                     'adjustments', cardinality(adj_ids));
  end if;
  if 'numbers' = any (p) then
    update invoice_counters set next_no = case when device_code = 'W' then 1001 else 1 end where device_code in ('W', 'CN-W', 'DN-W');
    if 'expenses' = any (p) then update invoice_counters set next_no = 1 where device_code = 'PW'; end if;
  end if;
  if 'expenses' = any (p) then
    delete from purchase_items where purchase_id = any (pur_ids);
    delete from purchases where id = any (pur_ids);
    delete from expenses where id = any (exp_ids);
    cnt := cnt || jsonb_build_object('purchases', cardinality(pur_ids), 'expenses', cardinality(exp_ids));
  end if;
  -- punches: soft-deleted (deleted_at), so a PC drops them with the pull as well
  if 'attendance' = any (p) then
    insert into trial_backup(reset_id, tbl, row)
    select rid, 'attendance', to_jsonb(x) from attendance x where x.deleted_at is null and x.created_at <= cut;
    update attendance set deleted_at = now(), updated_at = greatest(now(), updated_at + interval '1 millisecond')
     where deleted_at is null and created_at <= cut;
    get diagnostics n = row_count; cnt := cnt || jsonb_build_object('attendance', n);
  end if;
  if 'vaults' = any (p) then
    for mv in select key::uuid vid, value::bigint b from jsonb_each_text(bp_vault_balances(null)) where key <> '' and value::bigint <> 0 loop
      perform bp_vault_move(null, mv.vid, -mv.b, 'adjust', rid, 'تصفير', 'تصفير فترة التجربة', null);
    end loop;
  end if;
  update trial_resets set counts = cnt where id = rid;
  perform set_config('bp.trial_wipe', '0', true);
  perform bp_log('trial.reset', 'reset', 'trial', rid::text, null, jsonb_build_object('picks', to_jsonb(p)) || cnt, 'alert');
  return (select to_jsonb(r) - 'sync_xid' from trial_resets r where id = rid);
end $$;

-- bp_trial_state as in 0031, plus the count of live punches
create or replace function bp_trial_state(a jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform bp_require(array['owner', 'staff']);
  return jsonb_build_object(
    'resets', coalesce((select jsonb_agg(to_jsonb(r) - 'sync_xid' order by at) from trial_resets r where deleted_at is null), '[]'),
    'counts', jsonb_build_object(
      'sales', (select count(*) from sales), 'total', (select coalesce(sum(total), 0) from sales where status <> 'void'),
      'next_w', (select next_no from invoice_counters where device_code = 'W'),
      'vaults', (select count(*) from vaults where deleted_at is null), 'vault_moves', (select count(*) from vault_moves),
      'balance', (select coalesce(sum(value::bigint), 0) from jsonb_each_text(bp_vault_balances(null)) where key <> ''),
      'expenses', (select count(*) from expenses where deleted_at is null), 'purchases', (select count(*) from purchases where deleted_at is null),
      'attendance', (select count(*) from attendance where deleted_at is null)));
end $$;

do $$ declare f text; begin
  foreach f in array array['bp_attendance_clear_count(jsonb)', 'bp_attendance_clear(jsonb)', 'bp_attendance_clears(jsonb)', 'bp_attendance_clear_restore(jsonb)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  revoke all on function bp_att_clear_ids(jsonb) from public, anon, authenticated;
end $$;
`;export{e as default};
