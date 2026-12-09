-- Guma: what the handover cost the shop (CG, 9 Dec: "a way to record
-- delivery/handover cost, e.g. postage, courier fee").
--
-- One figure on the job, beside delivery_on and delivery_how, because it
-- is a fact of the same handover. NULL means not recorded -- never read as
-- zero: hand-delivered for nothing is 0, and the two must stay different.
-- It is a cost the shop paid, so it counts in what the job actually cost
-- and comes off the margin; what the client was charged for it is the
-- quote's business, not this column's.
alter table jobs add column delivery_cost real check (delivery_cost is null or delivery_cost >= 0);
