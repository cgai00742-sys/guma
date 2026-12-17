-- Guma: Shelf products become Etsy listings (CG, 17 Dec 2026: "Claude can
-- create Etsy draft listings for my shop from Guma's data. I review and
-- publish every listing myself.").
--
-- A listing is a Shelf product with more said about it, not a second
-- catalog: the products table (0014) already holds the things the shop sells,
-- with their pictures and stock. Two catalogs would be two answers to "what
-- do we sell" and two stock counts that drift. So:
--
--   * stock is NOT a column here. The Shelf already knows units left
--     (batches minus sales). Only a made-to-order product, which has no
--     stock, carries a quantity of its own (listing_quantity).
--   * the source job is design_job_id, which products already has.
--   * fees are not here either. They live on the "Etsy" sales channel
--     (0014 channels), where recorded sales already read them.
--
-- Nothing secret is stored in this database. The Etsy keystring, shared
-- secret and tokens live in the macOS Keychain; etsy_connection keeps only
-- what is safe to read: which shop, which user, when the token runs out.

alter table products add column listing_title text;
alter table products add column series_id text references series on delete set null;
alter table products add column material_id text references materials on delete set null;
alter table products add column printer_id text references printers on delete set null;
alter table products add column grams_per_unit real;
alter table products add column print_hours_per_unit real;
alter table products add column finishing_hours_per_unit real;
alter table products add column size_l_mm real;
alter table products add column size_w_mm real;
alter table products add column size_h_mm real;
alter table products add column weight_packed_g real;
-- The price the listing asks, and the engine's working for it (JSON), so
-- the number can always be traced to the lines that made it.
alter table products add column price real;
alter table products add column price_basis text;
-- What postage this product's price carries. Null: the shop default
-- (listing_texts.default_shipping_cost).
alter table products add column shipping_cost real;
alter table products add column made_to_order integer not null default 0;
alter table products add column listing_quantity integer;
alter table products add column processing_days integer;
alter table products add column description_md text;
-- JSON array of strings. Etsy allows 13.
alter table products add column tags text not null default '[]';
-- What decides which required text blocks the description must carry.
alter table products add column has_magnets integer not null default 0;
alter table products add column uses_copernicus integer not null default 0;
alter table products add column when_made text;
alter table products add column etsy_taxonomy_id text;
alter table products add column etsy_shipping_profile_id text;
alter table products add column etsy_readiness_state_id text;
alter table products add column etsy_return_policy_id text;
alter table products add column etsy_listing_id text;
alter table products add column etsy_state text not null default 'none';
alter table products add column etsy_last_synced_at text;
alter table products add column listing_status text not null default 'draft';
-- The person's "Approve for publishing", and a fingerprint of what they
-- approved. Change the listing afterwards and the fingerprint no longer
-- matches, so the approval no longer counts.
alter table products add column publish_approved_at text;
alter table products add column publish_approved_hash text;
alter table products add column updated_at text;
create unique index idx_products_etsy_listing on products (etsy_listing_id)
  where etsy_listing_id is not null;

-- Files on this computer that go to Etsy, in order. Photos first is the
-- hero. Paths, not copies: the shop's own folders stay the source.
create table product_media (
  id         text primary key,
  shop_id    text not null references shops on delete cascade,
  product_id text not null references products on delete cascade,
  kind       text not null check (kind in ('photo', 'video', 'handout')),
  path       text not null,
  sort       real not null default 0,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create index idx_product_media_product on product_media (product_id, kind, sort);

-- What was done to a product's Etsy listing, and by what: one line per
-- Etsy call, so the person can see what Claude did.
create table product_events (
  id         text primary key,
  shop_id    text not null references shops on delete cascade,
  product_id text not null references products on delete cascade,
  at         text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  tool       text not null,
  listing_id text,
  result     text not null,
  detail     text
);
create index idx_product_events_product on product_events (product_id, at);

-- The connected Etsy shop, and what was read from it. No secrets.
create table etsy_connection (
  shop_id           text primary key references shops on delete cascade,
  etsy_user_id      text,
  etsy_shop_id      text,
  etsy_shop_name    text,
  token_expires_at  text,
  refresh_expires_at text,
  connected_at      text,
  -- JSON lists, as Etsy returned them, trimmed to what a listing needs.
  shipping_profiles text not null default '[]',
  readiness_states  text not null default '[]',
  return_policies   text not null default '[]',
  synced_at         text
);

-- Etsy's seller taxonomy, flattened, for searching by keyword.
create table etsy_taxonomy (
  shop_id     text not null references shops on delete cascade,
  taxonomy_id text not null,
  parent_id   text,
  name        text not null,
  path        text not null,
  level       integer not null default 0,
  fetched_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  primary key (shop_id, taxonomy_id)
);

-- The words every listing must carry, and the limits media is checked
-- against. Editable settings, not code: a row holds only what the shop
-- changed, and anything left null reads the default in src/lib/listing.ts.
create table listing_texts (
  shop_id               text primary key references shops on delete cascade,
  credits_all           text,
  pacioos_ack           text,
  copernicus_attribution text,
  copernicus_notice     text,
  ai_disclosure         text,
  magnet_warning        text,
  not_navigation        text,
  photo_min_long_px     integer,
  photo_max_count       integer,
  video_min_seconds     real,
  video_max_seconds     real,
  video_max_mb          real,
  video_max_count       integer,
  default_shipping_cost real,
  -- Which sales channel's fees a listing is priced against. Null: the
  -- channel named "Etsy".
  etsy_channel_id       text references channels on delete set null,
  updated_at            text
);
