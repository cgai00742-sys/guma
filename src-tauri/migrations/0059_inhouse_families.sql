-- Guma: in-house work by family, like the Shelf (Chach, 23 Dec 2026: "the
-- projects section needs to be organized like the shelf where we have
-- families ... then different sizes, colors, layouts ... grouped together").
--
-- Series > family (Maui) > line (one size and layout, a product) > pieces,
-- each in one color. The line belongs to each PIECE, not to the project or
-- the plate, because one plate can hold several islands.

-- Which line a piece belongs to and its color, before it is on the Shelf.
-- Once it is there, its batch says both and the batch is believed.
alter table made_items add column product_id text references products on delete set null;
alter table made_items add column color_id text references shop_colors on delete set null;
create index idx_made_items_product on made_items (product_id);

-- 1: started from In-house and not on the Shelf until something is put there.
alter table products add column making_only integer not null default 0;
-- How many pieces make one: a full island set is 8. Null is 1.
alter table products add column set_of integer;

-- 1: its pieces are read by family and it has no stages. 0: a one-off build,
-- which keeps them. Null: not decided yet, so it waits to be sorted.
alter table jobs add column by_family integer;
-- The project new prints of a family are recorded on. A print needs one.
alter table product_families add column job_id text references jobs on delete set null;
