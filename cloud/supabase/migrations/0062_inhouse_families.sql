-- Hosted twin of desktop 0059_inhouse_families.sql: in-house work by family.
-- A piece has a line (product) and a color of its own; a project either
-- belongs to families (1), is a one-off build (0), or is not decided (null).
alter table made_items add column if not exists product_id uuid references products on delete set null;
alter table made_items add column if not exists color_id uuid references shop_colors on delete set null;
create index if not exists idx_made_items_product on made_items (product_id);
alter table products add column if not exists making_only boolean not null default false;
alter table products add column if not exists set_of integer;
alter table jobs add column if not exists by_family boolean;
alter table product_families add column if not exists job_id uuid references jobs on delete set null;
