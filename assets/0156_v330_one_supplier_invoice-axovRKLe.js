const e=`-- 3.30 one supplier order = one invoice and one delivery fee (approved previews expense-items-previews 05-07, 2027-01-01).
-- Mirror of electron/repo.js createPurchase (later), payState and electron/repairs.js addEvent (grp, fshare). Run AFTER 0155.
--   * bp_purchases_post: {paid: true, paymentMethod, later: {amount, due}} = one invoice paid partly: an expense for what is
--     paid now and one planned payment (its ':later' id) for the rest
--   * bp_purchase_pay: + pay_part (paid partly) and deliv_fee (the invoice's delivery fee, expense or planned payment)
--   * bp_repair_later: what the invoice planned already is not planned twice (the same id)
--   * bp_repairs_event: order {grp} = the parts join this supplier's open order (no delivery fee of their own);
--     arrived {fshare} = the customer's share of the order's delivery fee on this ticket
--   * «تفصيل بالأصناف» (previews 01-04): expenses.items / expense_series.items, bp_expenses_save / _list / _plan,
--     bp_recurring_pay; sync_rules 46
-- Safe to run again.

-- ============================================================================ purchases:post
create or replace function bp_purchases_post(a jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare pid uuid := coalesce(nullif(a->>'draftId','')::uuid, nullif(a->>'id','')::uuid, gen_random_uuid());
  pans jsonb; dans jsonb; lans jsonb; lamt bigint := 0; fee bigint := 0; rec boolean := coalesce((a->>'recordExpense')::boolean, true);
  res jsonb; p purchases; cat uuid; txt text;
begin
  if exists (select 1 from purchases where id = pid) then return bp_purchases_create(a || jsonb_build_object('id', pid)); end if; -- a retry
  perform bp_can_purchase();
  if jsonb_typeof(a->'items') = 'array' and jsonb_array_length(a->'items') > (bp_paydeliv_cfg()->>'max')::int then perform bp_raise('TOO_MANY_LINES'); end if;
  if jsonb_typeof(a->'paid') = 'boolean' then pans := bp_paydeliv_answer(jsonb_build_object('paid', a->'paid', 'method', a->>'paymentMethod', 'due', a->>'due')); end if;
  -- 3.30 paid partly: the rest waits as one payment on its day
  if pans is not null and (pans->>'paid')::boolean and jsonb_typeof(a->'later') = 'object' then
    lamt := round(bp_num_or(coalesce(nullif(a->'later'->>'amount', ''), '0'), 'INVALID_AMOUNT'));
    if lamt <= 0 then perform bp_raise('INVALID_AMOUNT'); end if;
    lans := bp_paydeliv_answer(jsonb_build_object('paid', false, 'due', a->'later'->>'due'));
  end if;
  if jsonb_typeof(a->'deliv') = 'object' then
    fee := round(bp_num_or(coalesce(nullif(a->'deliv'->>'fee', ''), '0'), 'INVALID_AMOUNT'));
    if fee < 0 or fee > 100000000 then perform bp_raise('INVALID_AMOUNT'); end if;
    if fee > 0 then dans := bp_paydeliv_answer(a->'deliv'->'pay'); end if;
  end if;
  res := bp_purchases_create((a - 'paid' - 'due' - 'deliv' - 'later') || jsonb_build_object('id', pid)
           || case when pans is null then '{}'::jsonb
                   when (pans->>'paid')::boolean then jsonb_build_object('paymentMethod', pans->>'method')
                   else jsonb_build_object('paymentMethod', 'credit', 'recordExpense', false) end);
  select * into p from purchases where id = pid;
  txt := bp_purchase_label(p.device_code, p.purchase_no) || coalesce(' · ' || p.supplier, '') || coalesce(' · #' || p.supplier_invoice, '');
  if rec and p.total > 0 and ((pans is not null and not (pans->>'paid')::boolean) or lans is not null) then
    select id into cat from expense_categories where kind = 'stock' and id <> 'e0a70001-0000-4000-8000-0000000000d3' and deleted_at is null order by created_at, id limit 1;
    if cat is null then
      cat := gen_random_uuid();
      insert into expense_categories(id, name_ar, name_en, kind, color) values (cat, 'شراء بضاعة', 'Stock purchases', 'stock', '#5B3CC4');
    end if;
    if lans is not null then
      if lamt >= p.total then perform bp_raise('INVALID_AMOUNT'); end if;
      -- the invoice's expense is what was paid now
      update expenses set amount = p.total - lamt, updated_at = greatest(now(), updated_at + interval '1 millisecond')
       where id = p.expense_id and deleted_at is null and amount = p.total;
      perform bp_paydeliv_plan(bp_uuid5(pid::text || ':later'), cat, lamt, txt, lans->>'due');
    else
      perform bp_paydeliv_plan(bp_uuid5(pid::text || ':later'), cat, p.total, txt, pans->>'due');
    end if;
  end if;
  if dans is not null then
    perform bp_paydeliv_record(bp_uuid5(pid::text || ':deliv'), bp_uuid5(pid::text || ':deliv-later'), bp_paydeliv_cat(), fee, 'توصيل · ' || txt, dans, p.purchased_at, null);
  end if;
  return bp_purchase_json(pid);
end $$;

-- ============================================================================ an invoice's planned payment and delivery fee
create or replace function bp_purchase_pay(pid uuid, pm text) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce((select jsonb_strip_nulls(jsonb_build_object('pay_due', s.start_date,
                     'pay_done', exists (select 1 from expense_runs u where u.series_id = s.id and u.status = 'paid' and u.deleted_at is null),
                     'pay_part', case when pm <> 'credit' then true end))
                   from expense_series s where s.id = bp_uuid5(pid::text || ':later') and s.deleted_at is null), '{}'::jsonb)
      || coalesce((select jsonb_build_object('deliv_fee', x.amount) from (
           select e.amount from expenses e where e.id = bp_uuid5(pid::text || ':deliv') and e.deleted_at is null
           union all
           select s.amount from expense_series s where s.id = bp_uuid5(pid::text || ':deliv-later') and s.deleted_at is null) x
         where x.amount > 0 limit 1), '{}'::jsonb)
$$;

-- ============================================================================ the functions that change in place
do $$
declare x record; f text;
begin
  for x in select * from (values
    ('bp_repair_later(repairs, uuid, text, bigint, text, text, text)', 1, $o$  sid := bp_uuid5(coalesce(pur::text, k) || ':later');$o$,
      $n$  sid := bp_uuid5(coalesce(pur::text, k) || ':later');
  if exists (select 1 from expense_series where id = sid) then return; end if; -- 3.30 the one invoice of the supplier order planned it$n$),
    ('bp_repairs_event(jsonb)', 1, $o$fl boolean; fdue text;$o$, $n$fl boolean; fdue text; grp text; shr bigint; fj int;$n$),
    ('bp_repairs_event(jsonb)', 2, $o$      if fee is null or fee < 0 or fee > 1000000 then perform bp_raise('INVALID_PRICE'); end if;
      eta := case$o$, $n$      if fee is null or fee < 0 or fee > 1000000 then perform bp_raise('INVALID_PRICE'); end if;
      -- 3.30 joins this supplier's open order (grp = its first order's key): the delivery fee is that order's
      grp := case when coalesce(a->>'grp', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' and lower(a->>'grp') <> k then lower(a->>'grp') end;
      if grp is not null then fee := 0; end if;
      eta := case$n$),
    ('bp_repairs_event(jsonb)', 3, $o$'ev', 'order', 'key', k, 'po', poid,$o$, $n$'ev', 'order', 'key', k, 'grp', grp, 'po', poid,$n$),
    -- (matched without the line's end comment: the live function was made from a copy without comments)
    ('bp_repairs_event(jsonb)', 4, $o$        if jsonb_array_length(gone) > 0 and jsonb_array_length(items) = 0 then perform bp_raise('EMPTY_ORDER'); end if;$o$,
      $n$        if jsonb_array_length(gone) > 0 and jsonb_array_length(items) = 0 then perform bp_raise('EMPTY_ORDER'); end if;
        -- 3.30 the customer's share of the group's delivery fee on this ticket (never taken out: the open orders point at the places)
        if nullif(a->>'fshare', '') is not null and coalesce(ordr->>'payer', 'shop') <> 'shop' then
          shr := round(bp_num_or(a->>'fshare', 'INVALID_PRICE'));
          if shr is null or shr < 0 or shr > 1000000 then perform bp_raise('INVALID_PRICE'); end if;
          fj := null;
          select max(o.n - 1) into fj from jsonb_array_elements(pts) with ordinality o(x, n)
           where o.x->'ord'->'fee' = 'true'::jsonb and coalesce(o.x->'ord'->>'po', '') = coalesce(ordr->>'po', '');
          if fj is not null then
            if shr > 0 then pts := jsonb_set(pts, array[fj::text, 'price'], to_jsonb(shr)); end if;
          elsif shr > 0 then
            pts := pts || jsonb_build_array(jsonb_build_object('product_id', null, 'name', 'رسوم توصيل قطعة الغيار', 'qty', 1, 'price', shr,
                     'ord', jsonb_strip_nulls(jsonb_build_object('st', 'arrived', 'fee', true, 'po', ordr->>'po'))));
            if jsonb_array_length(pts) > 30 then perform bp_raise('INVALID_INPUT'); end if;
          end if;
        end if;$n$)
    ) v(fn, step, o, n) loop
    -- without carriage returns: the same whether this file was pasted from Windows or not, and safe to run again
    f := replace(pg_get_functiondef(x.fn::regprocedure), E'\\r', '');
    if position(replace(x.n, E'\\r', '') in f) = 0 then
      if position(replace(x.o, E'\\r', '') in f) = 0 then raise exception '%: step % was not found', x.fn, x.step; end if;
      execute replace(f, replace(x.o, E'\\r', ''), replace(x.n, E'\\r', ''));
    end if;
  end loop;
end $$;

-- ============================================================================ 3.30 «تفصيل بالأصناف»: the products of an expense
-- (approved previews expense-items 01-04). expenses.items / expense_series.items: JSON text [{n, q, p}] (name, quantity,
-- unit price in halalas), never the stock; the amount is their total. Mirror of shared/paydeliv.mjs cleanItems and
-- electron/paydeliv.js itemsJson. A planned payment keeps them and gives them to its expense when it is paid in full.
alter table expenses add column if not exists items text;
alter table expense_series add column if not exists items text;

-- a->'items' -> the clean lines as text, or null for none (INVALID_ITEMS | TOO_MANY_LINES | INVALID_AMOUNT)
create or replace function bp_expense_items(a jsonb, amt bigint) returns text
language plpgsql stable security definer set search_path = public as $$
declare x jsonb := a->'items'; i jsonb; res jsonb := '[]'::jsonb; n text; q numeric; p numeric; tot numeric := 0;
begin
  if x is null or jsonb_typeof(x) = 'null' then return null; end if;
  if jsonb_typeof(x) <> 'array' then perform bp_raise('INVALID_ITEMS'); end if;
  if jsonb_array_length(x) = 0 then return null; end if;
  if jsonb_array_length(x) > (bp_paydeliv_cfg()->>'max')::int then perform bp_raise('TOO_MANY_LINES'); end if;
  for i in select value from jsonb_array_elements(x) loop
    if jsonb_typeof(i) <> 'object' or jsonb_typeof(i->'q') is distinct from 'number' or jsonb_typeof(i->'p') is distinct from 'number' then
      perform bp_raise('INVALID_ITEMS');
    end if;
    n := left(trim(regexp_replace(coalesce(i->>'n', ''), '\\s+', ' ', 'g')), 120);
    q := (i->>'q')::numeric; p := (i->>'p')::numeric;
    if n = '' or q <> trunc(q) or q < 1 or q > 99999 or p <> trunc(p) or p < 0 or p > 100000000 then perform bp_raise('INVALID_ITEMS'); end if;
    res := res || jsonb_build_array(jsonb_build_object('n', n, 'q', q::bigint, 'p', p::bigint));
    tot := tot + q * p;
  end loop;
  if tot <> amt then perform bp_raise('INVALID_AMOUNT'); end if;
  return res::text;
end $$;

-- the products as one line of text for the exports: «name q×price · …» (electron/datarows.js itemsText)
create or replace function bp_expense_items_text(v text) returns text language sql immutable set search_path = public as $$
  select case when coalesce(v, '') = '' then '' else
    coalesce((select string_agg((x->>'n') || ' ' || (x->>'q') || '×' || to_char((x->>'p')::numeric / 100, 'FM999999990.00'), ' · ' order by o)
              from jsonb_array_elements(v::jsonb) with ordinality t(x, o)), '') end
$$;

-- a paid planned payment gives its products to its expense (only when it is paid in full)
create or replace function bp_recurring_pay(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s expense_series; res jsonb;
begin
  select * into s from expense_series where id = bp_uuid_or_null(a->>'series_id');
  if s.staff_id is not null then perform bp_raise('STAFF_PAY_SERIES'); end if;
  res := bp_recurring_pay_v240(a);
  if s.items is not null and res ? 'expense_id' then
    update expenses set items = s.items where id = (res->>'expense_id')::uuid and amount = s.amount and items is null;
  end if;
  return res;
end $$;

do $$ declare x record; f text;
begin
  for x in select * from (values
      ('bp_expenses_save(jsonb)', 1,
       $o$spent text; att text := nullif(a->>'attachment','');$o$,
       $n$spent text; att text := nullif(a->>'attachment',''); its text;$n$),
      ('bp_expenses_save(jsonb)', 2,
       $o$  if nullif(a->>'id','') is not null then
    update expenses set$o$,
       $n$  its := bp_expense_items(a, amt); -- 3.30 the products; an edit that does not send them keeps them (while the amount is the same)
  if nullif(a->>'id','') is not null then
    update expenses set$n$),
      ('bp_expenses_save(jsonb)', 3,
       $o$attachment = att, spent_at = spent, updated_at = now() where id = eid;$o$,
       $n$attachment = att, spent_at = spent, items = case when a ? 'items' then its when amount = amt then items end, updated_at = now() where id = eid;$n$),
      ('bp_expenses_save(jsonb)', 4,
       $o$    insert into expenses(id,category_id,amount,description,payment_method,attachment,spent_at,created_by)
    values (eid, (a->>'category_id')::uuid, amt, nullif(a->>'description',''), a->>'payment_method', att, spent, auth.uid());$o$,
       $n$    insert into expenses(id,category_id,amount,description,payment_method,attachment,spent_at,created_by,items)
    values (eid, (a->>'category_id')::uuid, amt, nullif(a->>'description',''), a->>'payment_method', att, spent, auth.uid(), its);$n$),
      ('bp_expenses_list(jsonb)', 1,
       $o$and (q = '' or e.description ilike '%' || q || '%')$o$,
       $n$and (q = '' or e.description ilike '%' || q || '%' or e.items ilike '%' || q || '%')$n$),
      ('bp_data_rows_v13(jsonb)', 1,
       $o$      bp_col('payment_method','الدفع','Payment'), bp_col('amount','المبلغ','Amount','money'));$o$,
       $n$      bp_col('payment_method','الدفع','Payment'), bp_col('amount','المبلغ','Amount','money'), bp_col('items','الأصناف','Items'));$n$),
      ('bp_data_rows_v13(jsonb)', 2,
       $o$              'payment_method', e.payment_method, 'amount', e.amount) order by e.spent_at, e.id), '[]')$o$,
       $n$              'payment_method', e.payment_method, 'amount', e.amount, 'items', bp_expense_items_text(e.items)) order by e.spent_at, e.id), '[]')$n$),
      ('bp_expenses_plan(jsonb)', 1,
       $o$m jsonb; d jsonb; att text := nullif(a->>'attachment', '');$o$,
       $n$m jsonb; d jsonb; att text := nullif(a->>'attachment', ''); its text;$n$),
      ('bp_expenses_plan(jsonb)', 2,
       $o$  m := bp_paydeliv_record(bp_uuid5(k || ':expense'), bp_uuid5(k || ':later'), cat, amt, txt, ans, spent, case when (ans->>'paid')::boolean then att end);$o$,
       $n$  its := bp_expense_items(a, amt);
  m := bp_paydeliv_record(bp_uuid5(k || ':expense'), bp_uuid5(k || ':later'), cat, amt, txt, ans, spent, case when (ans->>'paid')::boolean then att end);
  if its is not null then -- 3.30 the products go with the expense, or wait on its planned payment
    update expenses set items = its where id = bp_uuid5(k || ':expense') and items is null;
    update expense_series set items = its where id = bp_uuid5(k || ':later') and items is null;
  end if;$n$)
    ) v(fn, step, o, n) loop
    f := replace(pg_get_functiondef(x.fn::regprocedure), E'\\r', '');
    if position(replace(x.n, E'\\r', '') in f) = 0 then
      if position(replace(x.o, E'\\r', '') in f) = 0 then raise exception '%: step % was not found', x.fn, x.step; end if;
      execute replace(f, replace(x.o, E'\\r', ''), replace(x.n, E'\\r', ''));
    end if;
  end loop;
end $$;

-- sync: the two columns, sync_rules 46 (the PC holds them back until then: electron/sync.js cloudHasExpItems)
do $$ declare d text; n int;
begin
  d := pg_get_functiondef('bp_sync_cols(text)'::regprocedure);
  if position('''items''' in coalesce(substring(d from 'when ''expenses''\\s+then array\\[[^\\]]*\\]'), '')) = 0 then
    d := regexp_replace(d, '(when ''expenses''\\s+then array\\[[^\\]]*)\\]', '\\1,''items'']');
    d := regexp_replace(d, '(when ''expense_series''\\s+then array\\[[^\\]]*)\\]', '\\1,''items'']');
    if position('''items''' in coalesce(substring(d from 'when ''expenses''\\s+then array\\[[^\\]]*\\]'), '')) = 0
       or position('''items''' in coalesce(substring(d from 'when ''expense_series''\\s+then array\\[[^\\]]*\\]'), '')) = 0 then
      raise exception 'bp_sync_cols: the expenses / expense_series lists were not found';
    end if;
    execute d;
  end if;
  d := pg_get_functiondef('bp_me(jsonb)'::regprocedure);
  select coalesce(max((m[1])::int), 0) into n from regexp_matches(d, '''sync_rules'', ([0-9]+)', 'g') m;
  if n < 46 then
    d := regexp_replace(d, '''sync_rules'', [0-9]+', '''sync_rules'', 46');
    execute d;
  end if;
end $$;

-- ============================================================================ grants
revoke all on function bp_purchase_pay(uuid, text) from public, anon, authenticated;
revoke all on function bp_purchases_post(jsonb) from public, anon;
grant execute on function bp_purchases_post(jsonb) to authenticated;
revoke all on function bp_expense_items(jsonb, bigint) from public, anon, authenticated;
revoke all on function bp_recurring_pay(jsonb) from public, anon;
grant execute on function bp_recurring_pay(jsonb) to authenticated;
`;export{e as default};
