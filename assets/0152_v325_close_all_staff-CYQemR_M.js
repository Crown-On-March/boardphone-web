const e=`-- 0152 «مبيعات كل الموظفين في الإقفال» (approved previews dayclose-all-staff 01-03, Hussain 2026-12-30). Run after 0151.
-- Safe to run twice. Same rules as electron/vaults.js closeSeesAll / closeStaff and electron/repo.js listSales (the PC).
--   * whoever may close the day (close add, or the owner) sees every staff member's sales of it on the day close screen
--     ({close: true}), also with «own sales only»; sales_rules.close_steps.scope 'own' = the old way.
--   * bp_close_report, bp_close_cats and bp_sales_list (one day, close: true: C Tamara) drop their own-sales filter then.
--   * bp_close_staff: each seller's invoices, cash, card, other, refunds and total of one day («👥 مبيعات كل موظف»).

create or replace function bp_close_all(a jsonb) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((a->>'close')::boolean, false)
     and (bp_role() = 'owner' or bp_can('close', 'add'))
     and coalesce((select nullif(value, '')::jsonb #>> '{close_steps,scope}' from settings where key = 'sales_rules'), 'all') <> 'own'
$$;

-- the two big reports keep their bodies: only the own-sales line changes (checked, so a changed function stops the script)
do $$
declare src text; out text;
begin
  src := pg_get_functiondef('public.bp_close_report(jsonb)'::regprocedure);
  if position('bp_close_all(a)' in src) = 0 then
    out := replace(src, $q$if not coalesce((a->>'full')::boolean, false) and bp_role() <> 'owner' and bp_lim_bool('own_sales_only')$q$,
                        $q$if not coalesce((a->>'full')::boolean, false) and not bp_close_all(a) and bp_role() <> 'owner' and bp_lim_bool('own_sales_only')$q$);
    if out = src then raise exception 'bp_close_report: own-sales line not found'; end if;
    execute out;
  end if;
  src := pg_get_functiondef('public.bp_close_cats(jsonb)'::regprocedure);
  if position('bp_close_all(a)' in src) = 0 then
    out := replace(src, $q$if bp_role() <> 'owner' and bp_lim_bool('own_sales_only') then u := auth.uid()::text; end if;$q$,
                        $q$if not bp_close_all(a) and bp_role() <> 'owner' and bp_lim_bool('own_sales_only') then u := auth.uid()::text; end if;$q$);
    if out = src then raise exception 'bp_close_cats: own-sales line not found'; end if;
    execute out;
  end if;
end $$;

create or replace function bp_sales_list(a jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r text := bp_need('sales', 'view');
  f text := coalesce(a->>'from', ''); t text := coalesce(a->>'to', ''); q text := trim(coalesce(a->>'search', '')); st text := coalesce(a->>'status', '');
  own uuid := null;
begin
  if r <> 'owner' then
    if not bp_can('reports', 'view') then f := bp_today(); t := bp_today(); end if;
    -- 3.25 the day close (C Tamara) lists the whole day for whoever closes it
    if bp_lim_bool('own_sales_only') and not (f <> '' and f = t and bp_close_all(a)) then own := auth.uid(); end if;
  end if;
  return bp_sales_rows_rep(f, t, q, st, bp_uuid_or_null(a->>'seller'), own, bp_see_cost(), 500, coalesce((a->>'repairs')::boolean, false));
end $$;

create or replace function bp_close_staff(a jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare d text := coalesce(nullif(a->>'date', ''), bp_today()); t text; res jsonb;
begin
  perform bp_require(array['owner','staff']);
  if not (bp_can('close', 'view') or bp_can('reports', 'view')) then perform bp_raise('FORBIDDEN'); end if;
  if d !~ '^\\d{4}-\\d{2}-\\d{2}$' then perform bp_raise('INVALID_INPUT'); end if;
  if bp_role() <> 'owner' and bp_lim_bool('own_sales_only') and not bp_close_all(a) then return jsonb_build_object('rows', '[]'::jsonb); end if;
  t := bp_day_after(d);
  with s0 as (
    select s.created_by u, s.sold_at,
           bp_vault_method_amount(s.total, s.credit_applied, s.payment_method, s.card_part, 'cash') c,
           bp_vault_method_amount(s.total, s.credit_applied, s.payment_method, s.card_part, 'card') k,
           bp_vault_method_amount(s.total, s.credit_applied, s.payment_method, s.card_part, 'transfer') o
      from sales s where s.status = 'paid' and s.deleted_at is null and s.sold_at >= d and s.sold_at < t
  ), r0 as (
    select s.created_by u, sum(case when ad.doc_type = 'CN' then -1 else 1 end * coalesce(ad.paid, 0))::bigint rf
      from adjustments ad join sales s on s.id = ad.sale_id
     where ad.deleted_at is null and ad.purpose in ('return','edit') and ad.method in ('cash','card','transfer') and s.status = 'paid'
       and ad.issued_at >= d and ad.issued_at < t group by s.created_by
  ), g as (
    select u, count(*)::bigint n, sum(c)::bigint c, sum(k)::bigint k, sum(o)::bigint o, min(sold_at) f, max(sold_at) l from s0 group by u
  ), j as (
    select coalesce(g.u, r0.u) u, coalesce(g.n, 0) n, coalesce(g.c, 0) c, coalesce(g.k, 0) k, coalesce(g.o, 0) o, coalesce(r0.rf, 0) rf, g.f, g.l
      from g full join r0 on coalesce(r0.u::text, '') = coalesce(g.u::text, '')
  )
  select coalesce(jsonb_agg(jsonb_build_object('user_id', j.u, 'name', (select display_name from staff_access where id = j.u),
           'invoices', j.n, 'cash', j.c, 'card', j.k, 'other', j.o, 'refunds', j.rf, 'total', j.c + j.k + j.o + j.rf, 'first', j.f, 'last', j.l)
           order by coalesce(j.f::text, '~')), '[]') into res from j;
  return jsonb_build_object('rows', res);
end $$;

revoke all on function bp_close_all(jsonb) from public, anon, authenticated;
revoke all on function bp_close_staff(jsonb) from public, anon;
grant execute on function bp_close_staff(jsonb) to authenticated;
`;export{e as default};
