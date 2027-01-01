const e=`-- 0155 (2027-01-01, approved previews purchase-pay-delivery 01-05): «💳 الدفع والتوصيل». The purchase invoice, the expense and
-- the repair parts order ask «هل دُفعت؟» (yes: the vault of its payment method · no: one payment on its day in «جدولة المصروفات»,
-- no vault goes down before «تم الدفع») and «هل تحتاج توصيلاً؟» (the fee, then paid or later the same way). Mirror of
-- electron/paydeliv.js, electron/repo.js createPurchase / voidPurchase and electron/repairs.js addEvent; rules in
-- shared/paydeliv.mjs (sales_rules.paydeliv). Run after 0154. Safe to run twice. No new table or column, no sync_rules change;
-- an older app keeps working (it calls none of the new functions and sends none of the new fields).
--   * bp_purchases_post (new): a purchase invoice with the answers and the most lines; it saves through bp_purchases_create
--   * bp_expenses_plan (new): an expense not paid yet or with a delivery fee
--   * bp_purchases_void: a cancelled invoice takes its delivery fee with it (its expense or its planned payment)
--   * bp_purchases_list / bp_purchase_json: pay_due / pay_done of an invoice «لم تُدفع بعد»
--   * bp_repairs_event: the delivery fee of a parts order paid later (order: fee_later, fee_due)
--   * bp_once: the two new functions, sent once like the others

-- ============================================================================ the settings the server needs (paydelivSettings)
create or replace function bp_paydeliv_cfg() returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'max', case when coalesce(o->>'max', '') ~ '^\\d{1,3}$' and (o->>'max')::int between 1 and 100 then (o->>'max')::int else 50 end,
    'later', case when o->>'later' = 'sup' then 'sup' else 'all' end,
    'del_cat', bp_uuid_or_null(o->>'del_cat'))
  from (select case when jsonb_typeof(bp_sale_rules()->'paydeliv') = 'object' then bp_sale_rules()->'paydeliv' else '{}'::jsonb end o) s
$$;

-- one answer {paid, method, due} -> {paid: true, method} | {paid: false, due}; refused when it is not complete
create or replace function bp_paydeliv_answer(ans jsonb) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare m text := case when ans->>'method' = 'drawer' then 'cash' else ans->>'method' end; d text := coalesce(ans->>'due', '');
begin
  if ans is null or jsonb_typeof(ans->'paid') is distinct from 'boolean' then perform bp_raise('PAY_ANSWER_REQUIRED'); end if;
  if (ans->>'paid')::boolean then
    if coalesce(m, '') not in ('cash', 'card', 'transfer') then perform bp_raise('INVALID_PAYMENT'); end if;
    return jsonb_build_object('paid', true, 'method', m);
  end if;
  if not (bp_recurring_cfg()->>'on')::boolean then perform bp_raise('RECURRING_OFF'); end if;
  if bp_paydeliv_cfg()->>'later' = 'sup' and bp_role() <> 'owner' and not bp_can('expenses', 'edit') then perform bp_raise('FORBIDDEN'); end if;
  if d !~ '^\\d{4}-\\d{2}-\\d{2}$' or d < bp_today() then perform bp_raise('INVALID_DATE'); end if;
  return jsonb_build_object('paid', false, 'due', d);
end $$;

-- «توصيل مشتريات» (shared/paydeliv.mjs DELIVERY_CAT), or the category chosen in Settings
create or replace function bp_paydeliv_cat() returns uuid language plpgsql security definer set search_path = public as $$
declare c uuid := bp_paydeliv_cfg()->>'del_cat'; did uuid := 'e0a70001-0000-4000-8000-0000000000d4';
begin
  if c is not null and exists (select 1 from expense_categories where expense_categories.id = c and deleted_at is null) then return c; end if;
  insert into expense_categories(id, name_ar, name_en, kind, color) values (did, 'توصيل مشتريات', 'Purchase delivery', 'variable', '#2E8FD0')
  on conflict (id) do update set deleted_at = null, updated_at = greatest(now(), expense_categories.updated_at + interval '1 millisecond')
  where expense_categories.deleted_at is not null;
  return did;
end $$;

-- one payment on one day (electron/recurring.js planOnce), the same id on every device
create or replace function bp_paydeliv_plan(sid uuid, cat uuid, amt bigint, txt text, dt text) returns void
language plpgsql security definer set search_path = public as $$
declare c jsonb := bp_recurring_cfg(); t text := left(coalesce(txt, ''), 300);
begin
  if coalesce(amt, 0) <= 0 or exists (select 1 from expense_series where id = sid) then return; end if;
  if not (c->>'on')::boolean then perform bp_raise('RECURRING_OFF'); end if;
  if coalesce(dt, '') !~ '^\\d{4}-\\d{2}-\\d{2}$' or dt < bp_today() then perform bp_raise('INVALID_DATE'); end if;
  insert into expense_series(id, category_id, amount, variable, payment_method, description, start_date, freq, every, unit, month_last, end_mode, count,
                             on_due, remind_days, remind_time, notify_to, calendar, paused, created_by, created_by_name)
  values (sid, cat, amt, 0, 'transfer', t, dt, 'monthly', 1, 'month', 0, 'count', 1,
          'remind', (c->>'remind_days')::int, c->>'remind_time', 'owners', 1, 0, auth.uid(), bp_me_name());
  perform bp_log('recurring.create', 'expense', 'expense_series', sid::text, t, jsonb_build_object('amount', amt, 'freq', 'monthly', 'start', dt, 'end', 'count'));
end $$;

-- one amount: an expense (paid) or one planned payment (not paid yet) -> {expense} | {later, due}
create or replace function bp_paydeliv_record(eid uuid, sid uuid, cat uuid, amt bigint, txt text, ans jsonb, spent text, att text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(amt, 0) <= 0 then return null; end if;
  if (ans->>'paid')::boolean then
    insert into expenses(id, category_id, amount, description, payment_method, attachment, spent_at, created_by)
    values (eid, cat, amt, left(nullif(txt, ''), 300), ans->>'method', att, coalesce(spent, bp_now_local()), auth.uid())
    on conflict (id) do nothing;
    return jsonb_build_object('expense', eid);
  end if;
  perform bp_paydeliv_plan(sid, cat, amt, txt, ans->>'due');
  return jsonb_build_object('later', sid, 'due', ans->>'due');
end $$;

-- ============================================================================ purchases:post
-- bp_purchases_create's arguments + {paid, paymentMethod ('drawer' = cash), due, deliv: {fee, pay: answer}}
create or replace function bp_purchases_post(a jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare pid uuid := coalesce(nullif(a->>'draftId','')::uuid, nullif(a->>'id','')::uuid, gen_random_uuid());
  pans jsonb; dans jsonb; fee bigint := 0; rec boolean := coalesce((a->>'recordExpense')::boolean, true); res jsonb; p purchases; cat uuid; txt text;
begin
  if exists (select 1 from purchases where id = pid) then return bp_purchases_create(a || jsonb_build_object('id', pid)); end if; -- a retry
  perform bp_can_purchase();
  if jsonb_typeof(a->'items') = 'array' and jsonb_array_length(a->'items') > (bp_paydeliv_cfg()->>'max')::int then perform bp_raise('TOO_MANY_LINES'); end if;
  if jsonb_typeof(a->'paid') = 'boolean' then pans := bp_paydeliv_answer(jsonb_build_object('paid', a->'paid', 'method', a->>'paymentMethod', 'due', a->>'due')); end if;
  if jsonb_typeof(a->'deliv') = 'object' then
    fee := round(bp_num_or(coalesce(nullif(a->'deliv'->>'fee', ''), '0'), 'INVALID_AMOUNT'));
    if fee < 0 or fee > 100000000 then perform bp_raise('INVALID_AMOUNT'); end if;
    if fee > 0 then dans := bp_paydeliv_answer(a->'deliv'->'pay'); end if;
  end if;
  res := bp_purchases_create((a - 'paid' - 'due' - 'deliv') || jsonb_build_object('id', pid)
           || case when pans is null then '{}'::jsonb
                   when (pans->>'paid')::boolean then jsonb_build_object('paymentMethod', pans->>'method')
                   else jsonb_build_object('paymentMethod', 'credit', 'recordExpense', false) end);
  select * into p from purchases where id = pid;
  txt := bp_purchase_label(p.device_code, p.purchase_no) || coalesce(' · ' || p.supplier, '') || coalesce(' · #' || p.supplier_invoice, '');
  if pans is not null and not (pans->>'paid')::boolean and rec and p.total > 0 then
    select id into cat from expense_categories where kind = 'stock' and id <> 'e0a70001-0000-4000-8000-0000000000d3' and deleted_at is null order by created_at, id limit 1;
    if cat is null then
      cat := gen_random_uuid();
      insert into expense_categories(id, name_ar, name_en, kind, color) values (cat, 'شراء بضاعة', 'Stock purchases', 'stock', '#5B3CC4');
    end if;
    perform bp_paydeliv_plan(bp_uuid5(pid::text || ':later'), cat, p.total, txt, pans->>'due');
  end if;
  if dans is not null then
    perform bp_paydeliv_record(bp_uuid5(pid::text || ':deliv'), bp_uuid5(pid::text || ':deliv-later'), bp_paydeliv_cat(), fee, 'توصيل · ' || txt, dans, p.purchased_at, null);
  end if;
  return bp_purchase_json(pid);
end $$;

-- ============================================================================ expenses:plan
-- {key, category_id, amount, description, date, attachment, pay: answer, deliv?: {fee, pay: answer}} (electron/paydeliv.js expensePlan)
create or replace function bp_expenses_plan(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare k text := lower(coalesce(a->>'key', '')); amt bigint; cat uuid := bp_uuid_or_null(a->>'category_id'); ans jsonb; fans jsonb; fee bigint := 0;
  txt text := nullif(trim(coalesce(a->>'description', '')), ''); spent text; m jsonb; d jsonb; att text := nullif(a->>'attachment', '');
begin
  perform bp_require(array['owner','staff']);
  if bp_role() <> 'owner' then perform bp_need('expenses', 'add'); end if;
  if k !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then perform bp_raise('INVALID_ID'); end if;
  amt := round(bp_num_or(a->>'amount', 'INVALID_AMOUNT'));
  if amt is null or amt <= 0 then perform bp_raise('INVALID_AMOUNT'); end if;
  if cat is null or not exists (select 1 from expense_categories where id = cat and deleted_at is null) then perform bp_raise('CATEGORY_REQUIRED'); end if;
  ans := bp_paydeliv_answer(a->'pay');
  if jsonb_typeof(a->'deliv') = 'object' then
    fee := round(bp_num_or(coalesce(nullif(a->'deliv'->>'fee', ''), '0'), 'INVALID_AMOUNT'));
    if fee < 0 or fee > 100000000 then perform bp_raise('INVALID_AMOUNT'); end if;
    if fee > 0 then fans := bp_paydeliv_answer(a->'deliv'->'pay'); end if;
  end if;
  if att is not null and att !~ ('^sb:expenses/' || bp_uuid5(k || ':expense')::text || '/[^/]+$') then att := null; end if;
  spent := case when coalesce(a->>'date', '') ~ '^\\d{4}-\\d{2}-\\d{2}$' then (a->>'date') || ' ' || substr(bp_now_local(), 12) else bp_now_local() end;
  m := bp_paydeliv_record(bp_uuid5(k || ':expense'), bp_uuid5(k || ':later'), cat, amt, txt, ans, spent, case when (ans->>'paid')::boolean then att end);
  if fans is not null then
    d := bp_paydeliv_record(bp_uuid5(k || ':deliv'), bp_uuid5(k || ':deliv-later'), bp_paydeliv_cat(), fee, 'توصيل' || coalesce(' · ' || txt, ''), fans, spent, null);
  end if;
  return jsonb_build_object('main', m, 'deliv', d, 'drawer', 0);
end $$;

-- ============================================================================ an invoice «لم تُدفع بعد»: its planned payment
create or replace function bp_purchase_pay(pid uuid, pm text) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce((select jsonb_build_object('pay_due', s.start_date,
                     'pay_done', exists (select 1 from expense_runs u where u.series_id = s.id and u.status = 'paid' and u.deleted_at is null))
                   from expense_series s where pm = 'credit' and s.id = bp_uuid5(pid::text || ':later') and s.deleted_at is null), '{}'::jsonb)
$$;

-- ============================================================================ the functions that change in place
do $$
declare x record; f text;
begin
  for x in select * from (values
    -- a cancelled invoice takes its delivery fee with it
    ('bp_purchases_void(jsonb)', 1, $o$    insert into audit_log(user_id, action, detail) values (auth.uid(), 'purchase_void', jsonb_build_object('id', pid));$o$,
      $n$    -- 3.29 its delivery fee: the expense, or the planned payment and what was paid of it
    update expenses set deleted_at = now(), updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = bp_uuid5(pid::text || ':deliv') and deleted_at is null;
    select s.id into sid from expense_series s where s.id = bp_uuid5(pid::text || ':deliv-later') and s.deleted_at is null;
    if sid is not null then
      update expenses set deleted_at = now(), updated_at = greatest(now(), updated_at + interval '1 millisecond')
       where deleted_at is null and id in (select u.expense_id from expense_runs u where u.series_id = sid and u.status = 'paid' and u.deleted_at is null);
      update expense_series set deleted_at = now(), updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = sid;
    end if;
    insert into audit_log(user_id, action, detail) values (auth.uid(), 'purchase_void', jsonb_build_object('id', pid));$n$),
    -- pay_due / pay_done of an unpaid invoice
    ('bp_purchases_list(jsonb)', 1, $o$select (to_jsonb(p) - 'sync_xid') || jsonb_build_object('label'$o$,
      $n$select (to_jsonb(p) - 'sync_xid') || bp_purchase_pay(p.id, p.payment_method) || jsonb_build_object('label'$n$),
    ('bp_purchase_json(uuid)', 1, $o$select (to_jsonb(p) - 'sync_xid')
    || jsonb_build_object('label'$o$, $n$select (to_jsonb(p) - 'sync_xid') || bp_purchase_pay(p.id, p.payment_method)
    || jsonb_build_object('label'$n$),
    -- the delivery fee of a parts order paid later: kept on the order, planned at the arrival
    ('bp_repairs_event(jsonb)', 1, $o$lat int[]; bck int[];$o$, $n$lat int[]; bck int[]; fl boolean; fdue text;$n$),
    ('bp_repairs_event(jsonb)', 2, $o$      if jsonb_array_length(pts) > 30 then perform bp_raise('INVALID_INPUT'); end if;$o$,
      $n$      if jsonb_array_length(pts) > 30 then perform bp_raise('INVALID_INPUT'); end if;
      fl := a->'fee_later' = 'true'::jsonb and fee > 0;
      if fl then
        if not (bp_recurring_cfg()->>'on')::boolean then perform bp_raise('RECURRING_OFF'); end if;
        fdue := nullif(trim(coalesce(a->>'fee_due', '')), '');
        if fdue is not null and fdue !~ '^\\d{4}-\\d{2}-\\d{2}$' then perform bp_raise('INVALID_DATE'); end if;
      end if;$n$),
    ('bp_repairs_event(jsonb)', 3, $o$'due', case when cardinality(lat) > 0 then due end,
                 'draft'$o$, $n$'due', case when cardinality(lat) > 0 then due end,
                 'fl', case when fl then true end, 'fdue', case when fl then fdue end,
                 'draft'$n$),
    ('bp_repairs_event(jsonb)', 4, $o$        perform bp_repair_expense(r, fee, cat, 'توصيل قطع الصيانة', 'Repair parts delivery', trim('توصيل ' || coalesce(ordr->>'sup', '')), pay);$o$,
      $n$        fl := coalesce(case when jsonb_typeof(a->'fee_later') = 'boolean' then (a->>'fee_later')::boolean end, ordr->'fl' = 'true'::jsonb) and fee > 0;
        if fl then
          insert into expense_categories(id, name_ar, name_en, kind, color) values (cat, 'توصيل قطع الصيانة', 'Repair parts delivery', 'variable', '#E8A23A') on conflict (id) do nothing;
          fdue := coalesce(nullif(trim(coalesce(a->>'fee_due', '')), ''), ordr->>'fdue', bp_today());
          perform bp_paydeliv_plan(bp_uuid5(k || ':deliv-later'), cat, fee,
            trim('توصيل ' || coalesce(ordr->>'sup', '')) || ' · ' || bp_repair_label(r.device_code, r.repair_no), greatest(fdue, bp_today()));
        else
          perform bp_repair_expense(r, fee, cat, 'توصيل قطع الصيانة', 'Repair parts delivery', trim('توصيل ' || coalesce(ordr->>'sup', '')), pay);
        end if;$n$),
    ('bp_repairs_event(jsonb)', 5, $o$'ev', 'arrived', 'key', k, 'sup', ordr->>'sup', 'fee', fee, 'pay', pay,$o$,
      $n$'ev', 'arrived', 'key', k, 'sup', ordr->>'sup', 'fee', fee, 'pay', pay, 'fl', case when fl then true end, 'fdue', case when fl then greatest(fdue, bp_today()) end,$n$),
    -- sent once
    ('bp_once(jsonb)', 1, $o$    when 'bp_purchases_create' then res := bp_purchases_create(p);$o$,
      $n$    when 'bp_purchases_create' then res := bp_purchases_create(p);
    when 'bp_purchases_post' then res := bp_purchases_post(p);
    when 'bp_expenses_plan' then res := bp_expenses_plan(p);$n$)
    ) v(fn, step, o, n) loop
    -- without carriage returns: the same whether this file (or an older one) was pasted from Windows or not, and safe to run again
    f := replace(pg_get_functiondef(x.fn::regprocedure), E'\\r', '');
    if position(replace(x.n, E'\\r', '') in f) = 0 then
      if position(replace(x.o, E'\\r', '') in f) = 0 then raise exception '%: step % was not found', x.fn, x.step; end if;
      execute replace(f, replace(x.o, E'\\r', ''), replace(x.n, E'\\r', ''));
    end if;
  end loop;
end $$;

-- ============================================================================ grants
do $$ declare f text; begin
  foreach f in array array['bp_paydeliv_cfg()', 'bp_paydeliv_answer(jsonb)', 'bp_paydeliv_cat()', 'bp_paydeliv_plan(uuid, uuid, bigint, text, text)',
                           'bp_paydeliv_record(uuid, uuid, uuid, bigint, text, jsonb, text, text)', 'bp_purchase_pay(uuid, text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array['bp_purchases_post(jsonb)', 'bp_expenses_plan(jsonb)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
`;export{e as default};
