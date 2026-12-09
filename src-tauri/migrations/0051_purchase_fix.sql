-- Guma: a purchase typed wrong can be fixed in place (CG, 9 Dec: two
-- 1 kg wood spools logged as "+1 g", which also priced Wood PLA at
-- $16.90 a gram for every quote after).
--
-- Insert adds to on hand and delete takes it off; an edit moves on
-- hand by the difference, so a fix never double-counts and never clamps a
-- shelf that has been printed from since.
create trigger t_purchase_stock_update after update of qty, material_id on material_purchases
begin
  update materials set on_hand = max(0, coalesce(on_hand, 0) - old.qty) where id = old.material_id and old.material_id <> new.material_id;
  update materials set on_hand = coalesce(on_hand, 0) + new.qty where id = new.material_id and old.material_id <> new.material_id;
  update materials set on_hand = max(0, coalesce(on_hand, 0) + new.qty - old.qty) where id = new.material_id and old.material_id = new.material_id;
end;
