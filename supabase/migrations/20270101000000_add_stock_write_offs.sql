-- Stock write-offs: the stock_write_offs history table and write_off_lot().
-- Safe to run again. Changes no existing table, data or permission.

begin;

-- A rollback keeps the history under another name: bring that table back.
do $$
begin
  if to_regclass('public.stock_write_offs') is null
     and to_regclass('public.stock_write_offs_removed') is not null then
    alter table public.stock_write_offs_removed rename to stock_write_offs;
  end if;
end
$$;

create table if not exists public.stock_write_offs (
  -- Made by the app for one attempt; sending the same id again deducts nothing.
  id               uuid        primary key,
  -- No foreign key: history must outlive a deleted lot.
  lot_id           uuid        not null,
  product_id       uuid        references public.products(id) on delete set null,
  -- Copied at write-off time, so reports survive renames and deletions.
  product_name     text        not null,
  location_id      uuid,
  location_name    text,
  zone_name        text,
  tier             integer,
  expiry_date      date,
  discount_percent numeric(5,2),
  unit             text        not null check (unit in ('box', 'item')),
  quantity         integer     not null check (quantity > 0),
  quantity_before  integer     not null check (quantity_before >= quantity),
  reason           text        not null check (reason in ('expired', 'damaged', 'lost', 'other')),
  created_by       uuid        references auth.users(id) on delete set null,
  created_by_name  text,
  created_at       timestamptz not null default now()
);

create index if not exists idx_stock_write_offs_created_at on public.stock_write_offs (created_at);
create index if not exists idx_stock_write_offs_product_id on public.stock_write_offs (product_id);

alter table public.stock_write_offs enable row level security;

-- Supabase grants everything on new tables: take it back and allow reads only.
-- Nobody inserts, updates or deletes directly; only write_off_lot() writes.
revoke all on public.stock_write_offs from public, anon, authenticated;
grant select on public.stock_write_offs to authenticated;

drop policy if exists stock_write_offs_select_authenticated on public.stock_write_offs;
create policy stock_write_offs_select_authenticated on public.stock_write_offs
  for select to authenticated using (true);

-- Deducts the lot and records it in ONE transaction.
-- search_path needs public: the lot audit trigger names tables without "public.".
create or replace function public.write_off_lot(
  p_request_id        uuid,
  p_lot_id            uuid,
  p_quantity          integer,
  p_reason            text,
  p_expected_quantity integer,  -- quantity the user sees
  p_expected_zone_id  uuid      -- zone the user sees
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_lot       public.inventory_entries%rowtype;
  v_previous  public.stock_write_offs%rowtype;
  v_has_lot   boolean;
  v_product   text;
  v_zone      text;
  v_location  uuid;
  v_loc_name  text;
  v_loc_type  text;
begin
  if not public.is_current_user_at_least_staff() then
    raise exception 'permission denied: staff required' using errcode = '42501';
  end if;

  if p_request_id is null or p_lot_id is null
     or p_quantity is null or p_quantity <= 0
     or p_expected_quantity is null
     or p_reason is null or p_reason not in ('expired', 'damaged', 'lost', 'other') then
    raise exception 'invalid write-off arguments' using errcode = '22023';
  end if;

  -- Lock the lot row: a second device waits for the first to finish.
  select * into v_lot from public.inventory_entries where id = p_lot_id for update;
  v_has_lot := found;

  -- Checked AFTER the lock, so a second attempt sees the first.
  select * into v_previous from public.stock_write_offs where id = p_request_id;
  if found then
    if v_previous.lot_id <> p_lot_id
       or v_previous.quantity <> p_quantity
       or v_previous.reason <> p_reason then
      raise exception 'request id already used for another write-off' using errcode = '22023';
    end if;
    return jsonb_build_object('status', 'duplicate', 'quantity', v_lot.quantity_boxes);
  end if;

  if not v_has_lot then
    return jsonb_build_object('status', 'gone', 'quantity', null);
  end if;

  -- The lot changed since the user saw it: deduct nothing, let them look again.
  if v_lot.quantity_boxes <> p_expected_quantity
     or v_lot.zone_id is distinct from p_expected_zone_id then
    return jsonb_build_object('status', 'conflict', 'quantity', v_lot.quantity_boxes);
  end if;

  if p_quantity > v_lot.quantity_boxes then
    return jsonb_build_object('status', 'not_enough', 'quantity', v_lot.quantity_boxes);
  end if;

  select name into v_product from public.products where id = v_lot.product_id;
  select z.name, l.id, l.name, l.type
    into v_zone, v_location, v_loc_name, v_loc_type
    from public.zones z
    left join public.locations l on l.id = z.location_id
    where z.id = v_lot.zone_id;

  update public.inventory_entries
    set quantity_boxes = quantity_boxes - p_quantity
    where id = p_lot_id;

  insert into public.stock_write_offs (
    id, lot_id, product_id, product_name, location_id, location_name, zone_name, tier,
    expiry_date, discount_percent, unit, quantity, quantity_before, reason,
    created_by, created_by_name
  ) values (
    p_request_id, p_lot_id, v_lot.product_id, coalesce(v_product, '?'),
    v_location, v_loc_name, v_zone, v_lot.tier,
    v_lot.expiry_date, v_lot.discount_percent,
    case when v_loc_type = 'market' then 'item' else 'box' end,
    p_quantity, v_lot.quantity_boxes, p_reason,
    auth.uid(), nullif(split_part(auth.jwt() ->> 'email', '@', 1), '')
  );

  return jsonb_build_object('status', 'saved', 'quantity', v_lot.quantity_boxes - p_quantity);
end;
$$;

revoke all on function public.write_off_lot(uuid, uuid, integer, text, integer, uuid) from public, anon;
grant execute on function public.write_off_lot(uuid, uuid, integer, text, integer, uuid) to authenticated;

-- Tell the Data API to reload the schema.
notify pgrst, 'reload schema';

commit;
