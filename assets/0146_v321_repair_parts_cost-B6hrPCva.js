const e=`-- 0146: Crown On March POS 3.21 — the cost of a repair's parts and their stock (approved previews
-- dayclose-whatsapp-message 00 and 02, 2026-12-26). Mirror of shared/repair-parts.mjs deliveredParts, electron/repairs.js,
-- electron/repo.js (createSale, voidSale) and electron/adjust.js (saleLines).
--   * Delivering a repair takes the cost of its parts from the ticket (sale_items.cost, sales.cost_total), and a part that is
--     not on the invoice leaves the stock too. Cancelling the invoice gives it back.
--   * «قطع صيانة», the expense of a part bought without a purchase invoice, counts like bought goods, so its cost is not taken
--     off twice; the arrival keeps \`sk\`. With Settings › «تكلفة قطع الصيانة» = «من الفاتورة فقط» all stays as it was.
--   * A refund or an edit of such an invoice leaves that cost on it: the part was used.
--   * The invoices already made do not change.
-- No new table or column. Run after 0145_v321_day_figures.sql. Safe to run twice.

-- Settings › «المبيعات والأرباح» › «تكلفة قطع الصيانة»: true = «من التذكرة»
create or replace function bp_repair_from_ticket() returns boolean language sql stable security definer set search_path = public, extensions as
$$ select coalesce(bp_sales_rules()->'sales_report'->>'rep_cost', '') <> 'invoice' $$;

-- ============================================================================ the parts of a ticket on its invoice
-- lines = the invoice's lines [{product_id, name, qty}] -> {add: [cost to add to each line], out: {product: qty that leaves the
-- stock though no line lists it}} (the same rules as deliveredParts)
create or replace function bp_repair_used(r repairs, lines jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare lab text := bp_repair_label(r.device_code, r.repair_no); tick boolean := bp_repair_from_ticket(); h jsonb := bp_json_arr(r.history);
  free int[]; addc bigint[]; labour int; host int; extra bigint := 0; outq jsonb := '{}'; p jsonb; paid jsonb; pid uuid; unit bigint; lft int; t int; i int;
begin
  select min(o)::int into labour from jsonb_array_elements(lines) with ordinality e(l, o) where l->>'product_id' is null and position(lab in l->>'name') > 0;
  select coalesce(array_agg(case when o = labour then 0 else (l->>'qty')::int end order by o), '{}'), coalesce(array_agg(0::bigint order by o), '{}')
    into free, addc from jsonb_array_elements(lines) with ordinality e(l, o);
  host := labour;
  for p in select value from jsonb_array_elements(bp_json_arr(r.parts)) loop
    continue when p->'ord'->'fee' = 'true'::jsonb;
    pid := bp_uuid_or_null(p->>'product_id'); paid := null;
    if pid is null then
      select x into paid from jsonb_array_elements(h) with ordinality e(x, o)
       where x->>'ev' = 'arrived' and jsonb_typeof(x->'items') = 'array' and exists (select 1 from jsonb_array_elements(x->'items') y where y->>'n' = p->>'name')
       order by o desc limit 1;
    end if;
    continue when case when paid is null then not tick else coalesce(paid->>'sk', '') <> '1' end;
    unit := coalesce(case when pid is null then (p->'ord'->>'cost')::bigint else (select cost from products where id = pid) end, 0);
    lft := coalesce((p->>'qty')::int, 0);
    for i in 1..cardinality(free) loop
      continue when lft = 0 or free[i] = 0
        or case when pid is null then lines->(i - 1)->>'product_id' is not null or lines->(i - 1)->>'name' is distinct from p->>'name'
                else bp_uuid_or_null(lines->(i - 1)->>'product_id') is distinct from pid end;
      t := least(lft, free[i]); free[i] := free[i] - t; lft := lft - t;
      if pid is null then
        addc[i] := addc[i] + unit * t;
        if host is null and (lines->(i - 1)->>'qty')::int = 1 then host := i; end if;
      end if;
    end loop;
    extra := extra + unit * lft;
    if pid is not null and lft > 0 then outq := outq || jsonb_build_object(pid::text, coalesce((outq->>(pid::text))::int, 0) + lft); end if;
  end loop;
  if host is not null then addc[host] := addc[host] + extra; end if;
  return jsonb_build_object('add', to_jsonb(addc), 'out', outq);
end $$;
-- the parts leave the stock with the delivery; ref = the invoice, or the ticket delivered without one
create or replace function bp_repair_stock_out(outq jsonb, ref uuid) returns void language sql security definer set search_path = public as $$
  insert into stock_moves(id, product_id, change, reason, ref_id)
  select gen_random_uuid(), p.id, -e.value::int, 'sale', ref from jsonb_each_text(outq) e join products p on p.id = e.key::uuid and p.track_stock = 1
$$;

-- after the sale of a ticket (0060) + its parts
create or replace function bp_repair_after_sale(rid uuid, sid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r repairs; used bigint; over bigint; u jsonb; i record; c bigint; tot bigint := 0;
begin
  select * into r from repairs where id = rid;
  if r.id is null then return; end if;
  select bp_repair_used(r, coalesce(jsonb_agg(jsonb_build_object('product_id', x.product_id, 'name', x.name, 'qty', x.qty) order by x.created_at, x.id), '[]'))
    into u from sale_items x where x.sale_id = sid;
  for i in select x.id, x.qty, row_number() over (order by x.created_at, x.id) - 1 n from sale_items x where x.sale_id = sid loop
    c := round((u->'add'->>(i.n::int))::numeric / i.qty);
    if c > 0 then
      update sale_items set cost = cost + c where id = i.id;
      tot := tot + c * i.qty;
    end if;
  end loop;
  if tot > 0 then update sales set cost_total = cost_total + tot where id = sid; end if;
  perform bp_repair_stock_out(u->'out', sid);
  -- the deposit held beyond the total goes back to the customer
  select coalesce(case when credit_ref = rid then credit_applied end, 0) into used from sales where id = sid;
  over := bp_repair_held(r.history) - coalesce(used, 0);
  if over > 0 then
    update repairs set history = bp_repair_hist_cap(bp_json_arr(history) || bp_repair_refund(r, over, 'رد فرق عربون صيانة', '{"over": true}'))::text,
      updated_at = greatest(now(), repairs.updated_at + interval '1 millisecond') where id = rid;
  end if;
end $$;

-- a cancelled invoice (0060): its ticket is ready again, and the parts it took without listing them come back
create or replace function bp_repair_on_void() returns trigger language plpgsql security definer set search_path = public, extensions as $$
begin
  if new.status = 'void' and old.status is distinct from 'void' then
    if exists (select 1 from repairs where sale_id = new.id and deleted_at is null) then
      insert into stock_moves(id, product_id, change, reason, ref_id)
      select bp_uuid5(new.id::text || ':' || m.product_id::text || ':void'), m.product_id, m.q - coalesce(i.q, 0), 'void', new.id
        from (select product_id, -sum(change) q from stock_moves where ref_id = new.id and reason = 'sale' and deleted_at is null group by product_id) m
        join products p on p.id = m.product_id and p.track_stock = 1
        left join (select product_id, sum(qty) q from sale_items where sale_id = new.id and deleted_at is null group by product_id) i on i.product_id = m.product_id
       where m.q > coalesce(i.q, 0)
      on conflict (id) do nothing;
    end if;
    update repairs set status = 'ready', sale_id = null, delivered_at = null,
      history = bp_repair_hist_cap(bp_json_arr(history) || jsonb_build_array(jsonb_build_object('at', bp_now_local(), 'status', 'ready', 'note', 'إلغاء فاتورة التسليم')))::text,
      updated_at = greatest(now(), updated_at + interval '1 millisecond')
     where sale_id = new.id and status = 'delivered' and deleted_at is null;
  end if;
  return new;
end $$;

-- ============================================================================ «قطع صيانة»
-- the category of a part bought without an invoice: like bought goods when its cost is taken off at the delivery, else a
-- running expense. The other one of the two leaves the lists (electron/repairs.js partsCategory)
create or replace function bp_repair_parts_cat() returns uuid language plpgsql security definer set search_path = public as $$
declare tick boolean := bp_repair_from_ticket(); cat uuid := case when tick then 'e0a70001-0000-4000-8000-0000000000d3' else 'e0a70001-0000-4000-8000-0000000000d2' end;
begin
  insert into expense_categories(id, name_ar, name_en, kind, color) values (cat, 'قطع صيانة', 'Repair parts', case when tick then 'stock' else 'variable' end, '#E8A23A') on conflict (id) do nothing;
  update expense_categories set deleted_at = case when id <> cat then now() end, updated_at = greatest(now(), updated_at + interval '1 millisecond')
   where id in ('e0a70001-0000-4000-8000-0000000000d2', 'e0a70001-0000-4000-8000-0000000000d3') and (deleted_at is null) <> (id = cat);
  return cat;
end $$;

-- the functions that change in place
do $$
declare x record; f text;
begin
  for x in select * from (values
    -- the arrival of ordered parts (0141): the category, and \`sk\` = the cost is taken off at the delivery
    ('bp_repairs_event(jsonb)', 1, $o$greatest(coalesce((p->>'qty')::int, 1), 1), 'e0a70001-0000-4000-8000-0000000000d2', 'قطع صيانة'$o$,
                                   $n$greatest(coalesce((p->>'qty')::int, 1), 1), bp_repair_parts_cat(), 'قطع صيانة'$n$),
    ('bp_repairs_event(jsonb)', 2, $o$'mins', mins, 'items', items, 'later'$o$, $n$'mins', mins, 'items', items, 'sk', case when bp_repair_from_ticket() then 1 end, 'later'$n$),
    -- what is paid to the supplier later (0141)
    ('bp_repair_later(repairs, uuid, text, bigint, text, text, text)', 1, $o$cat uuid := 'e0a70001-0000-4000-8000-0000000000d2';$o$, $n$cat uuid;$n$),
    ('bp_repair_later(repairs, uuid, text, bigint, text, text, text)', 2,
      $o$insert into expense_categories(id, name_ar, name_en, kind, color) values (cat, 'قطع صيانة', 'Repair parts', 'variable', '#E8A23A') on conflict (id) do nothing;$o$,
      $n$cat := bp_repair_parts_cat();$n$),
    -- a device delivered without an invoice
    ('bp_repairs_status(jsonb)', 1, $o$  return jsonb_build_object('repair', (select bp_repair_json(x) from repairs x where x.id = r.id));$o$,
      $n$  if st = 'delivered' then perform bp_repair_stock_out(bp_repair_used(r, '[]')->'out', r.id); end if;
  return jsonb_build_object('repair', (select bp_repair_json(x) from repairs x where x.id = r.id));$n$),
    -- the category of bought goods is never «قطع صيانة»
    ('bp_repair_later(repairs, uuid, text, bigint, text, text, text)', 3, $o$where x.kind = 'stock' and x.deleted_at is null order by$o$,
      $n$where x.kind = 'stock' and x.id <> 'e0a70001-0000-4000-8000-0000000000d3' and x.deleted_at is null order by$n$),
    ('bp_purchases_create(jsonb)', 1, $o$where kind = 'stock' and deleted_at is null order by created_at limit 1$o$,
      $n$where kind = 'stock' and id <> 'e0a70001-0000-4000-8000-0000000000d3' and deleted_at is null order by created_at, id limit 1$n$),
    ('bp_products_adjust_stock_v241(jsonb)', 1, $o$where kind = 'stock' and deleted_at is null limit 1$o$,
      $n$where kind = 'stock' and id <> 'e0a70001-0000-4000-8000-0000000000d3' and deleted_at is null order by created_at, id limit 1$n$),
    -- refunds and edits
    ('bp_sale_lines(uuid)', 1, $o$i.price, i.cost, i.qty sold_qty$o$,
      $n$i.price, case when i.product_id is null and exists (select 1 from repairs t where t.sale_id = sid and t.deleted_at is null) then 0 else i.cost end cost, i.qty sold_qty$n$)
    ) v(fn, step, o, n) loop
    f := pg_get_functiondef(x.fn::regprocedure);
    if position(x.n in f) = 0 then
      if position(x.o in f) = 0 then raise exception '%: step % was not found', x.fn, x.step; end if;
      execute replace(f, x.o, x.n);
    end if;
  end loop;
end $$;

-- the new functions are internal
revoke all on function bp_repair_from_ticket() from public, anon, authenticated;
revoke all on function bp_repair_used(repairs, jsonb) from public, anon, authenticated;
revoke all on function bp_repair_stock_out(jsonb, uuid) from public, anon, authenticated;
revoke all on function bp_repair_parts_cat() from public, anon, authenticated;
`;export{e as default};
