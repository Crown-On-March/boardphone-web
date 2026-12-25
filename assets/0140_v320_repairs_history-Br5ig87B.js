const e=`-- 0140 (2026-12-24, approved previews repairs-delivered-history 1-4: the delivered devices table, the ticket <-> invoice
-- link, the repair invoices on the Sales page). Mirror of electron/repairs.js withSales + electron/repo.js listSales /
-- getSale; the rule is ticketShare in shared/repair-history.mjs. Run after 0139. Safe to run twice. Reads only: no new
-- column, no change to any amount, no sync_rules change.
--   * bp_repair_sale (new, internal): what the invoice of a delivered ticket charged for it, and the invoice itself for
--     who may open it.
--   * bp_repairs_list: {sales: true} adds it to the tickets as «sale».
--   * bp_sales_rows_rep (new, internal; bp_sales_rows calls it): repair_id + repair_label of the ticket an invoice
--     delivered; «reps» = only those invoices (sales:list {repairs: true}).
--   * bp_sale_json: «repair», the ticket the invoice delivered (patched in place: 0062, 0072, 0075, 0076 changed it too).
create index if not exists repairs_sale on repairs(sale_id) where sale_id is not null;

-- ============================================================================ the ticket's own part of its invoice
create or replace function bp_repair_sale(r repairs, show_cost boolean, may_see boolean) returns jsonb
language sql stable security definer set search_path = public as $$
  with s as (select x.*, case when x.subtotal > 0 then x.total::numeric / x.subtotal else 1 end rate from sales x where x.id = r.sale_id and x.deleted_at is null),
  -- what the ticket has: its labour (any quantity) and its parts
  w as (select 'labour' k, null::numeric want
        union all
        select coalesce(nullif(p->>'product_id', ''), 'n:' || (p->>'name')), sum((p->>'qty')::numeric) from jsonb_array_elements(bp_json_arr(r.parts)) p group by 1),
  l as (select coalesce(i.product_id::text, case when position(bp_repair_label(r.device_code, r.repair_no) in i.name) > 0 then 'labour' else 'n:' || i.name end) k,
               sum(i.qty)::numeric sold, sum(i.line_total * s.rate) v, (array_agg(i.cost order by i.created_at desc, i.id desc))[1] cost
          from s join sale_items i on i.sale_id = s.id and i.deleted_at is null group by 1),
  -- its returns and edits
  n as (select coalesce(i.product_id::text, case when position(bp_repair_label(r.device_code, r.repair_no) in i.name) > 0 then 'labour' else 'n:' || i.name end) k,
               sum(case d.doc_type when 'DN' then i.qty else -i.qty end)::numeric q, sum(case d.doc_type when 'DN' then i.line_total else -i.line_total end)::numeric v,
               coalesce(sum(i.qty) filter (where d.doc_type = 'CN' and i.restock = 'stock'), 0)::numeric stock,
               coalesce(sum(i.line_total) filter (where d.doc_type = 'CN' and d.purpose = 'return'), 0)::numeric ret
          from s join adjustments d on d.sale_id = s.id and d.deleted_at is null and d.purpose in ('return', 'edit')
          join adjustment_items i on i.adjustment_id = d.id and i.deleted_at is null group by 1),
  b as (select w.k, w.want, l.cost, l.sold, l.sold + coalesce(n.q, 0) q, l.v + coalesce(n.v, 0) v, coalesce(n.stock, 0) stock, coalesce(n.ret, 0) ret
          from w join l on l.k = w.k left join n on n.k = w.k),
  -- never more of a part than the ticket has
  m as (select k, cost, ret, greatest(0, case when q > want then v * want / q else v end) amount,
               least(want, sold) - greatest(0, least(want, sold - stock)) back from b)
  select jsonb_build_object('sale',
      jsonb_build_object('amount', (select round(sum(amount))::bigint from m), 'returned', (select coalesce(sum(ret), 0)::bigint from m))
      || case when show_cost then jsonb_build_object(
           'back', (select coalesce(jsonb_object_agg(k, back), '{}') from m where back > 0 and k <> 'labour' and k not like 'n:%'),
           'costs', (select coalesce(jsonb_object_agg(k, cost), '{}') from m where cost is not null and k <> 'labour' and k not like 'n:%')) else '{}' end
      || case when may_see and bp_sale_visible(x) then jsonb_build_object('id', x.id, 'label', x.device_code || '-' || x.invoice_no, 'sold_at', x.sold_at,
           'payment_method', x.payment_method, 'card_terminal', x.card_terminal, 'status', x.status) else '{}' end)
  from sales x where x.id = r.sale_id and x.deleted_at is null
$$;

-- ============================================================================ repairs:list (0020 + 0070, {sales: true})
create or replace function bp_repairs_list(a jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare st text := nullif(trim(coalesce(a->>'status', '')), ''); q text := nullif(trim(coalesce(a->>'q', '')), '');
  qd text; al boolean := coalesce((a->>'all')::boolean, false); today text := bp_today(); ms text := left(bp_today(), 7) || '-01';
  ws boolean := coalesce((a->>'sales')::boolean, false); sc boolean := bp_see_cost(); sv boolean := bp_can('sales', 'view');
begin
  perform bp_require(array['owner','staff']);
  perform bp_need('repairs', 'view');
  qd := regexp_replace(coalesce(q, ''), '\\D', '', 'g');
  return jsonb_build_object(
    'repairs', coalesce((select jsonb_agg(bp_repair_json(r) || case when ws and r.sale_id is not null then coalesce(bp_repair_sale(r, sc, sv), '{}') else '{}' end
                                          order by r.created_at desc, r.id) from repairs r
       where r.deleted_at is null
         and (al or r.status in ('booked','received','waiting','repairing','ready'))
         and (st is null or r.status = st)
         and (q is null or bp_repair_label(r.device_code, r.repair_no) ilike '%' || q || '%' or r.customer_name ilike '%' || q || '%'
              or r.device ilike '%' || q || '%' or r.issue ilike '%' || q || '%' or r.serial ilike '%' || q || '%' or r.tech_name ilike '%' || q || '%'
              or (length(qd) >= 3 and (regexp_replace(coalesce(r.customer_phone, ''), '\\D', '', 'g') like '%' || qd || '%')))), '[]'::jsonb),
    'stats', (select jsonb_build_object(
        'in_shop', count(*) filter (where status in ('received','waiting','repairing','ready')),
        'ready', count(*) filter (where status = 'ready'),
        'booked_today', count(*) filter (where status = 'booked' and left(booked_at, 10) = today),
        'month_income', coalesce(sum(price) filter (where status = 'delivered' and left(delivered_at, 10) >= ms), 0),
        'month_count', count(*) filter (where status = 'delivered' and left(delivered_at, 10) >= ms))
      from repairs where deleted_at is null));
end $$;

-- ============================================================================ sales:list (0010 + 0061, the repair ticket)
-- reps: only the invoices that delivered a repair (before the limit). A name of its own, so an older file run again (it
-- brings back its own bp_sales_rows) can never leave two functions of one name.
create or replace function bp_sales_rows_rep(f text, t text, q text, st text, seller uuid, own uuid, show_cost boolean, lim int, reps boolean) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(x order by x->>'sold_at' desc, x->>'id'), '[]') from (
    select (to_jsonb(s) - 'sync_xid' - 'customer_phone' - case when show_cost then 'x' else 'cost_total' end)
      || jsonb_build_object('invoice_label', s.device_code || '-' || s.invoice_no,
        'summary', (select string_agg(i.name, '، ' order by i.created_at, i.id) from sale_items i where i.sale_id = s.id),
        'item_count', (select sum(i.qty) from sale_items i where i.sale_id = s.id),
        'line_notes', (select string_agg(i.name || ': ' || i.line_note, ' | ' order by i.created_at, i.id) from sale_items i
                        where i.sale_id = s.id and i.line_note is not null and i.deleted_at is null),
        'seller_name', (select display_name from profiles where user_id = s.created_by),
        'edited', exists (select 1 from sale_edits e where e.sale_id = s.id and e.deleted_at is null),
        'repair_id', k.id, 'repair_label', case when k.id is not null then bp_repair_label(k.device_code, k.repair_no) end,
        'returned_total', adj.cn, 'net_total', s.total - adj.cn + adj.dn) as x
    from sales s
    cross join lateral (select coalesce(sum(total) filter (where doc_type = 'CN' and purpose in ('return','edit')), 0)::bigint cn,
                               coalesce(sum(total) filter (where doc_type = 'DN'), 0)::bigint dn
                          from adjustments d where d.sale_id = s.id and d.deleted_at is null) adj
    left join lateral (select r.id, r.device_code, r.repair_no from repairs r where r.sale_id = s.id and r.deleted_at is null limit 1) k on true
    where s.deleted_at is null
      and (not reps or k.id is not null)
      and (f = '' or s.sold_at >= f) and (t = '' or s.sold_at < bp_add_days(t, 1))
      and (st = '' or s.status = st)
      and (seller is null or s.created_by = seller)
      and (own is null or s.created_by = own)
      and (q = '' or (s.device_code || '-' || s.invoice_no) ilike '%' || q || '%' or s.invoice_no::text like '%' || q || '%'
           or s.customer_name ilike '%' || q || '%'
           or exists (select 1 from sale_items i where i.sale_id = s.id and (i.name ilike '%' || q || '%' or i.line_note ilike '%' || q || '%')))
    order by s.sold_at desc limit lim) z
$$;
create or replace function bp_sales_rows(f text, t text, q text, st text, seller uuid, own uuid, show_cost boolean, lim int) returns jsonb
language sql stable security definer set search_path = public as $$ select bp_sales_rows_rep(f, t, q, st, seller, own, show_cost, lim, false) $$;

create or replace function bp_sales_list(a jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r text := bp_need('sales', 'view');
  f text := coalesce(a->>'from', ''); t text := coalesce(a->>'to', ''); q text := trim(coalesce(a->>'search', '')); st text := coalesce(a->>'status', '');
  own uuid := null;
begin
  if r <> 'owner' then
    if not bp_can('reports', 'view') then f := bp_today(); t := bp_today(); end if;
    if bp_lim_bool('own_sales_only') then own := auth.uid(); end if;
  end if;
  return bp_sales_rows_rep(f, t, q, st, bp_uuid_or_null(a->>'seller'), own, bp_see_cost(), 500, coalesce((a->>'repairs')::boolean, false));
end $$;

-- ============================================================================ sales:get
do $$ declare d text; n text;
begin
  d := replace(pg_get_functiondef('bp_sale_json(uuid, boolean)'::regprocedure), E'\\r', '');
  if position('''tech_name''' in d) = 0 then
    n := replace(d, '''current'', bp_sale_current(s.id),',
      '''repair'', (select jsonb_build_object(''id'', k.id, ''label'', bp_repair_label(k.device_code, k.repair_no), ''received_at'', k.received_at,'
      || ' ''delivered_at'', k.delivered_at, ''tech_name'', k.tech_name) from repairs k where k.sale_id = s.id and k.deleted_at is null limit 1), ''current'', bp_sale_current(s.id),');
    if n = d then raise exception 'bp_sale_json: the current totals were not found'; end if;
    execute n;
  end if;
end $$;

-- ============================================================================ grants
do $$ declare f text; begin
  foreach f in array array['bp_repair_sale(repairs, boolean, boolean)', 'bp_sales_rows_rep(text, text, text, text, uuid, uuid, boolean, int, boolean)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $$;
`;export{e as default};
