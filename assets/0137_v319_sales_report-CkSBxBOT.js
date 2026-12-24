const e=`-- 3.19 «المبيعات والأرباح» (approved previews sales-profit-uniform 00-05, Hussain 2026-12-24): the sold lines of a range
-- for the one sales and profit report of every screen; shared/salesrep.mjs adds them up by period, group, category,
-- brand, payment and staff. Mirror of electron/salesrep.js lines(). A line takes its share of the invoice total
-- (after the invoice discount), like bp_close_cats; returns / edits come as their note lines on the day they were made.
-- rows: [k, at, pm, cid, brand, kind, staff, doc, inv, name, qty, sales, cost]; cost is null without see_cost.
-- Safe to run twice.
create or replace function bp_salesrep_lines(a jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare f text := a->>'from'; t text; u text := ''; sc boolean; rws jsonb; ppl jsonb; ex jsonb;
begin
  perform bp_require(array['owner','staff']);
  if not (bp_role() = 'owner' or bp_can('reports', 'view') or bp_can('sales', 'view') or bp_can('close', 'view')) then perform bp_raise('FORBIDDEN'); end if;
  if coalesce(f, '') !~ '^\\d{4}-\\d{2}-\\d{2}$' or coalesce(a->>'to', f) !~ '^\\d{4}-\\d{2}-\\d{2}$' or coalesce(nullif(a->>'to', ''), f) < f then
    perform bp_raise('INVALID_INPUT'); end if;
  if (coalesce(nullif(a->>'to', ''), f)::date - f::date) + 1 > 366 then perform bp_raise('RANGE_TOO_LONG'); end if;
  t := bp_day_after(coalesce(nullif(a->>'to', ''), f));
  if bp_role() <> 'owner' and bp_lim_bool('own_sales_only') then u := auth.uid()::text; end if;
  sc := bp_role() = 'owner' or bp_see_cost();
  select coalesce(jsonb_agg(jsonb_build_array(k, replace(at, ' ', 'T'), pm, cid, brand, kind, st, doc, inv, nm, q, v, case when sc then c end)), '[]') into rws from (
    select 's' k, left(s.sold_at, 13) at,
           case when s.payment_method = 'transfer' and s.card_terminal = 'recharge' then 'recharge'
                when s.payment_method = 'transfer' and s.note like 'تمارا%' then 'tamara' else s.payment_method end pm,
           coalesce(pr.category_id, pp.category_id) cid, coalesce(nullif(pr.brand, ''), nullif(pp.brand, '')) brand, coalesce(pp.kind, pr.kind) kind,
           s.created_by::text st, s.id::text doc, coalesce(s.device_code || '-', '') || s.invoice_no inv, i.name nm, i.qty::bigint q,
           round(i.line_total::numeric * s.total / nullif(tt.lt, 0))::bigint v, (i.cost * i.qty)::bigint c
      from sale_items i join sales s on s.id = i.sale_id
      join (select sale_id, sum(line_total) lt from sale_items where deleted_at is null group by sale_id) tt on tt.sale_id = s.id
      left join products pr on pr.id = i.product_id left join products pp on pp.id = pr.parent_id
     where i.deleted_at is null and s.status = 'paid' and s.deleted_at is null and s.sold_at >= f and s.sold_at < t and (u = '' or s.created_by::text = u)
    union all
    select case when ad.doc_type = 'DN' then 'd' else 'r' end, left(ad.issued_at, 13),
           case when s.payment_method = 'transfer' and s.card_terminal = 'recharge' then 'recharge'
                when s.payment_method = 'transfer' and s.note like 'تمارا%' then 'tamara' else s.payment_method end,
           coalesce(pr.category_id, pp.category_id), coalesce(nullif(pr.brand, ''), nullif(pp.brand, '')), coalesce(pp.kind, pr.kind),
           s.created_by::text, ad.id::text, coalesce(s.device_code || '-', '') || s.invoice_no, i.name,
           (case when ad.doc_type = 'DN' then i.qty else -i.qty end)::bigint,
           (case when ad.doc_type = 'DN' then 1 else -1 end) * round(i.line_total::numeric * ad.total / nullif(tt.lt, 0))::bigint,
           (case when ad.doc_type = 'DN' then i.cost * i.qty when i.restock = 'damaged' then 0 else -i.cost * i.qty end)::bigint
      from adjustment_items i join adjustments ad on ad.id = i.adjustment_id join sales s on s.id = ad.sale_id
      join (select adjustment_id, sum(line_total) lt from adjustment_items where deleted_at is null group by adjustment_id) tt on tt.adjustment_id = ad.id
      left join products pr on pr.id = i.product_id left join products pp on pp.id = pr.parent_id
     where i.deleted_at is null and ad.deleted_at is null and ad.purpose in ('return','edit') and s.status = 'paid'
       and ad.issued_at >= f and ad.issued_at < t and (u = '' or s.created_by::text = u)
    union all -- 1.9.8: the old program's sales when Settings counts them in the reports (never for «own sales only»)
    select case when l.kind = 'sale' then 's' else 'r' end, left(x.doc_at, 13), coalesce(bp_pay_of(x.payment), 'cash'), l.category_id,
           nullif(pr.brand, ''), pr.kind, null, x.id::text, null, l.name,
           (case when l.kind = 'sale' then l.qty else -l.qty end)::bigint, (case when l.kind = 'sale' then l.line_total else -l.line_total end)::bigint,
           (case when l.kind = 'sale' then coalesce(l.cost, 0) * l.qty else -coalesce(l.cost, 0) * l.qty end)::bigint
      from sales_archive_lines l join sales_archive x on x.id = l.archive_id left join products pr on pr.id = l.product_id
     where u = '' and bp_arch_on() and l.deleted_at is null and x.deleted_at is null and x.doc_at >= f and x.doc_at < t) z;
  select coalesce(jsonb_object_agg(user_id::text, display_name), '{}') into ppl from profiles;
  -- the day's running expenses (not stock purchases), for «المصروفات» / «صافي الربح»; reports right only
  if bp_role() = 'owner' or bp_can('reports', 'view') then
    select coalesce(jsonb_object_agg(d, amt), '{}') into ex from (
      select left(e.spent_at, 10) d, sum(e.amount)::bigint amt from expenses e join expense_categories c on c.id = e.category_id
       where e.deleted_at is null and c.kind <> 'stock' and e.spent_at >= f and e.spent_at < t group by 1) y;
  end if;
  return jsonb_build_object('from', f, 'to', bp_add_days(t, -1), 'see_cost', sc, 'own', u <> '', 'rows', rws, 'people', ppl, 'exp', ex);
end $$;
revoke all on function bp_salesrep_lines(jsonb) from public, anon;
grant execute on function bp_salesrep_lines(jsonb) to authenticated;
`;export{e as default};
