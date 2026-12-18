-- Hosted twin of desktop 0054_batch_label.sql: a colour or version on a
-- Shelf batch, so a sale can pick which pieces left.
alter table batches add column label text;
