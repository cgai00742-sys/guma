-- Guma: tell apart the pieces in one Shelf batch (CG, 17 Dec 2026: "the Maui
-- hang + magnet has 3 pieces but 2 are blue and 1 is green. I'd like to be
-- able to pick which one I sold, donated, etc.").
--
-- A batch already is the thing a sale points at, so a colour or version is a
-- word on the batch, not a new table of pieces. Pieces that differ get split
-- into their own batch (same frozen cost, same job, same day), and a sale
-- picks the batch. Identical pieces stay counted, the way a shop counts stock
-- per variant. Null is "no colour said", which is every batch made before.
alter table batches add column label text;
