-- Guma: Shelf products become Etsy listings (CG, 17 Dec 2026). Twin of the
-- desktop's 0053 -- see it for the reasons. The Etsy calls themselves are
-- desktop-only (Keychain, files on disk); these are the columns, so the
-- web build reads the same shop.
alter table products
  add column if not exists listing_title text,
  add column if not exists series_id uuid references series on delete set null,
  add column if not exists material_id uuid references materials on delete set null,
  add column if not exists printer_id uuid references printers on delete set null,
  add column if not exists grams_per_unit numeric,
  add column if not exists print_hours_per_unit numeric,
  add column if not exists finishing_hours_per_unit numeric,
  add column if not exists size_l_mm numeric,
  add column if not exists size_w_mm numeric,
  add column if not exists size_h_mm numeric,
  add column if not exists weight_packed_g numeric,
  add column if not exists price numeric(12,2),
  add column if not exists price_basis text,
  add column if not exists shipping_cost numeric(12,2),
  add column if not exists made_to_order boolean not null default false,
  add column if not exists listing_quantity integer,
  add column if not exists processing_days integer,
  add column if not exists description_md text,
  add column if not exists tags text not null default '[]',
  add column if not exists has_magnets boolean not null default false,
  add column if not exists uses_copernicus boolean not null default false,
  add column if not exists when_made text,
  add column if not exists etsy_taxonomy_id text,
  add column if not exists etsy_shipping_profile_id text,
  add column if not exists etsy_readiness_state_id text,
  add column if not exists etsy_return_policy_id text,
  add column if not exists etsy_listing_id text,
  add column if not exists etsy_state text not null default 'none',
  add column if not exists etsy_last_synced_at timestamptz,
  add column if not exists listing_status text not null default 'draft',
  add column if not exists publish_approved_at timestamptz,
  add column if not exists publish_approved_hash text,
  add column if not exists updated_at timestamptz;
create unique index if not exists idx_products_etsy_listing on products (etsy_listing_id)
  where etsy_listing_id is not null;

create table if not exists product_media (
  id         uuid primary key default gen_random_uuid(),
  shop_id    uuid not null references shops on delete cascade,
  product_id uuid not null references products on delete cascade,
  kind       text not null check (kind in ('photo', 'video', 'handout')),
  path       text not null,
  sort       numeric not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists idx_product_media_product on product_media (product_id, kind, sort);
alter table product_media enable row level security;
create policy product_media_shop_all on product_media for all
  using (shop_id = current_shop_id()) with check (shop_id = current_shop_id());

create table if not exists product_events (
  id         uuid primary key default gen_random_uuid(),
  shop_id    uuid not null references shops on delete cascade,
  product_id uuid not null references products on delete cascade,
  at         timestamptz not null default now(),
  tool       text not null,
  listing_id text,
  result     text not null,
  detail     text
);
create index if not exists idx_product_events_product on product_events (product_id, at);
alter table product_events enable row level security;
create policy product_events_shop_all on product_events for all
  using (shop_id = current_shop_id()) with check (shop_id = current_shop_id());

create table if not exists etsy_connection (
  shop_id            uuid primary key references shops on delete cascade,
  etsy_user_id       text,
  etsy_shop_id       text,
  etsy_shop_name     text,
  token_expires_at   timestamptz,
  refresh_expires_at timestamptz,
  connected_at       timestamptz,
  shipping_profiles  text not null default '[]',
  readiness_states   text not null default '[]',
  return_policies    text not null default '[]',
  synced_at          timestamptz
);
alter table etsy_connection enable row level security;
create policy etsy_connection_shop_all on etsy_connection for all
  using (shop_id = current_shop_id()) with check (shop_id = current_shop_id());

create table if not exists etsy_taxonomy (
  shop_id     uuid not null references shops on delete cascade,
  taxonomy_id text not null,
  parent_id   text,
  name        text not null,
  path        text not null,
  level       integer not null default 0,
  fetched_at  timestamptz not null default now(),
  primary key (shop_id, taxonomy_id)
);
alter table etsy_taxonomy enable row level security;
create policy etsy_taxonomy_shop_all on etsy_taxonomy for all
  using (shop_id = current_shop_id()) with check (shop_id = current_shop_id());

create table if not exists listing_texts (
  shop_id                uuid primary key references shops on delete cascade,
  credits_all            text,
  pacioos_ack            text,
  copernicus_attribution text,
  copernicus_notice      text,
  ai_disclosure          text,
  magnet_warning         text,
  not_navigation         text,
  photo_min_long_px      integer,
  photo_max_count        integer,
  video_min_seconds      numeric,
  video_max_seconds      numeric,
  video_max_mb           numeric,
  video_max_count        integer,
  default_shipping_cost  numeric(12,2),
  etsy_channel_id        uuid references channels on delete set null,
  updated_at             timestamptz
);
alter table listing_texts enable row level security;
create policy listing_texts_shop_all on listing_texts for all
  using (shop_id = current_shop_id()) with check (shop_id = current_shop_id());
