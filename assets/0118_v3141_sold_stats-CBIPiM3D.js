const e=`-- 3.14.1 (Hussain 2026-12-19: "product with stock we count the stock, product with credit or based on order, count what
-- we sale"): products:stats also gives \`sold\` = units sold since a.since (the screen's «today» / «this month» start;
-- none = all time) less the units returned since then. Mirror of electron/products200.js productStats. Safe to run twice.
create or replace function bp_products_stats(a jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r text := bp_need_catalogue();
  -- a local date: sales.sold_at / adjustments.issued_at are local «YYYY-MM-DD HH:MM:SS» text
  since text := case when coalesce(a->>'since', '') ~ '^\\d{4}-\\d{2}-\\d{2}$' then a->>'since' end;
begin
  return coalesce((select jsonb_object_agg(id, jsonb_build_object('invoices', n, 'last_sale', last_sale, 'sold', greatest(0, sold - coalesce(back, 0)))) from (
    select x.id, sum(x.n)::int n, max(x.last_sale) last_sale, sum(x.sold)::int sold, sum(x.back)::int back from (
      -- each product (a sub product also adds up into its main product)
      select k.id, count(distinct s.id) n, max(s.sold_at) last_sale, sum(case when since is null or s.sold_at >= since then si.qty else 0 end) sold, 0 back
      from sale_items si join sales s on s.id = si.sale_id join products p on p.id = si.product_id
        cross join lateral (select p.id union all select p.parent_id where p.parent_id is not null) k(id)
      where si.deleted_at is null and s.deleted_at is null and s.status <> 'void'
      group by k.id
      union all
      select k.id, 0, null, 0, sum(ai.qty)
      from adjustment_items ai join adjustments ad on ad.id = ai.adjustment_id join products p on p.id = ai.product_id
        cross join lateral (select p.id union all select p.parent_id where p.parent_id is not null) k(id)
      where ai.deleted_at is null and ad.deleted_at is null and ad.purpose = 'return' and (since is null or ad.issued_at >= since)
      group by k.id) x
    group by x.id having sum(x.n) > 0) y), '{}'::jsonb);
end $$;
revoke all on function bp_products_stats(jsonb) from public, anon;
grant execute on function bp_products_stats(jsonb) to authenticated;

-- Settings › Products › «أنواع المنتجات والأرصدة»: \`sold\` (today / month / all / off, default month), mirror of shared/ptypes.mjs
create or replace function bp_ptypes_cfg() returns jsonb language plpgsql stable set search_path = public as $$
declare o jsonb := bp_sale_rules()->'ptypes';
begin
  if o is null or jsonb_typeof(o) <> 'object' then o := '{}'; end if;
  return jsonb_build_object(
    'demand', coalesce(o->'demand', 'true') <> 'false'::jsonb,
    'credit', coalesce(o->'credit', 'true') <> 'false'::jsonb,
    'part_out', case when o->>'part_out' in ('block','warn','allow') then o->>'part_out' else 'warn' end,
    'ask_phone', case when o->>'ask_phone' in ('no','opt','req') then o->>'ask_phone' else 'opt' end,
    'short', case when o->>'short' in ('block','warn','pin') then o->>'short' else 'pin' end,
    'low_at', case when jsonb_typeof(o->'low_at') = 'number' and (o->>'low_at')::numeric between 0 and 100000000
                    and (o->>'low_at')::numeric = trunc((o->>'low_at')::numeric) then (o->>'low_at')::bigint else 20000 end,
    'notify', coalesce(o->'notify', 'true') <> 'false'::jsonb,
    'profit', case when o->>'profit' = 'show' then 'show' else 'vault' end,
    'profit_vault', case when o->>'profit_vault' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then lower(o->>'profit_vault') end,
    'card', coalesce(o->'card', 'true') <> 'false'::jsonb,
    'sold', case when o->>'sold' in ('today','month','all','off') then o->>'sold' else 'month' end);
exception when others then
  return '{"demand":true,"credit":true,"part_out":"warn","ask_phone":"opt","short":"pin","low_at":20000,"notify":true,"profit":"vault","profit_vault":null,"card":true,"sold":"month"}';
end $$;
`;export{e as default};
