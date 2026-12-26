const e=`-- 0145 (3.21, approved previews dayclose-month-book, dayclose-notes-dots, dayclose-whatsapp-message, 2026-12-26): one source
-- for «what was sold» and for a closed day's figures, and the day's own notes. Run after 0143. Safe to run twice.
--   bp_sold_lines    every sold, returned and added line of a range with its share of the invoice's total and the mark of a
--                    repair ticket's own lines (mirror of electron/soldlines.js)
--   bp_salesrep_lines, bp_close_cats   read it now (before: the shares of an invoice could miss a halala of its total)
--   bp_close_days    a day's or a range's sold lines, payments, expenses and closes: step E of the close, its WhatsApp
--                    message, the month table and the export (mirror of electron/closedays.js)
--   bp_close_notes   the day's notes, also after the close; bp_close_get says who changed them last, bp_close_list sends them,
--                    bp_close_write empties an emptied note, bp_sync_push takes a newer note of an approved day from a PC
--   bp_sync_push     also keeps the kind of a credit balance a PC sends (it became a cash box)
-- No new table or column, no sync_rules change.

create index if not exists activity_log_close_note on activity_log(entity_id, at desc) where action = 'close.note';

-- k: 's' a line of a paid invoice (its day = sold_at) · 'r' returned · 'd' added by an edit (their day = issued_at)
-- v: the line's share of the invoice's total; the halala left by rounding goes to its first goods line, else its biggest one
-- kind: the product type; a part sold inside a service or an on-demand line (svc_grp) takes the type of that line
-- mt: the labour of a repair ticket and the ticket's own parts, on the invoice that delivered it
create or replace function bp_sold_lines(f text, t text)
returns table(k text, at text, sale uuid, doc uuid, product_id uuid, name text, cid uuid, brand text, kind text, q bigint, c bigint, v bigint, mt boolean)
language sql stable security definer set search_path = public as $$
  with raw as (
    select 's'::text k, s.sold_at at, s.id sale, s.id doc, s.total tot, 1 sg, i.id, i.product_id, i.name, i.qty, i.line_total lt, i.cost * i.qty c, i.svc_grp grp
      from sales s join sale_items i on i.sale_id = s.id and i.deleted_at is null
     where s.status = 'paid' and s.deleted_at is null and s.sold_at >= f and s.sold_at < t
    union all
    select case when ad.doc_type = 'DN' then 'd' else 'r' end, ad.issued_at, ad.sale_id, ad.id, ad.total, case when ad.doc_type = 'DN' then 1 else -1 end,
           i.id, i.product_id, i.name, i.qty, i.line_total, case when ad.doc_type <> 'DN' and i.restock = 'damaged' then 0 else i.cost * i.qty end,
           (select o.svc_grp from sale_items o where o.id = i.ref_item_id)
      from adjustments ad join sales s on s.id = ad.sale_id and s.status = 'paid' join adjustment_items i on i.adjustment_id = ad.id and i.deleted_at is null
     where ad.deleted_at is null and ad.purpose in ('return','edit') and ad.issued_at >= f and ad.issued_at < t),
  part as (
    select r.*, coalesce(pr.category_id, pp.category_id) cid, coalesce(nullif(pr.brand, ''), nullif(pp.brand, '')) brand,
           coalesce(case when r.grp is not null then (select coalesce(zp.kind, zr.kind) from sale_items z join products zr on zr.id = z.product_id left join products zp on zp.id = zr.parent_id
             where z.sale_id = r.sale and z.svc_grp = r.grp and coalesce(zp.kind, zr.kind) in ('service','demand') limit 1) end, pp.kind, pr.kind) kind,
           coalesce(round(r.lt::numeric * r.tot / nullif(sum(r.lt) over (partition by r.doc), 0)), 0)::bigint sh
      from raw r left join products pr on pr.id = r.product_id left join products pp on pp.id = pr.parent_id),
  tk as (select distinct on (sale_id) sale_id, device_code, repair_no, parts from repairs where sale_id is not null and deleted_at is null order by sale_id, id desc)
  select p.k, p.at, p.sale, p.doc, p.product_id, p.name, p.cid, p.brand, p.kind, (p.sg * p.qty)::bigint, (p.sg * p.c)::bigint,
         (p.sg * (p.sh + case when row_number() over (partition by p.doc order by coalesce(p.kind, '') in ('demand','credit','service'), p.lt desc, p.id) = 1
           then p.tot - sum(p.sh) over (partition by p.doc) else 0 end))::bigint,
         case when tk.sale_id is null then false
              when p.product_id is null and position('R-' || tk.device_code || '-' || lpad(tk.repair_no::text, greatest(4, length(tk.repair_no::text)), '0') in p.name) > 0 then true
              else exists (select 1 from jsonb_array_elements(coalesce(nullif(tk.parts, ''), '[]')::jsonb) j
                where case when p.product_id is null then j->>'name' = p.name else j->>'product_id' = p.product_id::text end) end
    from part p left join tk on tk.sale_id = p.sale
$$;
-- the payment key of an invoice: cash / card / transfer, Tamara (a transfer noted «تمارا …») and the recharge device
create or replace function bp_pay_key(pm text, terminal text, note text) returns text language sql immutable set search_path = public as
$$ select case when pm = 'transfer' and terminal = 'recharge' then 'recharge' when pm = 'transfer' and note like 'تمارا%' then 'tamara' else pm end $$;
revoke execute on function bp_sold_lines(text, text), bp_pay_key(text, text, text) from public, anon, authenticated;

-- rows: [k, at, pm, cid, brand, kind, staff, doc, inv, name, qty, sales, cost, maintenance (0 / 1)]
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
  select coalesce(jsonb_agg(jsonb_build_array(z.k, replace(z.at, ' ', 'T'), z.pm, z.cid, z.brand, z.kind, z.st, z.doc, z.inv, z.nm, z.q, z.v, case when sc then z.c end, z.mt)), '[]') into rws from (
    select l.k, left(l.at, 13) at, bp_pay_key(s.payment_method, s.card_terminal, s.note) pm, l.cid, l.brand, l.kind, s.created_by::text st, l.doc::text doc,
           coalesce(s.device_code || '-', '') || s.invoice_no inv, l.name nm, l.q, l.v, l.c, l.mt::int mt
      from bp_sold_lines(f, t) l join sales s on s.id = l.sale where u = '' or s.created_by::text = u
    union all -- 1.9.8: the old program's sales when Settings counts them in the reports (never for «own sales only»)
    select case when l.kind = 'sale' then 's' else 'r' end, left(x.doc_at, 13), coalesce(bp_pay_of(x.payment), 'cash'), l.category_id,
           nullif(pr.brand, ''), pr.kind, null, x.id::text, null, l.name,
           (case when l.kind = 'sale' then l.qty else -l.qty end)::bigint, (case when l.kind = 'sale' then l.line_total else -l.line_total end)::bigint,
           (case when l.kind = 'sale' then coalesce(l.cost, 0) * l.qty else -coalesce(l.cost, 0) * l.qty end)::bigint, 0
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
    select l.cid, sum(l.q)::bigint qty, sum(l.v)::bigint sales, sum(l.c)::bigint cost from bp_sold_lines(f, t) l join sales s on s.id = l.sale
     where (dc = '' or s.device_code = dc) and (u = '' or s.created_by::text = u) group by l.cid) y;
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

-- {from, to?} -> {from, to, first, see_cost, days, rows, pay, exp, tree, vaults, last_dep}; first = the shop's first day close
--   days [{d, st, keep, deposit, dep_vault, note, by, at, diff}] the closes · rows [[d, category, type, maintenance, qty, sales,
--   cost]] · pay [[d, method, amount after refunds, payments]] · exp [[d, vault, amount, text]]
-- Always the whole day (every device, everyone's invoices). Whoever sees «own sales only» gets it for the one day they
-- close, never a range. A return of an invoice older than the shop's first day close is left out: its sale is in no closed
-- day. Cost is null without see_cost.
create or replace function bp_close_days(a jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare f text := coalesce(nullif(a->>'from', ''), bp_today()); l text := coalesce(nullif(a->>'to', ''), f); t text; s0 text; ow boolean := bp_role() = 'owner'; sc boolean;
  c jsonb; rws jsonb; py jsonb; ex jsonb; ds jsonb; vs jsonb; last_ text;
begin
  perform bp_require(array['owner','staff']);
  if f !~ '^\\d{4}-\\d{2}-\\d{2}$' or l !~ '^\\d{4}-\\d{2}-\\d{2}$' or l < f then perform bp_raise('INVALID_INPUT'); end if;
  if (l::date - f::date) + 1 > 366 then perform bp_raise('RANGE_TOO_LONG'); end if;
  if not (ow or bp_can('close', 'view') or bp_can('reports', 'view')) then perform bp_raise('FORBIDDEN'); end if;
  if not ow and bp_lim_bool('own_sales_only') and not (f = l and bp_can('close', 'add')) then perform bp_raise('FORBIDDEN'); end if;
  sc := ow or bp_see_cost(); t := bp_day_after(l); c := bp_vault_cfg();
  s0 := coalesce((select min(close_date) from day_closes where deleted_at is null and status = 'approved'), '');
  select coalesce(jsonb_agg(jsonb_build_array(x.d, x.cid, x.kind, x.mt, x.q, x.v, case when sc then x.c end) order by x.d), '[]') into rws from (
    select left(z.at, 10) d, z.cid, z.kind, z.mt::int mt, sum(z.q)::bigint q, sum(z.v)::bigint v, sum(z.c)::bigint c
      from bp_sold_lines(f, t) z join sales s on s.id = z.sale where s.sold_at >= s0 group by 1, 2, 3, 4) x;
  -- the money by payment method: the cash and card parts of an invoice, after its credit; refunds on the day they were paid
  select coalesce(jsonb_agg(jsonb_build_array(x.d, x.k, x.v, x.n) order by x.d, x.k), '[]') into py from (
    select p.d, p.k, sum(p.v)::bigint v, sum(p.n)::int n from (
      select left(s.sold_at, 10) d, case when m = 'transfer' then bp_pay_key(s.payment_method, s.card_terminal, s.note) else m end k,
             bp_vault_method_amount(s.total, s.credit_applied, s.payment_method, s.card_part, m) v, 1 n
        from sales s cross join unnest(array['cash','card','transfer']) m
       where s.status = 'paid' and s.deleted_at is null and s.sold_at >= f and s.sold_at < t and s.sold_at >= s0
      union all
      select left(ad.issued_at, 10), case when ad.method = 'transfer' and s.payment_method = 'transfer' then bp_pay_key(s.payment_method, s.card_terminal, s.note) else ad.method end,
             case when ad.doc_type = 'CN' then -coalesce(ad.paid, 0) else coalesce(ad.paid, 0) end, 0
        from adjustments ad join sales s on s.id = ad.sale_id
       where ad.deleted_at is null and ad.purpose in ('return','edit') and s.status = 'paid' and ad.issued_at >= f and ad.issued_at < t and s.sold_at >= s0) p
     where p.v <> 0 and p.k in ('cash','card','transfer','tamara','recharge') group by 1, 2 having sum(p.v) <> 0 or sum(p.n) > 0) x;
  select coalesce(jsonb_agg(jsonb_build_array(left(e.spent_at, 10), bp_vault_default(c, e.payment_method), coalesce(e.amount, 0),
           regexp_replace(regexp_replace(coalesce(nullif(e.description, ''), ec.name_ar, ''), '\\s+', ' ', 'g'), '^ | $', '', 'g')) order by e.spent_at, e.created_at, e.id), '[]')
    into ex from expenses e left join expense_categories ec on ec.id = e.category_id where e.deleted_at is null and e.spent_at >= f and e.spent_at < t;
  select coalesce(jsonb_agg(jsonb_build_object('d', d.close_date, 'st', d.status, 'keep', d.keep, 'deposit', coalesce((d.deposit->>'amount')::bigint, 0), 'dep_vault', d.deposit->>'vault_id',
           'note', d.note, 'by', d.approved_by_name, 'at', d.approved_at, 'diff', (select coalesce(sum((x->>'diff')::bigint), 0) from jsonb_each(d.counts) e(k, x) where jsonb_typeof(x->'diff') = 'number'))
           order by d.close_date), '[]') into ds from day_closes d where d.deleted_at is null and d.close_date >= f and d.close_date < t;
  select deposit->>'vault_id' into last_ from day_closes where deleted_at is null and jsonb_typeof(deposit) = 'object' order by close_date desc limit 1;
  -- a vault the closer pays into has a name for them
  select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name, 'kind', v.kind, 'counted', v.counted) order by v.is_default desc, v.sort), '[]') into vs from vaults v
   where v.deleted_at is null and (bp_vault_visible(v) or v.id::text = last_ or exists (select 1 from jsonb_array_elements(ds) x where x->>'dep_vault' = v.id::text));
  return jsonb_build_object('from', f, 'to', l, 'first', s0, 'see_cost', sc, 'rows', rws, 'pay', py, 'exp', ex, 'days', ds, 'last_dep', last_, 'vaults', vs,
    'tree', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'parent_id', parent_id)), '[]') from categories where deleted_at is null));
end $$;

-- ---------- «📝 ملاحظات اليوم» ----------
-- a line of a close's note that people wrote themselves (not the program's own: slip match, slip numbers, recharge device
-- balance, the reason of a card difference, spending that did not leave the drawer). Mirror of shared/closesteps.mjs notesOf
create or replace function bp_close_own_line(x text) returns boolean language sql immutable set search_path = public as
$$ select x <> '' and position('مطابقة البطاقة' in x) = 0 and x !~ '^(🔢 أرقام الإيصالات: |📟 رصيد جهاز الشحن |⚖️ سبب فرق الشبكة: |🧾 مصروفات لم تخرج من الدرج: )' $$;
create or replace function bp_close_get(a jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform bp_require(array['owner','staff']);
  perform bp_need('close', 'view');
  return (select (to_jsonb(d) - 'sync_xid') || jsonb_build_object('note_by', l.actor_name, 'note_at', l.local_at) from day_closes d
            left join lateral (select actor_name, local_at from activity_log where entity_id = d.id::text and action = 'close.note' order by at desc limit 1) l on true
           where d.close_date = coalesce(nullif(case when jsonb_typeof(a) = 'string' then a #>> '{}' else a->>'date' end, ''), bp_today())
             and d.deleted_at is null);
end $$;
create or replace function bp_close_list(a jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform bp_require(array['owner','staff']);
  perform bp_need('close', 'view');
  return coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'close_date', d.close_date, 'status', d.status, 'approved_by_name', d.approved_by_name,
                     'approved_at', d.approved_at, 'note', d.note, 'diff', (select coalesce(sum((x->>'diff')::bigint), 0) from jsonb_each(d.counts) e(k, x)
                                                            where jsonb_typeof(x->'diff') = 'number')) order by d.close_date desc)
                   from (select * from day_closes where deleted_at is null order by close_date desc
                          limit least(366, coalesce(nullif(a->>'limit', '')::int, 60))) d), '[]');
end $$;
-- {date, notes: [text]}, up to 10 of 100 letters, before or after the day is closed. They open nothing again and change no
-- figure. After the close Settings can keep the editing for the owner; the activity log keeps what was written before
create or replace function bp_close_notes(a jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare d text := coalesce(a->>'date', ''); old day_closes; was text[]; now_ text[]; kept text[]; n text; cid uuid := bp_uuid5('close:' || d);
begin
  perform bp_require(array['owner','staff']);
  perform bp_need('close', 'add');
  if d !~ '^\\d{4}-\\d{2}-\\d{2}$' or d > bp_today() or jsonb_typeof(a->'notes') is distinct from 'array' then perform bp_raise('INVALID_INPUT'); end if;
  perform pg_advisory_xact_lock(hashtext('bp_close:' || d));
  select * into old from day_closes where close_date = d and deleted_at is null;
  if old.status = 'approved' and bp_role() <> 'owner' and (select value::jsonb #>> '{close_report,notes_edit}' from settings where key = 'sales_rules') = 'owner' then perform bp_raise('FORBIDDEN'); end if;
  select coalesce(array_agg(x order by i) filter (where bp_close_own_line(x)), '{}'), coalesce(array_agg(x order by i) filter (where x <> '' and not bp_close_own_line(x)), '{}')
    into was, kept from (select regexp_replace(y, '^\\s+|\\s+$', '', 'g') x, i from regexp_split_to_table(coalesce(old.note, ''), '\\n') with ordinality z(y, i)) q;
  select coalesce(array_agg(x order by i), '{}') into now_ from (
    select x, i from (select left(regexp_replace(regexp_replace(y, '[\\r\\n]+', ' ', 'g'), '^\\s+|\\s+$', '', 'g'), 100) x, i from jsonb_array_elements_text(a->'notes') with ordinality z(y, i)) q
     where bp_close_own_line(x) order by i limit 10) w;
  if now_ = was then return bp_close_get(jsonb_build_object('date', d)); end if;
  n := nullif(array_to_string(kept || now_, E'\\n'), '');
  if old.id is not null then update day_closes set note = n, updated_at = now() where id = old.id;
  else insert into day_closes(id, close_date, status, counts, note, saved_by, saved_by_name) values (cid, d, 'draft', '{}', n, auth.uid(), bp_actor_name()); end if;
  perform bp_log('close.note', 'vault', 'close', coalesce(old.id, cid)::text, d, jsonb_build_object('date', d, 'was', to_jsonb(was), 'now', to_jsonb(now_)));
  return bp_close_get(jsonb_build_object('date', d));
end $$;

do $$
declare f text := pg_get_functiondef('public.bp_close_write(jsonb, boolean)'::regprocedure);
  o constant text := 'note = coalesce(nullif(trim(coalesce(a->>''note'', '''')), ''''), note),';
  n constant text := 'note = case when a ? ''note'' then nullif(trim(coalesce(a->>''note'', '''')), '''') else note end,';
begin
  if position(n in f) = 0 then
    if position(o in f) = 0 then raise exception 'bp_close_write: the note was not found'; end if;
    execute replace(f, o, n);
  end if;
end $$;
-- an approved close stays as it is in the cloud, except its notes: a PC's newer row of the same approval brings them
do $$
declare f text := pg_get_functiondef('public.bp_sync_push(jsonb)'::regprocedure);
  o constant text := 'then
          update day_closes x set updated_at = greatest(now(), (r->>''updated_at'')::timestamptz + interval ''1 millisecond'')';
  n constant text := 'then
          update day_closes x set note = r->>''note'', updated_at = (r->>''updated_at'')::timestamptz
           where x.id = bp_uuid_or_null(r->>''id'') and r ? ''note'' and r->>''status'' = ''approved'' and x.approved_at is not distinct from r->>''approved_at''
             and x.note is distinct from r->>''note'' and x.updated_at < (r->>''updated_at'')::timestamptz;
          if not found then
          update day_closes x set updated_at = greatest(now(), (r->>''updated_at'')::timestamptz + interval ''1 millisecond'')';
  o2 constant text := 'and x.updated_at <= (r->>''updated_at'')::timestamptz;
        else';
  n2 constant text := 'and x.updated_at <= (r->>''updated_at'')::timestamptz;
          end if;
        else';
begin
  if position(n in f) = 0 then
    if position(o in f) = 0 or position(o2 in f) = 0 then raise exception 'bp_sync_push: the approved day close was not found'; end if;
    execute replace(replace(f, o, n), o2, n2);
  end if;
end $$;

-- a credit balance («رصيد شحن», 0079) made or changed on a PC arrived as a cash box, and the PCs then got it back as one:
-- its vouchers could not be sold any more
do $$
declare f text := pg_get_functiondef('public.bp_sync_push(jsonb)'::regprocedure);
  o constant text := 'case when r->>''kind'' in (''cash'',''bank'',''wallet'') then r->>''kind'' else ''cash'' end';
  n constant text := 'case when r->>''kind'' in (''cash'',''bank'',''wallet'',''credit'') then r->>''kind'' else ''cash'' end';
begin
  if position(n in f) = 0 then
    if position(o in f) = 0 then raise exception 'bp_sync_push: the kind of a vault was not found'; end if;
    execute replace(f, o, n);
  end if;
end $$;
-- the balances it had turned already: a voucher product can only be saved with a credit balance
update vaults v set kind = 'credit', updated_at = greatest(now(), v.updated_at + interval '1 millisecond')
 where v.kind = 'cash' and not v.is_default and v.deleted_at is null
   and exists (select 1 from products p where p.kind = 'credit' and p.deleted_at is null and nullif(p.xcfg, '')::jsonb->>'bal' = v.id::text);

revoke execute on function bp_close_own_line(text), bp_salesrep_lines(jsonb), bp_close_cats(jsonb), bp_close_days(jsonb), bp_close_get(jsonb), bp_close_list(jsonb), bp_close_notes(jsonb) from public, anon;
grant execute on function bp_salesrep_lines(jsonb), bp_close_cats(jsonb), bp_close_days(jsonb), bp_close_get(jsonb), bp_close_list(jsonb), bp_close_notes(jsonb) to authenticated;
`;export{e as default};
