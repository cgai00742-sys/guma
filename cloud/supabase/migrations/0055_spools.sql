-- Guma: a log of opened spools (CG, 10 Dec 2026). Twin of the desktop's
-- 0052 -- see it for the reasons.
create table if not exists spools (
  id          uuid primary key default gen_random_uuid(),
  shop_id     uuid not null references shops on delete cascade,
  number      integer not null check (number > 0),
  material_id uuid not null references materials,
  opened_on   date not null default current_date,
  emptied_on  date,
  note        text,
  photo       text,
  created_at  timestamptz not null default now(),
  unique (shop_id, number)
);
create index if not exists idx_spools_material on spools (material_id, opened_on);
alter table spools enable row level security;
create policy spools_shop_all on spools for all
  using (shop_id = current_shop_id()) with check (shop_id = current_shop_id());
