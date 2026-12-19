-- Guma: families and shared colors on the Shelf (CG, 19 Dec 2026: "we have
-- a series section then straight to items, we need another sub-category
-- before items ... multiple sizes of Maui in multiple colors, I'd like to see
-- them under one list" and "a better way for the shelf to identify different
-- colors of pieces and update them more easily").
--
-- Series > family (Maui) > product (one size or version, keeps its price and
-- cost) > batches, each in one color. A family is what you SELL; a series
-- holds what you MAKE, so a family sits in a series but is not one.
--
-- Colors are one shared list, the way Shopify keeps color entries: a name,
-- a swatch, and the fixed color Etsy files it under (Etsy's "Primary color"
-- only takes its own names). Renaming a color renames it everywhere.

create table shop_colors (
  id          text primary key,
  shop_id     text not null references shops on delete cascade,
  name        text not null,
  -- '#2f7fd6'. Null: no swatch picked yet.
  hex         text,
  -- One of Etsy's own color names (Blue, Green, ...), or null.
  etsy_color  text,
  sort        real not null default 0,
  archived    integer not null default 0,
  created_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create unique index idx_shop_colors_name on shop_colors (shop_id, lower(name));

create table product_families (
  id          text primary key,
  shop_id     text not null references shops on delete cascade,
  name        text not null,
  series_id   text references series on delete set null,
  sort        real not null default 0,
  archived    integer not null default 0,
  created_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create index idx_product_families_shop on product_families (shop_id, archived, name);

alter table products add column family_id text references product_families on delete set null;
-- '1:465k'. Its own field so the Shelf can sort by it and a name can be
-- built from it the same way every time.
alter table products add column scale text;
alter table batches add column color_id text references shop_colors on delete set null;
alter table product_line_members add column color_id text references shop_colors on delete set null;
alter table product_lines add column family_id text references product_families on delete set null;

-- Every typed "Color / version" label becomes a color in the list, once per
-- shop whatever its spelling of case, with Etsy's name and a swatch when the
-- word is one of Etsy's colors.
insert into shop_colors (id, shop_id, name, hex, etsy_color)
select lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
       shop_id, name,
       case lower(name)
         when 'beige' then '#d8c3a5' when 'black' then '#1b1b1b' when 'blue' then '#2f7fd6'
         when 'bronze' then '#9c6b30' when 'brown' then '#7a4b2a' when 'clear' then '#e8f1f5'
         when 'copper' then '#b87333' when 'gold' then '#d4af37' when 'gray' then '#8a8f98'
         when 'grey' then '#8a8f98' when 'green' then '#3fa66a' when 'orange' then '#f28c28'
         when 'pink' then '#f29ab8' when 'purple' then '#7d5ba6' when 'red' then '#d64545'
         when 'rose gold' then '#d9a09a' when 'silver' then '#c0c4c8' when 'white' then '#f5f5f2'
         when 'yellow' then '#f2d03b' else null end,
       case lower(name)
         when 'beige' then 'Beige' when 'black' then 'Black' when 'blue' then 'Blue'
         when 'bronze' then 'Bronze' when 'brown' then 'Brown' when 'clear' then 'Clear'
         when 'copper' then 'Copper' when 'gold' then 'Gold' when 'gray' then 'Gray'
         when 'grey' then 'Gray' when 'green' then 'Green' when 'orange' then 'Orange'
         when 'pink' then 'Pink' when 'purple' then 'Purple' when 'red' then 'Red'
         when 'rose gold' then 'Rose gold' when 'silver' then 'Silver' when 'white' then 'White'
         when 'yellow' then 'Yellow' else null end
  from (select shop_id, min(trim(label)) as name from batches
         where label is not null and trim(label) <> ''
         group by shop_id, lower(trim(label)));

update batches set color_id = (
  select c.id from shop_colors c where c.shop_id = batches.shop_id and lower(c.name) = lower(trim(batches.label))
) where label is not null and trim(label) <> '';
update batches set label = null where color_id is not null;

update product_line_members set color_id = (
  select c.id from shop_colors c where c.shop_id = product_line_members.shop_id and lower(c.name) = lower(trim(product_line_members.batch_label))
) where batch_label is not null and trim(batch_label) <> '';
