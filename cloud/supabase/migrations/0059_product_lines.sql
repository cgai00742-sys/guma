-- Hosted twin of desktop 0056_product_lines.sql: one Etsy listing sells a
-- product line; members are Shelf products (optionally one batch label).
create table if not exists product_lines (
  id                       uuid primary key default gen_random_uuid(),
  shop_id                  uuid not null references shops on delete cascade,
  name                     text not null,
  scale                    text,
  format                   text,
  series_id                uuid references series on delete set null,
  listing_title            text,
  description_md           text,
  tags                     text not null default '[]',
  when_made                text,
  etsy_taxonomy_id         text,
  etsy_shipping_profile_id text,
  etsy_readiness_state_id  text,
  etsy_return_policy_id    text,
  etsy_listing_id          text,
  etsy_state               text not null default 'none',
  etsy_last_synced_at      timestamptz,
  etsy_inventory_seen      text,
  axis1_name               text not null default 'Color',
  axis2_name               text default 'Size',
  axis1_property_id        bigint not null default 513,
  axis2_property_id        bigint not null default 514,
  photo_axis               integer check (photo_axis in (1, 2)),
  archived                 boolean not null default false,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz
);
create unique index if not exists idx_product_lines_listing on product_lines (etsy_listing_id) where etsy_listing_id is not null;
alter table product_lines enable row level security;
create policy product_lines_shop_all on product_lines for all
  using (shop_id = current_shop_id()) with check (shop_id = current_shop_id());

create table if not exists product_line_members (
  id           uuid primary key default gen_random_uuid(),
  shop_id      uuid not null references shops on delete cascade,
  line_id      uuid not null references product_lines on delete cascade,
  product_id   uuid not null references products on delete cascade,
  batch_label  text,
  axis1_value  text not null,
  axis2_value  text,
  sku          text not null,
  photo_path   text,
  created_at   timestamptz not null default now()
);
create unique index if not exists idx_line_members_choice on product_line_members (line_id, axis1_value, coalesce(axis2_value, ''));
create unique index if not exists idx_line_members_sku on product_line_members (shop_id, sku);
alter table product_line_members enable row level security;
create policy product_line_members_shop_all on product_line_members for all
  using (shop_id = current_shop_id()) with check (shop_id = current_shop_id());

create table if not exists product_line_media (
  id            uuid primary key default gen_random_uuid(),
  shop_id       uuid not null references shops on delete cascade,
  line_id       uuid not null references product_lines on delete cascade,
  kind          text not null check (kind in ('photo', 'video', 'handout')),
  path          text not null,
  sort          numeric not null default 0,
  etsy_image_id text,
  created_at    timestamptz not null default now()
);
create index if not exists idx_line_media_line on product_line_media (line_id, kind, sort);
alter table product_line_media enable row level security;
create policy product_line_media_shop_all on product_line_media for all
  using (shop_id = current_shop_id()) with check (shop_id = current_shop_id());

create table if not exists product_line_events (
  id         uuid primary key default gen_random_uuid(),
  shop_id    uuid not null references shops on delete cascade,
  line_id    uuid not null references product_lines on delete cascade,
  at         timestamptz not null default now(),
  tool       text not null,
  listing_id text,
  result     text not null,
  detail     text
);
create index if not exists idx_line_events_line on product_line_events (line_id, at);
alter table product_line_events enable row level security;
create policy product_line_events_shop_all on product_line_events for all
  using (shop_id = current_shop_id()) with check (shop_id = current_shop_id());
