const e=`-- 0153 accessibility + insights review (approved previews a11y-insights-review-dec30 04 + 06, Hussain 2026-12-30 "okk").
-- Run after 0152. Safe to run twice. No new tables, no sync_rules change.
--  1. One order quantity (shared/orders.mjs orderQty): Settings › Orders holds how many days an order covers, the
--     delivery days and the new safety days (sales_rules.orders.safety_days 0..30). A shop that set them in the advisor
--     before (sales_rules.advisor.cover_days / lead_days / safety_days) keeps them until Orders saves its own.
--     Scheduled «suggested» orders order for cover + delivery + safety days.
--  2. bp_insights_get gives each product its kind ('stock' | 'demand' | 'credit'), so the advisor leaves SIM packages and
--     top-up vouchers out of price / margin / bundle advice (see the end of this file).

create or replace function bp_orders_int(v jsonb, lo int, hi int) returns int language sql immutable set search_path = public as $$
  select case when jsonb_typeof(v) = 'number' and (v#>>'{}')::numeric = round((v#>>'{}')::numeric) and (v#>>'{}')::numeric between lo and hi
              then (v#>>'{}')::int end
$$;

create or replace function bp_orders_check(t jsonb) returns void language plpgsql immutable set search_path = public as $$
begin
  if t is null or jsonb_typeof(t) = 'null' then return; end if;
  if jsonb_typeof(t) <> 'object'
     or (t ? 'who' and coalesce(t->>'who', '') not in ('owner_purchases','owner'))
     or (t ? 'send_via' and coalesce(t->>'send_via', '') not in ('whatsapp','email'))
     or exists (select 1 from unnest(array['on','show_prices','partial']) x where t ? x and jsonb_typeof(t->x) <> 'boolean')
     or exists (select 1 from (values ('cover_days', 1, 120), ('alert_days', 0, 60), ('lookback', 7, 180), ('expected_days', 0, 60), ('safety_days', 0, 30)) v(k, lo, hi)
                where t ? v.k and (jsonb_typeof(t->v.k) <> 'number' or (t->>v.k)::numeric not between v.lo and v.hi or (t->>v.k)::numeric <> round((t->>v.k)::numeric)))
     or (t ? 'remind_min' and (jsonb_typeof(t->'remind_min') <> 'number' or (t->>'remind_min')::numeric not in (0, 15, 60, 180, 1440))) then
    perform bp_raise('TEMPLATE_INVALID');
  end if;
end $$;

create or replace function bp_orders_cfg() returns jsonb language sql stable set search_path = public as $$
  with r as (select coalesce(bp_sale_rules()->'orders', '{}'::jsonb) o, coalesce(bp_sale_rules()->'advisor', '{}'::jsonb) a)
  select jsonb_build_object(
    'on', coalesce((o->>'on')::boolean, true),
    'who', coalesce(o->>'who', 'owner_purchases'),
    'cover_days', coalesce(bp_orders_int(o->'cover_days', 1, 120), bp_orders_int(a->'cover_days', 1, 120), 14),
    'alert_days', coalesce((o->>'alert_days')::int, 3),
    'lookback', coalesce((o->>'lookback')::int, 30),
    'expected_days', coalesce(bp_orders_int(o->'expected_days', 0, 60), bp_orders_int(a->'lead_days', 0, 60), 2),
    'safety_days', coalesce(bp_orders_int(o->'safety_days', 0, 30), bp_orders_int(a->'safety_days', 0, 30), 3),
    'remind_min', coalesce((o->>'remind_min')::int, 60),
    'partial', coalesce((o->>'partial')::boolean, true))
  from r
$$;

create or replace function bp_orders_run_due(a jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare c jsonb := bp_orders_gate('change'); nw text := case when coalesce(a->>'now', '') ~ '^\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}$' then a->>'now' else left(bp_now_local(), 16) end;
  s order_schedules; rk text; items jsonb; created jsonb := '[]'; aft text; un text;
begin
  for s in select * from order_schedules where deleted_at is null and active and next_at is not null and next_at <= nw order by next_at for update loop
    rk := s.id::text || '@' || s.next_at;
    if not exists (select 1 from purchase_orders where run_key = rk) then
      items := s.items;
      if s.content = 'suggested' then
        select coalesce(jsonb_agg(jsonb_build_object('product_id', r->>'id', 'name', r->>'name', 'unit_cost', coalesce((r->>'cost')::bigint, 0),
            'qty', greatest(1, ceil(((r->>'sold')::numeric / (c->>'lookback')::int) * ((c->>'cover_days')::int + (c->>'expected_days')::int + (c->>'safety_days')::int) - greatest((r->>'stock')::int, 0))::int,
                            greatest((r->>'low_stock')::int, 0) * 2 - greatest((r->>'stock')::int, 0)))), '[]')
          into items
          from jsonb_array_elements(bp_order_suggest_rows(c)) r
         where trim(coalesce(r->>'supplier', '')) = trim(s.supplier)
           and (greatest((r->>'stock')::int, 0) <= greatest((r->>'low_stock')::int, 0)
                or ((r->>'sold')::numeric > 0 and greatest((r->>'stock')::int, 0) / ((r->>'sold')::numeric / (c->>'lookback')::int) <= (c->>'alert_days')::int));
      end if;
      if jsonb_array_length(items) > 0 then
        created := created || bp_order_put(jsonb_build_object('supplier', s.supplier, 'supplier_phone', s.supplier_phone, 'supplier_email', s.supplier_email, 'items', items), c, s.id, rk);
      end if;
    end if;
    aft := to_char(to_timestamp(s.next_at, 'YYYY-MM-DD HH24:MI') + interval '1 minute', 'YYYY-MM-DD HH24:MI');
    update order_schedules set next_at = bp_order_next_run(jsonb_build_object('repeat', s.repeat, 'weekday', s.weekday, 'monthday', s.monthday, 'time', s.time, 'start', s.start),
                                                          greatest(aft, nw)), updated_at = now() where id = s.id;
  end loop;
  un := to_char(to_timestamp(nw, 'YYYY-MM-DD HH24:MI') + make_interval(mins => (c->>'remind_min')::int), 'YYYY-MM-DD HH24:MI');
  return jsonb_build_object('created', created, 'soon', case when (c->>'remind_min')::int = 0 then '[]'::jsonb else coalesce((select jsonb_agg(to_jsonb(x) - 'sync_xid')
    from order_schedules x where deleted_at is null and active and next_at > nw and next_at <= un), '[]') end);
end $$;


revoke all on function bp_orders_int(jsonb, int, int) from public, anon, authenticated;
revoke all on function bp_orders_check(jsonb) from public, anon, authenticated;
revoke all on function bp_orders_cfg() from public, anon, authenticated;
revoke all on function bp_orders_run_due(jsonb) from public, anon;
grant execute on function bp_orders_run_due(jsonb) to authenticated;

-- 2. each product's kind in bp_insights_get (null = a stock product): patched in place, like 0147 does
create or replace function pg_temp.bp_patch(fn text, c text[]) returns void language plpgsql as $$
declare f text := replace(pg_get_functiondef(fn::regprocedure), E'\\r', ''); o text; n text; i int := 1;
begin
  while i < array_length(c, 1) loop
    o := replace(c[i], E'\\r', ''); n := replace(c[i + 1], E'\\r', '');
    if position(n in f) = 0 then
      if position(o in f) = 0 then raise exception '%: text % was not found', fn, (i + 1) / 2; end if;
      f := replace(f, o, n);
    end if;
    i := i + 2;
  end loop;
  execute f;
end $$;

select pg_temp.bp_patch('bp_insights_get(jsonb)', array[
  '''brand'', p.brand, ''parent_brand'', m.brand,', '''brand'', p.brand, ''parent_brand'', m.brand, ''kind'', coalesce(p.kind, ''stock''),']);
`;export{e as default};
