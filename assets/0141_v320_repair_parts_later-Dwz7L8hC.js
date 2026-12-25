const e=`-- 0141 (2026-12-25, approved previews repair-windows 04-05 v2 and 13): one parts order of a repair holds several parts of the
-- device, each paid to the courier when it arrives or to the supplier later. Mirror of electron/repairs.js addEvent and
-- electron/recurring.js planOnce; the rules are in shared/repair-parts.mjs. Run after 0140. Safe to run twice. No new table
-- or column, no sync_rules change; an older app keeps working (it sends none of the new fields).
--   * bp_repairs_event: order {add, qtys, quals, later, due, pay}, arrived {later, due, pur, back}.
--   * bp_repair_later (new, internal): what is owed to the supplier = one payment on its day in «جدولة المصروفات».
--   * bp_repair_porder: what is paid now may be by card.
--   * bp_purchases_void: a cancelled invoice takes its planned payment with it (and its expense when it was paid already).
--   * bp_repairs_save: an open order keeps pointing at its own parts when the list of the ticket changes (moveOrders).

-- the part numbers of a list ([0, "2"]), each once, in order
create or replace function bp_repair_idx(v jsonb) returns int[] language sql immutable set search_path = public as $$
  select coalesce(array_agg(distinct x::int), '{}') from jsonb_array_elements_text(case when jsonb_typeof(v) = 'array' then v else '[]' end) x where x ~ '^\\d{1,2}$'
$$;

-- ============================================================================ the order settings the server needs (porderConfig)
create or replace function bp_repair_porder() returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'on', case when jsonb_typeof(o->'on') = 'boolean' then (o->>'on')::boolean else true end,
    'eta', case when coalesce(o->>'eta', '') ~ '^\\d{1,4}$' and (o->>'eta')::int between 5 and 1440 then (o->>'eta')::int else 30 end,
    'payer', case when o->>'payer' in ('shop','customer','half') then o->>'payer' else 'shop' end,
    'pay', case when o->>'pay' in ('cash','card','transfer','credit') then o->>'pay' else 'cash' end,
    'who', case when o->>'who' = 'owner' then 'owner' else 'perm' end,
    'exp_cat', bp_uuid_or_null(o->>'exp_cat'))
  from (select case when jsonb_typeof(bp_repair_cfg()->'porder') = 'object' then bp_repair_cfg()->'porder' else '{}'::jsonb end o) s
$$;

-- ============================================================================ what is paid to the supplier later
-- one payment of the parts of a ticket (electron/recurring.js planOnce): inv = their purchase invoice «آجل» (its expense is
-- bought stock), or none (the category of the repair parts); its id is the same on every device
create or replace function bp_repair_later(r repairs, inv uuid, k text, amt bigint, sup text, pl text, dt text) returns void
language plpgsql security definer set search_path = public as $$
declare c jsonb := bp_recurring_cfg(); pur uuid; cat uuid := 'e0a70001-0000-4000-8000-0000000000d2'; sid uuid; txt text;
begin
  if not (c->>'on')::boolean then perform bp_raise('RECURRING_OFF'); end if;
  if coalesce(dt, '') !~ '^\\d{4}-\\d{2}-\\d{2}$' or dt < bp_today() then perform bp_raise('INVALID_DATE'); end if;
  select x.id into pur from purchases x where x.id = inv and x.status <> 'void' and x.deleted_at is null;
  if pur is not null then
    select x.id into cat from expense_categories x where x.kind = 'stock' and x.deleted_at is null order by x.created_at, x.id limit 1;
    if cat is null then
      cat := gen_random_uuid();
      insert into expense_categories(id, name_ar, name_en, kind, color) values (cat, 'شراء بضاعة', 'Stock purchases', 'stock', '#5B3CC4');
    end if;
  else
    insert into expense_categories(id, name_ar, name_en, kind, color) values (cat, 'قطع صيانة', 'Repair parts', 'variable', '#E8A23A') on conflict (id) do nothing;
  end if;
  sid := bp_uuid5(coalesce(pur::text, k) || ':later');
  txt := left(concat_ws(' · ', nullif(sup, ''), 'قطع صيانة ' || bp_repair_label(r.device_code, r.repair_no), nullif(pl, '')), 300);
  insert into expense_series(id, category_id, amount, variable, payment_method, description, start_date, freq, every, unit, month_last, end_mode, count,
                             on_due, remind_days, remind_time, notify_to, calendar, paused, created_by, created_by_name)
  values (sid, cat, amt, 0, 'transfer', txt, dt, 'monthly', 1, 'month', 0, 'count', 1,
          'remind', (c->>'remind_days')::int, c->>'remind_time', 'owners', 1, 0, auth.uid(), bp_me_name());
  perform bp_log('recurring.create', 'expense', 'expense_series', sid::text, txt, jsonb_build_object('amount', amt, 'freq', 'monthly', 'start', dt, 'end', 'count'));
end $$;

-- ============================================================================ repairs:event
-- {id, kind: 'diag' | 'order' | 'arrived' | 'return' | 'send' | 'confirm' | 'remind' | 'cancel', key, …}
-- (the same rules as electron/repairs.js addEvent; 0112 + several parts, now / later, returned parts)
create or replace function bp_repairs_event(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r repairs; kind text := coalesce(a->>'kind', ''); at text := bp_now_local(); po jsonb := bp_repair_porder();
  pts jsonb; h jsonb; entry jsonb; k text := lower(coalesce(a->>'key', '')); ordr jsonb; idx int[]; i int; p jsonb; g jsonb;
  fee bigint; eta int; payer text; pay text; poid text; sup text; cost bigint; pid uuid; items jsonb := '[]'; mins int; cat uuid;
  appr uuid := bp_uuid_or_null(a->>'approvalId'); drft boolean; j int; pr bigint;
  adds jsonb := case when jsonb_typeof(a->'add') = 'array' then a->'add' else '[]' end; edit jsonb := '[]'; was text; now_ text; nm text; qt text;
  lat int[]; bck int[]; gone jsonb := '[]'; owed bigint := 0; due text := nullif(trim(coalesce(a->>'due', '')), '');
begin
  perform bp_require(array['owner','staff']);
  select * into r from repairs where id = bp_uuid_or_null(a->>'id') and deleted_at is null for update;
  if r.id is null then perform bp_raise('NOT_FOUND'); end if;
  if r.status in ('delivered','cancelled') then perform bp_raise('REPAIR_CLOSED'); end if;
  pts := bp_json_arr(r.parts); h := bp_json_arr(r.history);
  if kind = 'diag' then
    perform bp_need('repairs', 'add');
    perform bp_repair_rep(array['rep_status'], appr, r.id);
    if r.status not in ('received','waiting','repairing') then perform bp_raise('INVALID_STATUS'); end if;
    entry := jsonb_build_object('at', at, 'by', bp_me_name(), 'ev', 'diag');
  elsif kind in ('order','arrived','return','send','confirm','remind','cancel') then
    perform bp_need('repairs', 'edit');
    if not (po->>'on')::boolean then perform bp_raise('FEATURE_OFF'); end if;
    if po->>'who' = 'owner' and bp_role() <> 'owner' then perform bp_raise('FORBIDDEN'); end if;
    perform bp_repair_rep(array['rep_parts'] || case when r.status = 'ready' then array['rep_ready_edit'] else '{}'::text[] end, appr, r.id);
    if k !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then perform bp_raise('INVALID_ID'); end if;
    select x into ordr from jsonb_array_elements(h) x where x->>'ev' = 'order' and x->>'key' = k limit 1;
    if kind = 'order' then
      if ordr is not null then perform bp_raise('DUPLICATE'); end if;
      select coalesce(array_agg(v order by v), '{}') into idx from unnest(bp_repair_idx(a->'idx')) v
       where v < jsonb_array_length(pts) and coalesce(pts->v->'ord'->'fee', 'false'::jsonb) <> 'true'::jsonb;
      if cardinality(idx) = 0 and jsonb_array_length(adds) = 0 then perform bp_raise('EMPTY_ORDER'); end if;
      sup := left(nullif(trim(coalesce(a->>'sup', '')), ''), 80);
      if sup is null then perform bp_raise('SUPPLIER_REQUIRED'); end if;
      fee := round(bp_num_or(a->>'fee', 'INVALID_PRICE'));
      if fee is null or fee < 0 or fee > 1000000 then perform bp_raise('INVALID_PRICE'); end if;
      eta := case when coalesce(a->>'eta', '') ~ '^\\d{1,4}$' and (a->>'eta')::int <= 1440 then (a->>'eta')::int else (po->>'eta')::int end;
      payer := case when a->>'payer' in ('shop','customer','half') then a->>'payer' else po->>'payer' end;
      poid := case when coalesce(a->>'po', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then lower(a->>'po') end;
      was := bp_repair_parts_text(pts);
      foreach i in array idx loop
        qt := nullif(a->'qtys'->>(i::text), '');
        if qt is not null and not (qt ~ '^\\d{1,4}$' and qt::int between 1 and 1000) then perform bp_raise('INVALID_QTY'); end if;
        pts := jsonb_set(pts, array[i::text], (pts->i) || case when qt is null then '{}'::jsonb else jsonb_build_object('qty', qt::int) end || jsonb_build_object('ord',
                   coalesce(pts->i->'ord', '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object('st', 'ordered', 'po', poid,
                     'q', left(nullif(trim(coalesce(a->'quals'->>(i::text), '')), ''), 30),
                     'cost', case when coalesce(a->'costs'->>(i::text), '') ~ '^\\d{1,9}$' then (a->'costs'->>(i::text))::bigint end))));
      end loop;
      select coalesce(array_agg(v order by v), '{}') into lat from unnest(bp_repair_idx(a->'later')) v where v = any(idx);
      -- parts written in the order window: they join the ticket
      for g in select value from jsonb_array_elements(adds) loop
        nm := left(nullif(trim(coalesce(g->>'name', '')), ''), 80); qt := coalesce(g->>'qty', '');
        if nm is null then perform bp_raise('NAME_REQUIRED'); end if;
        if not (qt ~ '^\\d{1,4}$' and qt::int between 1 and 1000) then perform bp_raise('INVALID_QTY'); end if;
        pr := round(bp_num_or(coalesce(nullif(g->>'price', ''), '0'), 'INVALID_PRICE'));
        cost := round(bp_num_or(nullif(g->>'cost', ''), 'INVALID_PRICE'));
        if pr is null or pr not between 0 and 100000000 or cost not between 0 and 100000000 then perform bp_raise('INVALID_PRICE'); end if;
        i := jsonb_array_length(pts); idx := idx || i;
        if g->'later' = 'true'::jsonb then lat := lat || i; end if;
        pts := pts || jsonb_build_array(jsonb_build_object('product_id', null, 'name', nm, 'qty', qt::int, 'price', pr,
                   'ord', bp_repair_ord(jsonb_build_object('st', 'ordered', 'po', poid, 'q', g->'q', 'col', g->'col', 'cost', cost))));
      end loop;
      now_ := bp_repair_parts_text(pts);
      if now_ <> was then
        edit := jsonb_build_array(jsonb_build_object('at', at, 'by', bp_me_name(), 'edit', jsonb_build_array('rep_parts'),
                  'ch', jsonb_build_array(jsonb_build_array('parts', left(was, 300), left(now_, 300)))));
      end if;
      if cardinality(lat) > 0 then
        if not (bp_recurring_cfg()->>'on')::boolean then perform bp_raise('RECURRING_OFF'); end if;
        if due is not null and due !~ '^\\d{4}-\\d{2}-\\d{2}$' then perform bp_raise('INVALID_DATE'); end if;
      end if;
      if fee > 0 and payer <> 'shop' then
        pts := pts || jsonb_build_array(jsonb_build_object('product_id', null, 'name', 'رسوم توصيل قطعة الغيار', 'qty', 1,
                   'price', case when payer = 'half' then round(fee / 200.0) * 100 else fee end,
                   'ord', jsonb_strip_nulls(jsonb_build_object('st', 'arrived', 'fee', true, 'po', poid))));
      end if;
      if jsonb_array_length(pts) > 30 then perform bp_raise('INVALID_INPUT'); end if;
      entry := jsonb_strip_nulls(jsonb_build_object('at', at, 'by', bp_me_name(), 'ev', 'order', 'key', k, 'po', poid,
                 'pl', case when poid is not null then left(nullif(trim(coalesce(a->>'pl', '')), ''), 20) end, 'sup', sup,
                 'ph', left(nullif(trim(coalesce(a->>'ph', '')), ''), 20), 'fee', fee, 'eta', eta, 'payer', payer, 'idx', to_jsonb(idx),
                 'pay', case when a->>'pay' in ('cash','card','transfer') then a->>'pay' end,
                 'later', case when cardinality(lat) > 0 then to_jsonb(lat) end, 'due', case when cardinality(lat) > 0 then due end,
                 'draft', case when a->'draft' = 'true'::jsonb then true end));
    else
      if ordr is null then perform bp_raise('NOT_FOUND'); end if;
      if exists (select 1 from jsonb_array_elements(h) x where x->>'ev' in ('arrived','return','cancel') and x->>'key' = k) then perform bp_raise('ORDER_LOCKED'); end if;
      select coalesce(array_agg(v::int), '{}') into idx from jsonb_array_elements_text(ordr->'idx') v where v ~ '^\\d{1,2}$';
      drft := ordr->'draft' = 'true'::jsonb and not exists (select 1 from jsonb_array_elements(h) x where x->>'ev' = 'send' and x->>'key' = k);
      if kind = 'send' then
        if not drft then perform bp_raise('INVALID_STATUS'); end if;
        entry := jsonb_build_object('at', at, 'by', bp_me_name(), 'ev', 'send', 'key', k);
      elsif kind = 'confirm' then
        if drft or exists (select 1 from jsonb_array_elements(h) x where x->>'ev' = 'confirm' and x->>'key' = k) then perform bp_raise('INVALID_STATUS'); end if;
        entry := jsonb_build_object('at', at, 'by', bp_me_name(), 'ev', 'confirm', 'key', k);
      elsif kind = 'remind' then
        if drft then perform bp_raise('INVALID_STATUS'); end if;
        entry := jsonb_build_object('at', at, 'by', bp_me_name(), 'ev', 'remind', 'key', k);
      elsif kind = 'cancel' then
        if not drft then perform bp_raise('INVALID_STATUS'); end if;
        foreach i in array idx loop
          if pts->i->'ord'->>'st' = 'ordered' then
            pts := jsonb_set(pts, array[i::text], (pts->i) || jsonb_build_object('ord', ((pts->i->'ord') - 'po') || '{"st": "need"}'::jsonb));
          end if;
        end loop;
        -- the customer's fee line of this order, unless a later open order points at a part after it
        if coalesce((ordr->>'fee')::bigint, 0) > 0 and coalesce(ordr->>'payer', 'shop') <> 'shop' then
          pr := case when ordr->>'payer' = 'half' then round((ordr->>'fee')::bigint / 200.0) * 100 else (ordr->>'fee')::bigint end;
          select max(o - 1) into j from jsonb_array_elements(pts) with ordinality e(x, o)
           where x->'ord'->'fee' = 'true'::jsonb and (x->>'price')::bigint = pr
             and coalesce(x->'ord'->>'po', '') = coalesce(ordr->>'po', '');
          if j is not null and not exists (
               select 1 from jsonb_array_elements(h) x, jsonb_array_elements_text(x->'idx') v
                where x->>'ev' = 'order' and x->>'key' <> k and v ~ '^\\d{1,2}$' and v::int > j
                  and not exists (select 1 from jsonb_array_elements(h) y where y->>'ev' in ('arrived','return','cancel') and y->>'key' = x->>'key')) then
            pts := pts - j;
          end if;
        end if;
        entry := jsonb_build_object('at', at, 'by', bp_me_name(), 'ev', 'cancel', 'key', k);
      elsif kind = 'return' then
        foreach i in array idx loop
          if pts->i->'ord'->>'st' = 'ordered' then
            pts := jsonb_set(pts, array[i::text], (pts->i) || jsonb_build_object('ord', ((pts->i->'ord') - 'po') || '{"st": "need"}'::jsonb));
          end if;
        end loop;
        entry := jsonb_build_object('at', at, 'by', bp_me_name(), 'ev', 'return', 'key', k);
      else
        fee := round(bp_num_or(a->>'fee', 'INVALID_PRICE'));
        if fee is null or fee < 0 or fee > 1000000 then perform bp_raise('INVALID_PRICE'); end if;
        pay := case when a->>'pay' in ('cash','credit','transfer','card') then a->>'pay' else po->>'pay' end;
        lat := bp_repair_idx(a->'later'); bck := bp_repair_idx(a->'back');
        foreach i in array idx loop
          p := pts->i;
          continue when p is null;
          if i = any(bck) then -- sent back with the courier: nothing is paid for it, it waits to be ordered again
            if jsonb_array_length(gone) < 10 then gone := gone || jsonb_build_array(p->>'name'); end if;
            if p->'ord'->>'st' = 'ordered' then
              pts := jsonb_set(pts, array[i::text], p || jsonb_build_object('ord', ((p->'ord') - 'po') || '{"st": "need"}'::jsonb));
            end if;
            continue;
          end if;
          select x into g from jsonb_array_elements(case when jsonb_typeof(a->'parts') = 'array' then a->'parts' else '[]' end) x where x->>'i' = i::text limit 1;
          if g is null or nullif(g->>'cost', '') is null then cost := coalesce((p->'ord'->>'cost')::bigint, 0);
          else
            cost := round(bp_num_or(g->>'cost', 'INVALID_PRICE'));
            if cost is null or cost < 0 or cost > 100000000 then perform bp_raise('INVALID_PRICE'); end if;
          end if;
          pid := bp_uuid_or_null(p->>'product_id');
          if nullif(g->>'product_id', '') is not null then
            select id into pid from products where id = bp_uuid_or_null(g->>'product_id') and deleted_at is null;
            if pid is null then perform bp_raise('NOT_FOUND'); end if;
          elsif pid is null and cost > 0 and not (i = any(lat)) then
            perform bp_repair_expense(r, cost * greatest(coalesce((p->>'qty')::int, 1), 1), 'e0a70001-0000-4000-8000-0000000000d2', 'قطع صيانة', 'Repair parts', p->>'name', pay);
          end if;
          if i = any(lat) then owed := owed + cost * greatest(coalesce((p->>'qty')::int, 1), 1); end if;
          pts := jsonb_set(pts, array[i::text], p || jsonb_build_object('product_id', pid,
                     'ord', coalesce(p->'ord', '{}'::jsonb) || jsonb_build_object('st', 'arrived', 'cost', cost)));
          if jsonb_array_length(items) < 10 then items := items || jsonb_build_array(jsonb_build_object('n', p->>'name', 'c', cost)); end if;
        end loop;
        if jsonb_array_length(gone) > 0 and jsonb_array_length(items) = 0 then perform bp_raise('EMPTY_ORDER'); end if; -- every part went back: that is kind 'return'
        cat := case when exists (select 1 from expense_categories where id = (po->>'exp_cat')::uuid and deleted_at is null) then (po->>'exp_cat')::uuid
                    else 'e0a70001-0000-4000-8000-0000000000d1'::uuid end;
        perform bp_repair_expense(r, fee, cat, 'توصيل قطع الصيانة', 'Repair parts delivery', trim('توصيل ' || coalesce(ordr->>'sup', '')), pay);
        if owed > 0 then perform bp_repair_later(r, bp_uuid_or_null(a->>'pur'), k, owed, ordr->>'sup', ordr->>'pl', due); end if;
        mins := case when coalesce(a->>'mins', '') ~ '^\\d{1,4}$' and (a->>'mins')::int between 1 and 9999 then (a->>'mins')::int end;
        entry := jsonb_strip_nulls(jsonb_build_object('at', at, 'by', bp_me_name(), 'ev', 'arrived', 'key', k, 'sup', ordr->>'sup', 'fee', fee, 'pay', pay,
                   'mins', mins, 'items', items, 'later', nullif(owed, 0), 'due', case when owed > 0 then due end,
                   'back', case when jsonb_array_length(gone) > 0 then gone end));
      end if;
    end if;
  else
    perform bp_raise('INVALID_INPUT');
  end if;
  update repairs set parts = pts::text, history = bp_repair_hist_cap(h || edit || jsonb_build_array(entry))::text,
    updated_at = greatest(now(), repairs.updated_at + interval '1 millisecond') where id = r.id;
  return jsonb_build_object('repair', (select bp_repair_json(x) from repairs x where x.id = r.id));
end $$;

-- ============================================================================ repairs:save: the open orders follow their parts
-- (shared/repair-parts.mjs moveOrders) an order points at its parts by their place in the ticket's list: when a part before
-- them is taken out, the places change; a part that left the ticket leaves its order
create or replace function bp_repair_move_orders(h jsonb, was jsonb, now_ jsonb) returns jsonb language plpgsql immutable set search_path = public as $$
declare x jsonb; o int; t int; used int[] := '{}'; m jsonb := '{}'; same boolean := true;
begin
  for x, o in select v, (n - 1)::int from jsonb_array_elements(was) with ordinality e(v, n) where v->'ord'->>'st' = 'ordered' order by n loop
    select min(n - 1)::int into t from jsonb_array_elements(now_) with ordinality e(v, n)
     where v->'ord'->>'st' = 'ordered' and v->>'name' = x->>'name' and (n - 1)::int <> all(used);
    m := m || jsonb_build_object(o::text, coalesce(t, -1));
    if t is not null then used := used || t; end if;
    if t is distinct from o then same := false; end if;
  end loop;
  if same then return h; end if;
  return (select jsonb_agg(case when v->>'ev' = 'order' and jsonb_typeof(v->'idx') = 'array'
                 and not exists (select 1 from jsonb_array_elements(h) y where y->>'ev' in ('arrived','return','cancel') and y->>'key' = v->>'key')
      then v || (select jsonb_object_agg(k, (select coalesce(jsonb_agg(w order by w), '[]') from (select coalesce((m->>i)::int, i::int) w from jsonb_array_elements_text(v->k) i) z where w >= 0))
                   from unnest(array['idx','later']) k where jsonb_typeof(v->k) = 'array')
      else v end order by n) from jsonb_array_elements(h) with ordinality e(v, n));
end $$;
-- the wrapper of 0103 («حجز مواعيد الصيانة» for a new booking) + the orders
create or replace function bp_repairs_save(a jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare rid uuid := bp_uuid_or_null(a->>'id'); was jsonb; r repairs; h jsonb; res jsonb;
begin
  if rid is null and coalesce(a->>'status', '') = 'booked' and not bp_rep_ok('rep_book') then
    perform bp_raise('FORBIDDEN');
  end if;
  select bp_json_arr(x.parts) into was from repairs x where x.id = rid and x.deleted_at is null for update;
  res := bp_repairs_save_v260(a);
  if was is not null then
    select * into r from repairs x where x.id = rid;
    h := bp_repair_move_orders(bp_json_arr(r.history), was, bp_json_arr(r.parts));
    if h <> bp_json_arr(r.history) then
      update repairs x set history = h::text where x.id = rid;
      res := (select bp_repair_json(x) from repairs x where x.id = rid);
    end if;
  end if;
  return res;
end $$;

-- ============================================================================ purchases:void
create or replace function bp_purchases_void(a jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare pid uuid := (a #>> '{}')::uuid; p purchases; i purchase_items; sid uuid;
begin
  perform bp_need('purchases', 'delete');
  select * into p from purchases where id = pid;
  if p.id is null then perform bp_raise('NOT_FOUND'); end if;
  if p.status <> 'void' then
    update purchases set status = 'void', updated_at = now() where id = pid;
    for i in select * from purchase_items where purchase_id = pid and deleted_at is null loop
      if i.product_id is not null then
        insert into stock_moves(id, product_id, change, reason, ref_id) values (bp_uuid5(i.id::text || ':void'), i.product_id, -i.qty, 'purchase_void', pid)
        on conflict (id) do nothing;
      end if;
    end loop;
    update expenses set deleted_at = now(), updated_at = now()
     where id = coalesce(p.expense_id, bp_uuid5(pid::text || ':expense')) and deleted_at is null;
    -- 3.20 the parts of a repair paid to the supplier later (bp_repair_later)
    select s.id into sid from expense_series s where s.id = bp_uuid5(pid::text || ':later') and s.deleted_at is null;
    if sid is not null then
      update expenses set deleted_at = now(), updated_at = greatest(now(), updated_at + interval '1 millisecond')
       where deleted_at is null and id in (select u.expense_id from expense_runs u where u.series_id = sid and u.status = 'paid' and u.deleted_at is null);
      update expense_series set deleted_at = now(), updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = sid;
    end if;
    insert into audit_log(user_id, action, detail) values (auth.uid(), 'purchase_void', jsonb_build_object('id', pid));
  end if;
  return bp_purchase_json(pid);
end $$;

-- ============================================================================ grants (the three new functions are internal)
revoke all on function bp_repair_idx(jsonb) from public, anon, authenticated;
revoke all on function bp_repair_later(repairs, uuid, text, bigint, text, text, text) from public, anon, authenticated;
revoke all on function bp_repair_move_orders(jsonb, jsonb, jsonb) from public, anon, authenticated;
`;export{e as default};
