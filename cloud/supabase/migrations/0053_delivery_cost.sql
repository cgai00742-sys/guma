-- Mirror of src-tauri/migrations/0050_delivery_cost.sql: what the handover
-- cost the shop. NULL = not recorded, never zero.
alter table jobs add column if not exists delivery_cost numeric(10,2)
  check (delivery_cost is null or delivery_cost >= 0);
