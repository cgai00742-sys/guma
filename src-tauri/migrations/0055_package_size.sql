-- Guma: the size of the box a product ships in (CG, 18 Dec 2026: "add
-- package dimensions to the product (package_l/w/h_mm, separate from the
-- piece size_mm)").
--
-- Etsy's calculated shipping prices a label from the parcel, not the piece:
-- createDraftListing's item_length/width/height and item_weight. The piece's
-- own size stays in size_*_mm for the description; weight_packed_g (0053)
-- is already the parcel's weight. Null until someone measures the box.
alter table products add column package_l_mm real;
alter table products add column package_w_mm real;
alter table products add column package_h_mm real;
