const e=`-- 0151 «🗓 آجل» customer pay later (pay-later previews 1-7, approved 2026-12-30). Run after 0150. Safe to run twice.
-- Same rules as shared/credit.mjs and electron/credit.js (the PC).
--   * a credit sale stays a 'transfer' (sales.payment_method allows cash / card / transfer only) marked card_terminal
--     'credit'. Its money goes to the system vault «الآجل عند العملاء» (bp_uuid5('vault:credit-ar'), kind 'wallet', not
--     counted, owner only): that vault's balance is what customers owe. A part paid now is a collection made with the sale.
--   * credit_moves (synced, sync_rules 45): 'sale' (the invoice + due day), 'pay' (a collection: vault_moves AR -X and the
--     vault paid into +X, label CP-W0001), 'writeoff' (bad debt «ديون معدومة»: vault_moves 'adjust' AR -X). phone = the
--     last 9 digits of the mobile.
--   * bp_sales_credit_check (before the sale is saved) / bp_sales_credit (right after bp_sales_create, like 0120's
--     bp_sales_recharge), bp_credit_pay, bp_credit_writeoff, bp_credit_limit, bp_credit_rows (the screens do the maths).
--   * permissions cr_sell / cr_admin (missing = no; the supervisor preset has them), cr_collect / cr_view (missing =
--     yes); PIN actions credit_over / credit_late; contacts.extra.credit_limit; reports: bp_pay_key 'credit', the day
--     close's pay list; a pay fix refuses a credit sale (PAYFIX_CREDIT).

-- ============================================================================ the table
create table if not exists credit_moves (
  id uuid primary key,
  kind text not null check (kind in ('sale', 'pay', 'writeoff')),
  phone text not null check (phone ~ '^[0-9]{9}$'),
  name text,
  sale_id uuid,
  amount bigint not null check (amount > 0),
  paid_now bigint not null default 0 check (paid_now >= 0),
  method text check (method is null or method in ('cash', 'card', 'transfer')),
  vault_id uuid,
  due_on text check (due_on is null or due_on ~ '^\\d{4}-\\d{2}-\\d{2}$'),
  note text,
  ref_label text,
  device_code text,
  created_by uuid,
  created_by_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  sync_xid xid8 not null default pg_current_xact_id()
);
create index if not exists credit_moves_sync on credit_moves(sync_xid);
create index if not exists credit_moves_phone on credit_moves(phone) where deleted_at is null;
create index if not exists credit_moves_sale on credit_moves(sale_id);
create or replace trigger credit_moves_xid before update on credit_moves for each row execute function bp_touch_xid();
alter table credit_moves enable row level security;
revoke all on table credit_moves from anon, authenticated;

do $$ declare d text; n int;
begin
  d := pg_get_functiondef('bp_sync_tables()'::regprocedure);
  if position('''credit_moves''' in d) = 0 then
    d := regexp_replace(d, '''\\]', ''',''credit_moves'']');
    if position('''credit_moves''' in d) = 0 then raise exception 'bp_sync_tables: the list was not found'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('bp_sync_cols(text)'::regprocedure);
  if position('''credit_moves''' in d) = 0 then
    d := regexp_replace(d, '(when ''note_sections'')', 'when ''credit_moves''     then array[''id'',''kind'',''phone'',''name'',''sale_id'',''amount'',''paid_now'',''method'',''vault_id'',''due_on'',''note'',''ref_label'',''device_code'',''created_by'',''created_by_name'',''created_at'',''updated_at'',''deleted_at'']
    \\1');
    if position('''credit_moves''' in d) = 0 then raise exception 'bp_sync_cols: the list was not found'; end if;
    execute d;
  end if;
  -- never lower the number another file of this release already raised
  d := pg_get_functiondef('bp_me(jsonb)'::regprocedure);
  select coalesce(max((m[1])::int), 0) into n from regexp_matches(d, '''sync_rules'', ([0-9]+)', 'g') m;
  if n < 45 then
    d := regexp_replace(d, '''sync_rules'', [0-9]+', '''sync_rules'', 45');
    execute d;
  end if;
end $$;

-- ============================================================================ permissions, PIN actions, the contact's limit
do $$ declare d text;
begin
  d := pg_get_functiondef('bp_perms_normalize(jsonb)'::regprocedure);
  if position('''cr_sell''' in d) = 0 then
    d := regexp_replace(d, '(''pay_fix'')\\]', '\\1,''cr_sell'',''cr_admin'']');
    d := regexp_replace(d, '(''set_backup'')\\]', '\\1,''cr_collect'',''cr_view'']');
    if position('''cr_sell''' in d) = 0 or position('''cr_view''' in d) = 0 then raise exception 'bp_perms_normalize: the lists were not found'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('bp_perm_preset(text)'::regprocedure);
  if position('cr_sell' in d) = 0 then
    d := replace(d, '"task_review":true}''', '"task_review":true,"cr_sell":true,"cr_admin":true}''');
    if position('cr_sell' in d) = 0 then raise exception 'bp_perm_preset: the supervisor preset was not found'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('bp_auth_approve(jsonb)'::regprocedure);
  if position('''credit_over''' in d) = 0 then
    d := replace(d, '''prod_add'',''vault_big'')', '''prod_add'',''vault_big'',''credit_over'',''credit_late'')');
    if position('''credit_over''' in d) = 0 then raise exception 'bp_auth_approve: the actions list was not found'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('bp_contact_extra(jsonb)'::regprocedure);
  if position('''credit_limit''' in d) = 0 then
    d := replace(d, '''national_id'',''vat_no'',', '''national_id'',''vat_no'',''credit_limit'',');
    if position('''credit_limit''' in d) = 0 then raise exception 'bp_contact_extra: the keys were not found'; end if;
    execute d;
  end if;
  -- reports and the day close know the credit sales; a pay fix leaves them alone
  d := pg_get_functiondef('bp_pay_key(text,text,text)'::regprocedure);
  if position('''credit''' in d) = 0 then
    d := replace(d, 'when pm = ''transfer'' and terminal = ''recharge'' then ''recharge''', 'when pm = ''transfer'' and terminal = ''recharge'' then ''recharge'' when pm = ''transfer'' and terminal = ''credit'' then ''credit''');
    if position('''credit''' in d) = 0 then raise exception 'bp_pay_key: not found'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('bp_close_days(jsonb)'::regprocedure);
  if position('''recharge'',''credit''' in d) = 0 then
    d := replace(d, '(''cash'',''card'',''transfer'',''tamara'',''recharge'')', '(''cash'',''card'',''transfer'',''tamara'',''recharge'',''credit'')');
    if position('''recharge'',''credit''' in d) = 0 then raise exception 'bp_close_days: the pay list was not found'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('bp_sales_payfix(jsonb)'::regprocedure);
  if position('PAYFIX_CREDIT' in d) = 0 then
    d := replace(d, 'if s.card_terminal = ''recharge'' then perform bp_raise(''PAYFIX_RECHARGE''); end if;',
                    'if s.card_terminal = ''recharge'' then perform bp_raise(''PAYFIX_RECHARGE''); end if;
  if s.card_terminal = ''credit'' then perform bp_raise(''PAYFIX_CREDIT''); end if;');
    if position('PAYFIX_CREDIT' in d) = 0 then raise exception 'bp_sales_payfix: not found'; end if;
    execute d;
  end if;
end $$;

-- ============================================================================ helpers
create or replace function bp_credit_key(p text) returns text language sql immutable set search_path = public as $$
  select case when length(d) >= 9 then right(d, 9) end from (select regexp_replace(translate(coalesce(p, ''), '٠١٢٣٤٥٦٧٨٩', '0123456789'), '\\D', '', 'g') d) x
$$;
-- sales_rules.later with its defaults (shared/credit.mjs laterSettings)
create or replace function bp_credit_cfg() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare o jsonb := coalesce(bp_sale_rules()->'later', '{}'); d jsonb := '{"on":true,"limit":100000,"over":"pin","late":"pin","due":"month","now":"opt","now_pct":20,"id_req":false,"exclude":["credit","demand"],"alloc":"oldest"}';
begin
  if jsonb_typeof(o) <> 'object' then o := '{}'; end if;
  return jsonb_build_object(
    'on', coalesce(o->'on', 'true') <> 'false'::jsonb,
    'limit', case when jsonb_typeof(o->'limit') = 'number' and (o->>'limit')::numeric between 0 and 100000000 then (o->>'limit')::bigint else 100000 end,
    'over', case when o->>'over' in ('block', 'pin', 'warn') then o->>'over' else d->>'over' end,
    'late', case when o->>'late' in ('block', 'pin', 'allow') then o->>'late' else d->>'late' end,
    'due', case when o->>'due' in ('week', '2w', 'month', 'pick') then o->>'due' else d->>'due' end,
    'now', case when o->>'now' in ('opt', 'req', 'none') then o->>'now' else d->>'now' end,
    'now_pct', case when jsonb_typeof(o->'now_pct') = 'number' and (o->>'now_pct')::numeric between 1 and 99 then (o->>'now_pct')::int else 20 end,
    'id_req', coalesce(o->'id_req', 'false') = 'true'::jsonb,
    'exclude', case when jsonb_typeof(o->'exclude') = 'array' then o->'exclude' else d->'exclude' end,
    'alloc', case when o->>'alloc' in ('oldest', 'pick') then o->>'alloc' else 'oldest' end);
end $$;
-- the four rights: cr_sell / cr_admin missing = no, cr_collect / cr_view missing = yes
create or replace function bp_credit_may(k text) returns boolean language sql stable security definer set search_path = public as $$
  select bp_role() = 'owner' or case when k in ('cr_collect', 'cr_view') then coalesce((bp_limit(k) #>> '{}')::boolean, true) else bp_lim_bool(k) end
$$;
-- the receivables vault, made the first time it is needed (same id on the PC)
create or replace function bp_credit_ar() returns uuid language plpgsql security definer set search_path = public as $$
declare v vaults; vid uuid := bp_uuid5('vault:credit-ar'); nm text := 'الآجل عند العملاء';
begin
  select * into v from vaults where id = vid;
  if v.id is null then
    if exists (select 1 from vaults where name = nm and deleted_at is null) then nm := nm || ' ·'; end if;
    insert into vaults(id, name, kind, counted, staff_visible, is_default, sort, active, color, created_by, updated_by)
    values (vid, nm, 'wallet', false, false, false, (select coalesce(max(sort), 0) + 1 from vaults), true, '#7B4FD6', auth.uid(), auth.uid());
  elsif v.deleted_at is not null or not v.active then
    update vaults set deleted_at = null, active = true, updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = vid;
  end if;
  return vid;
end $$;
-- one customer's account (shared/credit.mjs account): owed, late, late_amount
create or replace function bp_credit_state(k text) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r record; pool bigint; paid bigint; wo bigint; sold bigint := 0; late bigint := 0; take bigint; dueamt bigint; today text := bp_today();
  linked jsonb := '{}'; lk bigint;
begin
  select coalesce(sum(amount) filter (where kind = 'pay'), 0), coalesce(sum(amount) filter (where kind = 'writeoff'), 0)
    into paid, wo from credit_moves where phone = k and deleted_at is null and kind in ('pay', 'writeoff');
  select coalesce(jsonb_object_agg(sale_id::text, a), '{}') into linked from (select sale_id, sum(amount) a from credit_moves
    where phone = k and deleted_at is null and kind = 'pay' and sale_id is not null group by sale_id) x;
  pool := paid + wo;
  -- the payments made with their invoice first
  for r in select cm.sale_id, greatest(0, cm.amount - bp_credit_refunded(cm.sale_id)) due from credit_moves cm join sales s on s.id = cm.sale_id
            where cm.phone = k and cm.kind = 'sale' and cm.deleted_at is null and s.deleted_at is null and s.status = 'paid' loop
    lk := least(coalesce((linked->>r.sale_id::text)::bigint, 0), r.due);
    pool := pool - lk;
    sold := sold + r.due;
  end loop;
  for r in select cm.sale_id, cm.due_on, greatest(0, cm.amount - bp_credit_refunded(cm.sale_id)) due from credit_moves cm join sales s on s.id = cm.sale_id
            where cm.phone = k and cm.kind = 'sale' and cm.deleted_at is null and s.deleted_at is null and s.status = 'paid' order by cm.created_at loop
    lk := least(coalesce((linked->>r.sale_id::text)::bigint, 0), r.due);
    take := least(greatest(pool, 0), r.due - lk);
    pool := pool - take;
    dueamt := r.due - lk - take;
    if dueamt > 0 and r.due_on is not null and r.due_on < today then late := late + dueamt; end if;
  end loop;
  return jsonb_build_object('owed', sold - paid - wo, 'late', late > 0, 'late_amount', late);
end $$;
-- what returns paid back «من حساب الآجل» (transfer credit notes, less transfer debit notes)
create or replace function bp_credit_refunded(sid uuid) returns bigint language sql stable security definer set search_path = public as $$
  select coalesce(sum(case when a.doc_type = 'CN' then a.paid else -a.paid end), 0)::bigint from adjustments a
   where a.sale_id = sid and a.deleted_at is null and a.purpose in ('return', 'edit') and a.method = 'transfer'
$$;
-- the customer's own limit, else the shop's
create or replace function bp_credit_limit_of(k text, cfg jsonb) returns bigint language sql stable security definer set search_path = public as $$
  select coalesce((select case when jsonb_typeof(c.extra::jsonb->'credit_limit') = 'number' then (c.extra::jsonb->>'credit_limit')::bigint end
                     from contacts c where c.deleted_at is null and (bp_credit_key(c.phone) = k or bp_credit_key(c.phone2) = k)
                     order by c.created_at limit 1), (cfg->>'limit')::bigint)
$$;

-- one collection: its row + the money from the receivables vault to the vault it was paid into
create or replace function bp_credit_collect(k text, nm text, amt bigint, m text, sid uuid, nt text, pid uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare ar uuid := bp_credit_ar(); c jsonb := bp_vault_cfg(); tov uuid; lbl text; at text := bp_now_local(); rsn text;
begin
  tov := bp_vault_pick(c, m, false, bp_header_device()::text, auth.uid()::text);
  select 'CP-W' || lpad((count(*) + 1)::text, 4, '0') into lbl from credit_moves where kind = 'pay' and device_code = 'W';
  rsn := 'آجل · ' || coalesce(nullif(nm, ''), k);
  if tov is not null and tov <> ar then
    perform bp_vault_move(gen_random_uuid(), ar, -amt, 'transfer', pid, lbl, rsn, at);
    perform bp_vault_move(gen_random_uuid(), tov, amt, 'transfer', pid, lbl, rsn, at);
  else
    perform bp_vault_move(gen_random_uuid(), ar, -amt, 'adjust', pid, lbl, rsn, at);
  end if;
  insert into credit_moves(id, kind, phone, name, sale_id, amount, method, vault_id, note, ref_label, device_code, created_by, created_by_name)
  values (pid, 'pay', k, nullif(nm, ''), sid, amt, m, tov, nt, lbl, 'W', auth.uid(), bp_actor_name());
  return jsonb_build_object('id', pid, 'label', lbl, 'amount', amt, 'method', m, 'vault_id', tov);
end $$;

-- the checks of a credit sale: {later {now, method, due_on, id_no}, items [{productId}], customerName, customerPhone,
-- total, approvalId}. -> {ok, after, limit} or a refusal (LATER_PIN carries the PIN actions)
create or replace function bp_credit_rules_check(cfg jsonb, k text, nm text, total bigint, lt jsonb, kinds text[], appr uuid, use_ref uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare nw bigint := coalesce((lt->>'now')::bigint, 0); st jsonb; lim bigint; after bigint; force text[] := '{}';
  due text := nullif(lt->>'due_on', ''); ex text[];
begin
  if not (cfg->>'on')::boolean then return bp_fail('LATER_OFF'); end if;
  if not bp_credit_may('cr_sell') then return bp_fail('FORBIDDEN'); end if;
  if k is null then return bp_fail('LATER_PHONE_REQUIRED'); end if;
  if nullif(trim(coalesce(nm, '')), '') is null then return bp_fail('CUSTOMER_REQUIRED'); end if;
  select array_agg(x) into ex from jsonb_array_elements_text(cfg->'exclude') x;
  if kinds && coalesce(ex, '{}') then return bp_fail('LATER_EXCLUDED'); end if;
  if nw < 0 or nw >= total then return bp_fail('LATER_NOTHING_LEFT'); end if;
  if cfg->>'now' = 'none' and nw > 0 then return bp_fail('LATER_NOW_OFF'); end if;
  if cfg->>'now' = 'req' and nw < ceil(total * (cfg->>'now_pct')::numeric / 100) then
    return bp_fail('LATER_NOW_REQUIRED', jsonb_build_object('min', ceil(total * (cfg->>'now_pct')::numeric / 100)::bigint));
  end if;
  if nw > 0 and coalesce(lt->>'method', '') not in ('cash', 'card', 'transfer') then return bp_fail('INVALID_PAYMENT'); end if;
  if due is not null and (due !~ '^\\d{4}-\\d{2}-\\d{2}$' or due < bp_today()) then return bp_fail('LATER_DUE_INVALID'); end if;
  if due is null and cfg->>'due' = 'pick' then return bp_fail('LATER_DUE_REQUIRED'); end if;
  if (cfg->>'id_req')::boolean and nullif(trim(coalesce(lt->>'id_no', '')), '') is null
     and not exists (select 1 from contacts c where c.deleted_at is null and (bp_credit_key(c.phone) = k or bp_credit_key(c.phone2) = k)
                       and coalesce(c.extra::jsonb->>'national_id', '') <> '') then
    return bp_fail('LATER_ID_REQUIRED');
  end if;
  st := bp_credit_state(k);
  lim := bp_credit_limit_of(k, cfg);
  after := (st->>'owed')::bigint + total - nw;
  if lim > 0 and after > lim then
    if cfg->>'over' = 'block' then return bp_fail('LATER_OVER_LIMIT', jsonb_build_object('after', after, 'limit', lim)); end if;
    if cfg->>'over' = 'pin' then force := array_append(force, 'credit_over'); end if;
  end if;
  if (st->>'late')::boolean then
    if cfg->>'late' = 'block' then return bp_fail('LATER_LATE', jsonb_build_object('late', st->'late_amount')); end if;
    if cfg->>'late' = 'pin' then force := array_append(force, 'credit_late'); end if;
  end if;
  if cardinality(force) > 0 and bp_role() <> 'owner' then
    if appr is null then return bp_fail('LATER_PIN', jsonb_build_object('actions', to_jsonb(force), 'after', after, 'limit', lim, 'late', st->'late_amount')); end if;
    if use_ref is null then
      if not exists (select 1 from approvals where id = appr and status = 'approved' and requested_by = auth.uid() and kind = 'repair'
                       and expires_at > now() and deleted_at is null and coalesce(details->'actions', '[]'::jsonb) @> to_jsonb(force)) then
        return bp_fail('APPROVAL_INVALID');
      end if;
    else
      perform bp_sw_rep('{}', force, appr, use_ref);
    end if;
  end if;
  return jsonb_build_object('ok', true, 'after', after, 'limit', lim, 'due', due);
end $$;

create or replace function bp_sales_credit_check(a jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare r text := bp_require(array['owner', 'staff']); kinds text[];
begin
  select coalesce(array_agg(distinct coalesce(p.kind, 'stock')), '{}') into kinds from jsonb_array_elements(case when jsonb_typeof(a->'items') = 'array' then a->'items' else '[]' end) i
    join products p on p.id = bp_uuid_or_null(i->>'productId');
  return bp_credit_rules_check(bp_credit_cfg(), bp_credit_key(a->>'customerPhone'), a->>'customerName', coalesce((a->>'total')::bigint, 0),
                               coalesce(a->'later', '{}'), kinds, bp_uuid_or_null(a->>'approvalId'), null);
end $$;

-- right after bp_sales_create: mark the sale, send its money to the receivables vault, keep its row (+ the part paid now)
create or replace function bp_sales_credit(a jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r text := bp_require(array['owner', 'staff']);
  sid uuid := bp_uuid_or_null(a->>'sale_id');
  lt jsonb := coalesce(a->'later', '{}');
  cfg jsonb := bp_credit_cfg();
  s sales; k text; money bigint; kinds text[]; chk jsonb; due text; nw bigint; ar uuid; paid jsonb; idno text := nullif(trim(coalesce(lt->>'id_no', '')), ''); cid uuid;
begin
  if sid is null then perform bp_raise('INVALID_INPUT'); end if;
  select * into s from sales where id = sid and deleted_at is null for update;
  if s.id is null or s.created_by is distinct from auth.uid() then perform bp_raise('NOT_FOUND'); end if;
  if s.card_terminal = 'credit' then return jsonb_build_object('sale_id', sid, 'repeat', true); end if;
  if s.status <> 'paid' or s.payment_method <> 'transfer' or coalesce(s.card_terminal, '') <> '' then perform bp_raise('INVALID_PAYMENT'); end if;
  if s.created_at < now() - interval '10 minutes' then perform bp_raise('INVALID_PAYMENT'); end if;
  k := bp_credit_key(s.customer_phone);
  money := greatest(0, s.total - coalesce(s.credit_applied, 0));
  select coalesce(array_agg(distinct coalesce(p.kind, 'stock')), '{}') into kinds from sale_items si join products p on p.id = si.product_id where si.sale_id = sid and si.deleted_at is null;
  chk := bp_credit_rules_check(cfg, k, s.customer_name, money, lt, kinds, bp_uuid_or_null(a->>'approvalId'), sid);
  if chk ? 'bp_error' then perform bp_raise(chk->>'bp_error'); end if;
  nw := coalesce((lt->>'now')::bigint, 0);
  due := coalesce(chk->>'due', case cfg->>'due' when 'week' then bp_add_days(bp_today(), 7) when '2w' then bp_add_days(bp_today(), 14) when 'month' then bp_add_days(bp_today(), 30) end);
  ar := bp_credit_ar();
  update sales set card_terminal = 'credit', updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = sid;
  -- bp_sale_vaults_auto sent the transfer to the shop's transfer vault when bp_sales_create committed: undo
  update sale_vaults set deleted_at = now(), updated_at = now() where sale_id = sid and deleted_at is null;
  if money > 0 then insert into sale_vaults(id, sale_id, vault_id, method, amount) values (bp_uuid5(sid::text || ':' || ar::text || ':transfer'), sid, ar, 'transfer', money)
    on conflict (id) do update set deleted_at = null, amount = excluded.amount, updated_at = now(); end if;
  insert into credit_moves(id, kind, phone, name, sale_id, amount, paid_now, method, vault_id, due_on, note, ref_label, device_code, created_by, created_by_name)
  values (bp_uuid5(sid::text || ':credit'), 'sale', k, left(s.customer_name, 80), sid, money, nw, case when nw > 0 then lt->>'method' end, ar, due,
          nullif(left(trim(coalesce(lt->>'note', '')), 500), ''), s.device_code || '-' || s.invoice_no, s.device_code, auth.uid(), bp_actor_name());
  cid := bp_contact_ensure(s.customer_name, s.customer_phone, 'client');
  if cid is not null and idno is not null then
    update contacts set extra = (coalesce(extra::jsonb, '{}') || jsonb_build_object('national_id', left(idno, 20)))::text, updated_at = greatest(now(), updated_at + interval '1 millisecond')
     where id = cid and coalesce(extra::jsonb->>'national_id', '') = '';
  end if;
  if nw > 0 then paid := bp_credit_collect(k, s.customer_name, nw, lt->>'method', sid, null, gen_random_uuid()); end if;
  perform bp_log('sale.credit', 'sale', 'sale', sid::text, s.device_code || '-' || s.invoice_no,
                 jsonb_build_object('total', money, 'now', nw, 'due_on', due), 'info');
  return jsonb_build_object('sale_id', sid, 'paid', paid,
    'later', jsonb_build_object('due_on', due, 'paid_now', nw, 'method', case when nw > 0 then lt->>'method' end, 'amount', money,
                                'left', money - nw, 'balance', (bp_credit_state(k)->>'owed')::bigint, 'phone', k));
end $$;

-- a collection: {phone, amount, method, note, sales?: [{sale_id, amount}], id?}
create or replace function bp_credit_pay(a jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare r text := bp_require(array['owner', 'staff']); k text := bp_credit_key(a->>'phone'); amt bigint := coalesce((a->>'amount')::bigint, 0);
  m text := a->>'method'; st jsonb; nm text; nt text := nullif(left(trim(coalesce(a->>'note', '')), 500), ''); pid uuid := coalesce(bp_uuid_or_null(a->>'id'), gen_random_uuid());
  x jsonb; got jsonb := '[]'; tot bigint := 0; first boolean := true;
begin
  if not bp_credit_may('cr_collect') then perform bp_raise('FORBIDDEN'); end if;
  if k is null or m not in ('cash', 'card', 'transfer') then perform bp_raise('INVALID_INPUT'); end if;
  if amt <= 0 then perform bp_raise('INVALID_AMOUNT'); end if;
  perform pg_advisory_xact_lock(hashtext('credit:' || k));
  if exists (select 1 from credit_moves where id = pid) then return jsonb_build_object('repeat', true); end if;
  st := bp_credit_state(k);
  if amt > (st->>'owed')::bigint then return bp_fail('LATER_PAY_TOO_MUCH', jsonb_build_object('owed', st->'owed')); end if;
  nm := coalesce((select c.name from contacts c where c.deleted_at is null and (bp_credit_key(c.phone) = k or bp_credit_key(c.phone2) = k) order by c.created_at limit 1),
                 (select name from credit_moves where phone = k and name is not null order by created_at desc limit 1));
  if jsonb_typeof(a->'sales') = 'array' and jsonb_array_length(a->'sales') > 0 and bp_credit_cfg()->>'alloc' = 'pick' then
    select coalesce(sum((v->>'amount')::bigint), 0) into tot from jsonb_array_elements(a->'sales') v;
    if tot <> amt then perform bp_raise('INVALID_AMOUNT'); end if;
    for x in select v from jsonb_array_elements(a->'sales') v loop
      if coalesce((x->>'amount')::bigint, 0) <= 0 or not exists (select 1 from credit_moves where kind = 'sale' and phone = k and sale_id = bp_uuid_or_null(x->>'sale_id') and deleted_at is null) then
        perform bp_raise('INVALID_AMOUNT');
      end if;
      got := got || bp_credit_collect(k, nm, (x->>'amount')::bigint, m, bp_uuid_or_null(x->>'sale_id'), nt, case when first then pid else gen_random_uuid() end);
      first := false;
    end loop;
  else
    got := jsonb_build_array(bp_credit_collect(k, nm, amt, m, null, nt, pid));
  end if;
  perform bp_log('credit.pay', 'sale', 'contact', k, coalesce(nm, k), jsonb_build_object('amount', amt, 'method', m), 'info');
  return jsonb_build_object('paid', got);
end $$;

-- a write-off (bad debt): {phone, amount, reason}
create or replace function bp_credit_writeoff(a jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare r text := bp_require(array['owner', 'staff']); k text := bp_credit_key(a->>'phone'); amt bigint := coalesce((a->>'amount')::bigint, 0);
  rsn text := nullif(left(trim(coalesce(a->>'reason', '')), 300), ''); st jsonb; nm text; id_ uuid := gen_random_uuid(); lbl text; ar uuid;
begin
  if not bp_credit_may('cr_admin') then perform bp_raise('FORBIDDEN'); end if;
  if k is null or amt <= 0 then perform bp_raise('INVALID_INPUT'); end if;
  if rsn is null then perform bp_raise('REASON_REQUIRED'); end if;
  perform pg_advisory_xact_lock(hashtext('credit:' || k));
  st := bp_credit_state(k);
  if amt > (st->>'owed')::bigint then return bp_fail('LATER_PAY_TOO_MUCH', jsonb_build_object('owed', st->'owed')); end if;
  nm := (select c.name from contacts c where c.deleted_at is null and (bp_credit_key(c.phone) = k or bp_credit_key(c.phone2) = k) order by c.created_at limit 1);
  select 'WO-W' || lpad((count(*) + 1)::text, 4, '0') into lbl from credit_moves where kind = 'writeoff' and device_code = 'W';
  ar := bp_credit_ar();
  perform bp_vault_move(gen_random_uuid(), ar, -amt, 'adjust', id_, lbl, 'ديون معدومة · ' || coalesce(nm, k) || ' · ' || rsn, bp_now_local());
  insert into credit_moves(id, kind, phone, name, amount, vault_id, note, ref_label, device_code, created_by, created_by_name)
  values (id_, 'writeoff', k, nm, amt, ar, rsn, lbl, 'W', auth.uid(), bp_actor_name());
  perform bp_log('credit.writeoff', 'sale', 'contact', k, coalesce(nm, k), jsonb_build_object('amount', amt, 'reason', rsn), 'info');
  return jsonb_build_object('label', lbl);
end $$;

-- a customer's own limit: {phone, limit (halalas, null = the shop's)}
create or replace function bp_credit_limit(a jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare r text := bp_require(array['owner', 'staff']); k text := bp_credit_key(a->>'phone'); v bigint; cid uuid; nm text; ph text;
begin
  if not bp_credit_may('cr_admin') then perform bp_raise('FORBIDDEN'); end if;
  if k is null then perform bp_raise('INVALID_INPUT'); end if;
  v := case when jsonb_typeof(a->'limit') = 'number' then (a->>'limit')::bigint end;
  if v is not null and (v < 0 or v > 100000000) then perform bp_raise('INVALID_NUMBER'); end if;
  select id into cid from contacts c where c.deleted_at is null and (bp_credit_key(c.phone) = k or bp_credit_key(c.phone2) = k) order by c.created_at limit 1;
  if cid is null then
    select cm.name, s.customer_phone into nm, ph from credit_moves cm left join sales s on s.id = cm.sale_id where cm.phone = k and cm.kind = 'sale' order by cm.created_at limit 1;
    cid := bp_contact_ensure(coalesce(nm, k), coalesce(ph, a->>'phone'), 'client');
    if cid is null then perform bp_raise('NOT_FOUND'); end if;
  end if;
  update contacts set extra = (case when v is null then coalesce(extra::jsonb, '{}') - 'credit_limit' else coalesce(extra::jsonb, '{}') || jsonb_build_object('credit_limit', v) end)::text,
         updated_at = greatest(now(), updated_at + interval '1 millisecond') where id = cid;
  perform bp_log('credit.limit', 'edit', 'contact', cid::text, k, jsonb_build_object('limit', v), 'info');
  return jsonb_build_object('ok', true);
end $$;

-- the rows the screens make the accounts from: {phone?} or {sale_id?}; none = every customer (cr_view)
create or replace function bp_credit_rows(a jsonb) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r text := bp_require(array['owner', 'staff']); k text := bp_credit_key(a->>'phone'); sid uuid := bp_uuid_or_null(a->>'sale_id');
begin
  if sid is not null then
    select phone into k from credit_moves where kind = 'sale' and sale_id = sid and deleted_at is null;
    if k is null then return jsonb_build_object('sales', '[]'::jsonb, 'moves', '[]'::jsonb, 'contacts', '[]'::jsonb, 'today', bp_today()); end if;
  elsif k is null then
    if not bp_credit_may('cr_view') then perform bp_raise('FORBIDDEN'); end if;
  elsif not (bp_credit_may('cr_view') or bp_credit_may('cr_sell') or bp_credit_may('cr_collect')) then perform bp_raise('FORBIDDEN');
  end if;
  return jsonb_build_object(
    'today', bp_today(),
    'sales', coalesce((select jsonb_agg(jsonb_build_object('id', cm.id, 'kind', cm.kind, 'phone', cm.phone, 'name', cm.name, 'sale_id', cm.sale_id, 'amount', cm.amount,
               'paid_now', cm.paid_now, 'method', cm.method, 'due_on', cm.due_on, 'note', cm.note, 'ref_label', cm.ref_label, 'created_at', cm.created_at,
               'label', s.device_code || '-' || s.invoice_no, 'status', s.status, 'raw_phone', s.customer_phone, 'void', s.status = 'void',
               'void_at', case when s.status = 'void' then s.updated_at end, 'refunded', bp_credit_refunded(cm.sale_id),
               'refunded_at', (select max(x.issued_at) from adjustments x where x.sale_id = cm.sale_id and x.deleted_at is null and x.method = 'transfer'))
               order by cm.created_at)
             from credit_moves cm join sales s on s.id = cm.sale_id
            where cm.kind = 'sale' and cm.deleted_at is null and s.deleted_at is null and (k is null or cm.phone = k)), '[]'),
    'moves', coalesce((select jsonb_agg(to_jsonb(cm) - 'sync_xid' order by cm.created_at) from credit_moves cm
            where cm.kind in ('pay', 'writeoff') and cm.deleted_at is null and (k is null or cm.phone = k)), '[]'),
    'contacts', coalesce((select jsonb_agg(jsonb_build_object('key', x.key, 'id', c.id, 'name', c.name, 'phone', c.phone, 'extra', coalesce(c.extra::jsonb, '{}')))
             from (select distinct phone key from credit_moves where deleted_at is null and (k is null or phone = k)) x
             cross join lateral (select * from contacts c where c.deleted_at is null and (bp_credit_key(c.phone) = x.key or bp_credit_key(c.phone2) = x.key) order by c.created_at limit 1) c), '[]'));
end $$;

-- ============================================================================ retry safety: bp_once (0149) runs the three money calls too
do $$ declare d text;
begin
  d := pg_get_functiondef('bp_once(jsonb)'::regprocedure);
  if position('bp_sales_credit' in d) = 0 then
    d := replace(d, 'when ''bp_sales_recharge'' then res := bp_sales_recharge(p);', 'when ''bp_sales_recharge'' then res := bp_sales_recharge(p);
    when ''bp_sales_credit'' then res := bp_sales_credit(p);
    when ''bp_credit_pay'' then res := bp_credit_pay(p);
    when ''bp_credit_writeoff'' then res := bp_credit_writeoff(p);');
    if position('bp_sales_credit' in d) = 0 then raise exception 'bp_once: the list was not found'; end if;
    execute d;
  end if;
end $$;

-- ============================================================================ grants
do $$ declare f text; begin
  foreach f in array array['bp_sales_credit_check(jsonb)', 'bp_sales_credit(jsonb)', 'bp_credit_pay(jsonb)', 'bp_credit_writeoff(jsonb)',
                           'bp_credit_limit(jsonb)', 'bp_credit_rows(jsonb)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  -- inside only (they move money / read without a permission check)
  foreach f in array array['bp_credit_cfg()', 'bp_credit_ar()', 'bp_credit_state(text)', 'bp_credit_refunded(uuid)', 'bp_credit_limit_of(text,jsonb)',
                           'bp_credit_collect(text,text,bigint,text,uuid,text,uuid)', 'bp_credit_rules_check(jsonb,text,text,bigint,jsonb,text[],uuid,uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $$;

-- ============================================================================ Alt+6 picks «آجل», so the cloud refuses it as a custom shortcut too
-- >>> GENERATED by scripts/gen-shortcuts-sql.mjs from shared/shortcuts.mjs (do not edit by hand)
create or replace function bp_shortcut_defaults() returns jsonb language sql immutable set search_path = public as $$
  select '{"help":{"combo":"F1","scope":"global"},"shortcuts":{"combo":"?","scope":"global"},"search":{"combo":"Ctrl+K","scope":"global"},"switchUser":{"combo":"Ctrl+Shift+L","scope":"global"},"close":{"combo":"Esc","scope":"global"},"clockIn":{"combo":"Ctrl+Shift+I","scope":"global"},"clockOut":{"combo":"Ctrl+Shift+O","scope":"global"},"newPurchase":{"combo":"Ctrl+Shift+P","scope":"global"},"newExpense":{"combo":"Ctrl+Shift+E","scope":"global"},"newInvoice":{"combo":"F7","scope":"pos"},"productSearch":{"combo":"F2","scope":"pos"},"customer":{"combo":"F3","scope":"pos"},"discount":{"combo":"F4","scope":"pos"},"holdInvoice":{"combo":"F8","scope":"pos"},"quickReturn":{"combo":"F6","scope":"pos"},"checkout":{"combo":"F9","scope":"pos"},"cardPay":{"combo":"F10","scope":"pos"},"printLast":{"combo":"F12","scope":"pos"},"sendWhatsapp":{"combo":"Alt+W","scope":"pos"},"clearItems":{"combo":"Ctrl+Delete","scope":"pos"},"clearInvoice":{"combo":"Alt+Delete","scope":"pos"},"removeLast":{"combo":"Ctrl+Backspace","scope":"pos"},"undoClear":{"combo":"Alt+Z","scope":"pos"},"signOutAll":{"combo":"Ctrl+Shift+Q","scope":"global"},"priceMode":{"combo":"Alt+J","scope":"pos"},"bookRepair":{"combo":"Ctrl+Shift+B","scope":"global"}}'::jsonb
$$;
create or replace function bp_shortcut_fixed() returns text[] language sql immutable set search_path = public as $$
  select array['Alt','Ctrl+F1','Ctrl+Shift+A','Ctrl+S','Ctrl+Shift+S','Alt+1','Alt+2','Alt+3','Alt+4','Alt+5','Alt+6','Ctrl+Enter','Ctrl+1','Ctrl+2','Ctrl+3','Ctrl+4','Ctrl+5','Ctrl+6','Ctrl+7','Ctrl+8','Ctrl+9','Alt+Y','Alt+N','Alt+P','Ctrl+Tab','Ctrl+Shift+Tab','Alt+PageDown','Alt+PageUp','Ctrl+F4','Ctrl+Shift+K']::text[]
$$;
create or replace function bp_shortcut_reserved() returns text[] language sql immutable set search_path = public as $$
  select array['Ctrl+C','Ctrl+V','Ctrl+X','Ctrl+Z','Ctrl+Y','Ctrl+A','Ctrl+P','Ctrl+R','F5','F11','Alt+F4','Ctrl+W','Tab','Enter','Ctrl+Shift+W','Ctrl+Shift+Z']::text[]
$$;
-- <<< GENERATED
`;export{e as default};
