-- Guma: one Etsy listing sells a product line (CG, 19 Dec 2026). One line
-- per island -- "Maui – hang + magnet" -- so each island's listing keeps its
-- own title and tags in Etsy search; the buyer picks Color and Size.
--
-- A line carries the listing: its words, profiles, photos and Etsy id. Its
-- members are Shelf products, each standing for one choice (Forest green /
-- 1:465k). Price stays on the product, so each size can have its own. A
-- member may also name a batch label (0054), so a colour that is only a
-- label on the Shelf -- Maui's Blue and Green batches -- has its own stock
-- without splitting the product.
create table product_lines (
  id                       text primary key,
  shop_id                  text not null references shops on delete cascade,
  name                     text not null,
  -- The scale when every choice shares one; with a Size variation each
  -- member's Size value says it instead.
  scale                    text,
  format                   text,
  series_id                text references series on delete set null,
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
  etsy_last_synced_at      text,
  -- What Guma last sent to (or adopted from) the listing's inventory, so a
  -- change made on Etsy itself is noticed rather than overwritten.
  etsy_inventory_seen      text,
  axis1_name               text not null default 'Color',
  axis2_name               text default 'Size',
  -- Which Etsy property each variation is: 200 is Etsy's own Primary
  -- color (it feeds the colour filter in Etsy search), 52047899002
  -- Secondary color, 513/514/516 a custom variation named as above.
  axis1_property_id        integer not null default 513,
  axis2_property_id        integer not null default 514,
  -- Etsy links photos to the options of ONE variation only: 1 or 2.
  photo_axis               integer check (photo_axis in (1, 2)),
  archived                 integer not null default 0,
  created_at               text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at               text
);
create unique index idx_product_lines_listing on product_lines (etsy_listing_id) where etsy_listing_id is not null;

create table product_line_members (
  id           text primary key,
  shop_id      text not null references shops on delete cascade,
  line_id      text not null references product_lines on delete cascade,
  product_id   text not null references products on delete cascade,
  -- Stock from only the batches with this label; null = the whole product.
  batch_label  text,
  axis1_value  text not null,
  axis2_value  text,
  sku          text not null,
  -- A path from the line's photos, shown when a buyer picks this option.
  photo_path   text,
  created_at   text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create unique index idx_line_members_choice on product_line_members (line_id, axis1_value, coalesce(axis2_value, ''));
create unique index idx_line_members_sku on product_line_members (shop_id, sku);

create table product_line_media (
  id            text primary key,
  shop_id       text not null references shops on delete cascade,
  line_id       text not null references product_lines on delete cascade,
  kind          text not null check (kind in ('photo', 'video', 'handout')),
  path          text not null,
  sort          real not null default 0,
  -- Set once the file is on the listing, so it is never uploaded twice.
  etsy_image_id text,
  created_at    text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create index idx_line_media_line on product_line_media (line_id, kind, sort);

create table product_line_events (
  id         text primary key,
  shop_id    text not null references shops on delete cascade,
  line_id    text not null references product_lines on delete cascade,
  at         text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  tool       text not null,
  listing_id text,
  result     text not null,
  detail     text
);
create index idx_line_events_line on product_line_events (line_id, at);
