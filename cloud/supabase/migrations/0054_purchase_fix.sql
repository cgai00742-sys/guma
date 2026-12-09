-- Mirror of src-tauri/migrations/0051_purchase_fix.sql: an edited purchase
-- moves on hand by the difference.
create or replace function public.bump_material_stock() returns trigger
language plpgsql security definer set search_path to 'public' as $$
begin
  if tg_op = 'INSERT' then
    update materials set on_hand = coalesce(on_hand, 0) + new.qty where id = new.material_id;
    return new;
  elsif tg_op = 'DELETE' then
    update materials set on_hand = greatest(0, coalesce(on_hand, 0) - old.qty) where id = old.material_id;
    return old;
  elsif tg_op = 'UPDATE' then
    if old.material_id <> new.material_id then
      update materials set on_hand = greatest(0, coalesce(on_hand, 0) - old.qty) where id = old.material_id;
      update materials set on_hand = coalesce(on_hand, 0) + new.qty where id = new.material_id;
    else
      update materials set on_hand = greatest(0, coalesce(on_hand, 0) + new.qty - old.qty) where id = new.material_id;
    end if;
    return new;
  end if;
  return null;
end;$$;

drop trigger if exists t_purchase_stock on material_purchases;
create trigger t_purchase_stock after insert or delete or update of qty, material_id on material_purchases
  for each row execute function public.bump_material_stock();
revoke execute on function public.bump_material_stock() from public, anon, authenticated;
