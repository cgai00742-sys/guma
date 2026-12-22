-- Hosted twin of desktop 0058_piece_sizes.sql: each piece's real size, read
-- once from the plate's file. Null is "not looked at yet".
alter table slice_sections add column if not exists sizes text;
