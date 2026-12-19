const e=`-- 3.16 day close report (approved previews dayclose-category-profit 01-03, Hussain 2026-12-20): each category's pieces,
-- sales and cost after returns, the card money through each terminal, and the vaults whose balance changed.
-- {date} or {from, to}, same device / staff filter as bp_close_report. A line takes its share of the invoice's total
-- (after the invoice discount); cost is null without see_cost. Mirror of electron/vaults.js closeCats. Safe to run twice.
create or replace function bp_close_cats(a jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare f text := coalesce(nullif(a->>'from', ''), nullif(a->>'date', ''), bp_today()); t text; dc text := coalesce(a->>'device_code', '');
  u text := coalesce(a->>'user_id', ''); sc boolean; cats jsonb; tree jsonb; terms jsonb; b0 jsonb; b1 jsonb; moved jsonb;
begin
  perform bp_require(array['owner','staff']);
  if not (bp_can('close', 'view') or bp_can('reports', 'view')) then perform bp_raise('FORBIDDEN'); end if;
  if f !~ '^\\d{4}-\\d{2}-\\d{2}$' or coalesce(a->>'to', f) !~ '^\\d{4}-\\d{2}-\\d{2}$' then perform bp_raise('INVALID_INPUT'); end if;
  t := bp_day_after(coalesce(nullif(a->>'to', ''), f));
  if bp_role() <> 'owner' and bp_lim_bool('own_sales_only') then u := auth.uid()::text; end if;
  sc := bp_role() = 'owner' or bp_see_cost();
  select coalesce(jsonb_agg(jsonb_build_object('cid', cid, 'qty', qty, 'sales', sales, 'cost', case when sc then cost end)), '[]') into cats from (
    select cid, sum(q)::bigint qty, sum(v)::bigint sales, sum(c)::bigint cost from (
      select coalesce(p.category_id, pp.category_id) cid, i.qty q,
             round(i.line_total::numeric * s.total / nullif(tt.lt, 0))::bigint v, (i.cost * i.qty)::bigint c
        from sale_items i join sales s on s.id = i.sale_id
        join (select sale_id, sum(line_total) lt from sale_items where deleted_at is null group by sale_id) tt on tt.sale_id = s.id
        left join products p on p.id = i.product_id left join products pp on pp.id = p.parent_id
       where i.deleted_at is null and s.status = 'paid' and s.deleted_at is null and s.sold_at >= f and s.sold_at < t
         and (dc = '' or s.device_code = dc) and (u = '' or s.created_by::text = u)
      union all
      select coalesce(p.category_id, pp.category_id), case when ad.doc_type = 'DN' then i.qty else -i.qty end,
             (case when ad.doc_type = 'DN' then 1 else -1 end) * round(i.line_total::numeric * ad.total / nullif(tt.lt, 0))::bigint,
             (case when ad.doc_type = 'DN' then i.cost * i.qty when i.restock = 'damaged' then 0 else -i.cost * i.qty end)::bigint
        from adjustment_items i join adjustments ad on ad.id = i.adjustment_id join sales s on s.id = ad.sale_id
        join (select adjustment_id, sum(line_total) lt from adjustment_items where deleted_at is null group by adjustment_id) tt on tt.adjustment_id = ad.id
        left join products p on p.id = i.product_id left join products pp on pp.id = p.parent_id
       where i.deleted_at is null and ad.deleted_at is null and ad.purpose in ('return','edit') and s.status = 'paid'
         and ad.issued_at >= f and ad.issued_at < t and (dc = '' or s.device_code = dc) and (u = '' or s.created_by::text = u)) x
    group by cid) y;
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'parent_id', c.parent_id, 'name_ar', c.name_ar, 'name_en', c.name_en, 'icon', c.icon,
           'color', c.color, 'sort', c.sort) order by c.sort, c.name_ar), '[]') into tree from categories c where c.deleted_at is null;
  select coalesce(jsonb_agg(jsonb_build_object('terminal', terminal, 'count', n, 'total', tot) order by tot desc), '[]') into terms from (
    select terminal, sum(n)::int n, sum(tot)::bigint tot from (
      select coalesce(nullif(s.card_terminal, ''), 'manual') terminal, 1 n,
             case when s.payment_method = 'card' then s.total - coalesce(s.credit_applied, 0) else coalesce(s.card_part, 0) end tot
        from sales s where s.status = 'paid' and s.deleted_at is null and (s.payment_method = 'card' or coalesce(s.card_part, 0) > 0)
         and s.sold_at >= f and s.sold_at < t and (dc = '' or s.device_code = dc) and (u = '' or s.created_by::text = u)
      union all
      select coalesce(nullif(ad.card_terminal, ''), nullif(s.card_terminal, ''), 'manual'), 0,
             case when ad.doc_type = 'CN' then -coalesce(ad.paid, 0) else coalesce(ad.paid, 0) end
        from adjustments ad join sales s on s.id = ad.sale_id
       where ad.deleted_at is null and ad.purpose in ('return','edit') and ad.method = 'card' and s.status = 'paid'
         and ad.issued_at >= f and ad.issued_at < t and (dc = '' or s.device_code = dc) and (u = '' or s.created_by::text = u)) z
    group by terminal) w;
  b0 := bp_vault_balances(f); b1 := bp_vault_balances(t);
  select coalesce(jsonb_agg(k), '[]') into moved from (select k from jsonb_object_keys(b0 || b1) k
    where k <> '' and coalesce((b0->>k)::bigint, 0) <> coalesce((b1->>k)::bigint, 0)) m;
  return jsonb_build_object('from', f, 'to', bp_add_days(t, -1), 'see_cost', sc, 'cats', cats, 'tree', tree, 'terminals', terms, 'moved', moved);
end $$;
revoke all on function bp_close_cats(jsonb) from public, anon;
grant execute on function bp_close_cats(jsonb) to authenticated;
`;export{e as default};
