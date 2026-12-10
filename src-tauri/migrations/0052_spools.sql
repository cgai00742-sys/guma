-- Guma: a log of opened spools (CG, 10 Dec 2026).
--
-- "End of the day I need to understand what has been added into our
-- program and what still needs to be added." Not a spool tracker: on hand
-- still moves by purchase, print and count against the material. This only
-- records that spool N was opened, of which material, with a photo of its
-- label, so a skipped number or a material printed with no open spool on
-- record can be flagged.
create table spools (
  id          text primary key,
  shop_id     text not null references shops on delete cascade,
  -- The number written on the spool's tape. Handed out in order, so a
  -- missing one is a spool that was opened and never logged.
  number      integer not null check (number > 0),
  material_id text not null references materials,
  opened_on   text not null default (date('now')),
  emptied_on  text,
  note        text,
  -- A data: URL (JPEG, ~1280px). Never read by the list, only on demand.
  photo       text,
  created_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  unique (shop_id, number)
);
create index idx_spools_material on spools (material_id, opened_on);
