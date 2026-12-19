-- Hosted twin of desktop 0057_families_colors.sql: Series > family >
-- product > batches in one shared color. Typed batch labels become colors.
create table if not exists shop_colors (
  id          uuid primary key default gen_random_uuid(),
  shop_id     uuid not null references shops on delete cascade,
  name        text not null,
  hex         text,
  etsy_color  text,
  sort        numeric not null default 0,
  archived    boolean not null default false,
  created_at  timestamptz not null default now()
);
create unique index if not exists idx_shop_colors_name on shop_colors (shop_id, lower(name));
alter table shop_colors enable row level security;
create policy shop_colors_shop_all on shop_colors for all
  using (shop_id = current_shop_id()) with check (shop_id = current_shop_id());

create table if not exists product_families (
  id          uuid primary key default gen_random_uuid(),
  shop_id     uuid not null references shops on delete cascade,
  name        text not null,
  series_id   uuid references series on delete set null,
  sort        numeric not null default 0,
  archived    boolean not null default false,
  created_at  timestamptz not null default now()
);
create index if not exists idx_product_families_shop on product_families (shop_id, archived, name);
alter table product_families enable row level security;
create policy product_families_shop_all on product_families for all
  using (shop_id = current_shop_id()) with check (shop_id = current_shop_id());

alter table products add column if not exists family_id uuid references product_families on delete set null;
alter table products add column if not exists scale text;
alter table batches add column if not exists color_id uuid references shop_colors on delete set null;
alter table product_line_members add column if not exists color_id uuid references shop_colors on delete set null;
alter table product_lines add column if not exists family_id uuid references product_families on delete set null;

insert into shop_colors (shop_id, name, hex, etsy_color)
select shop_id, name,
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
         group by shop_id, lower(trim(label))) l
on conflict do nothing;

update batches b set color_id = c.id from shop_colors c
 where c.shop_id = b.shop_id and lower(c.name) = lower(trim(b.label))
   and b.label is not null and trim(b.label) <> '';
update batches set label = null where color_id is not null;

update product_line_members m set color_id = c.id from shop_colors c
 where c.shop_id = m.shop_id and lower(c.name) = lower(trim(m.batch_label))
   and m.batch_label is not null and trim(m.batch_label) <> '';
