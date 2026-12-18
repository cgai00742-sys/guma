-- Hosted twin of desktop 0055_package_size.sql: the parcel a product ships
-- in, for Etsy's calculated shipping.
alter table products
  add column if not exists package_l_mm numeric,
  add column if not exists package_w_mm numeric,
  add column if not exists package_h_mm numeric;
