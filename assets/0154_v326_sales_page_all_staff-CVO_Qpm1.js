const e=`-- 0154 «صفحة المبيعات لمن يُقفل اليوم» (approved previews sales-page-all-staff 01-04, Hussain 2026-12-31). Run after 0153.
-- Safe to run twice. Same rules as shared/closesteps.mjs salesPage and electron/vaults.js salesSeesAll / needSaleChange.
--   * whoever may close the day (close add) sees every staff member's invoices on the Sales page, also with «own sales
--     only»; sales_rules.close_steps.sales_page 'own' = the old way. bp_sale_visible, bp_sales_list, bp_salesrep_lines
--     ({page: 'sales'}: the Sales page strip) and the invoices export (bp_data_rows_v13, entity sales) follow it.
--   * edit / edit all / payment fix / void of another's invoice: only with close_steps.others_edit (bp_sale_change_need).

create or replace function bp_sales_all() returns boolean
language sql stable security definer set search_path = public as $$
  select bp_role() = 'owner' or not bp_lim_bool('own_sales_only')
      or (bp_can('close', 'add')
          and coalesce((select nullif(value, '')::jsonb #>> '{close_steps,sales_page}' from settings where key = 'sales_rules'), 'all') <> 'own')
$$;

create or replace function bp_sale_change_need(sid uuid) returns void
language plpgsql stable security definer set search_path = public as $$
declare sb uuid;
begin
  if sid is null or bp_role() = 'owner' or not bp_lim_bool('own_sales_only') then return; end if;
  select created_by into sb from sales where id = sid;
  if not found or sb is not distinct from auth.uid() then return; end if;
  if bp_sales_all() and coalesce((select nullif(value, '')::jsonb #>> '{close_steps,others_edit}' from settings where key = 'sales_rules'), 'false') = 'true' then return; end if;
  perform bp_raise('FORBIDDEN');
end $$;

create or replace function bp_sale_visible(s sales) returns boolean
language sql stable security definer set search_path = public as $$
  select bp_role() = 'owner'
      or ((bp_can('reports', 'view') or left(s.sold_at, 10) = bp_today())
          and (not bp_lim_bool('own_sales_only') or s.created_by is not distinct from auth.uid() or bp_sales_all()))
$$;

-- the other functions keep their bodies: one line changes (checked, so a changed function stops the script)
do $$
declare src text; out text; fn text; arg text;
begin
  src := pg_get_functiondef('public.bp_sales_list(jsonb)'::regprocedure);
  if position('bp_sales_all()' in src) = 0 then
    out := replace(src, $q$if bp_lim_bool('own_sales_only') and not (f <> '' and f = t and bp_close_all(a)) then own := auth.uid(); end if;$q$,
                        $q$if bp_lim_bool('own_sales_only') and not bp_sales_all() and not (f <> '' and f = t and bp_close_all(a)) then own := auth.uid(); end if;$q$);
    if out = src then raise exception 'bp_sales_list: own-sales line not found'; end if;
    execute out;
  end if;
  src := pg_get_functiondef('public.bp_salesrep_lines(jsonb)'::regprocedure);
  if position('bp_sales_all()' in src) = 0 then
    out := replace(src, $q$if bp_role() <> 'owner' and bp_lim_bool('own_sales_only') then u := auth.uid()::text; end if;$q$,
                        $q$if bp_role() <> 'owner' and bp_lim_bool('own_sales_only') and not (coalesce(a->>'page', '') = 'sales' and bp_sales_all()) then u := auth.uid()::text; end if;$q$);
    if out = src then raise exception 'bp_salesrep_lines: own-sales line not found'; end if;
    execute out;
  end if;
  src := pg_get_functiondef('public.bp_data_rows_v13(jsonb)'::regprocedure);
  if position('bp_sales_all()' in src) = 0 then
    out := replace(src, $q$if r <> 'owner' and bp_lim_bool('own_sales_only') then own := auth.uid(); end if;$q$,
                        $q$if r <> 'owner' and bp_lim_bool('own_sales_only') and not (ent = 'sales' and bp_sales_all()) then own := auth.uid(); end if;$q$);
    if out = src then raise exception 'bp_data_rows_v13: own-sales line not found'; end if;
    execute out;
  end if;
  -- the guard goes in as the first line of each body
  for fn, arg in values ('bp_sales_void', 'sid'), ('bp_sales_edit', $q$bp_uuid_or_null(a->>'sale_id')$q$),
                        ('bp_sales_edit_all', $q$bp_uuid_or_null(a->>'sale_id')$q$), ('bp_sales_payfix', $q$bp_uuid_or_null(a->>'sale_id')$q$) loop
    src := pg_get_functiondef(format('public.%I(jsonb)', fn)::regprocedure);
    if position('bp_sale_change_need' in src) = 0 then
      out := regexp_replace(src, E'\\nbegin(\\r?)\\n', E'\\nbegin\\\\1\\n  perform bp_sale_change_need(' || arg || E');\\\\1\\n');
      if out = src then raise exception '%: begin not found', fn; end if;
      execute out;
    end if;
  end loop;
end $$;

grant execute on function bp_sales_all() to authenticated;
revoke execute on function bp_sale_change_need(uuid) from public, anon, authenticated;
`;export{e as default};
