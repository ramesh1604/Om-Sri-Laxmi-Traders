-- Updated migration for billing and invoice views. PDF templates do not use this field.
-- Safe to run if the earlier purchase-date migration was already applied.
-- Record the purchase date associated with each billed article.
alter table public.transaction_items add column if not exists source_purchase_date date;

create index if not exists transaction_items_owner_inventory_ref_idx on public.transaction_items(owner_id,inventory_ref);

-- Keep the inventory link on purchase lines even if stock is later exhausted.
update public.transaction_items ti set inventory_ref=ti.product_id
from public.transactions tx where tx.id=ti.transaction_id and tx.type='purchase'
 and ti.inventory_ref is null and ti.product_id is not null;

create or replace function public.capture_invoice_article_purchase_date()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare v_tx public.transactions; v_ref uuid; v_date date;
begin
 select * into v_tx from public.transactions where id=new.transaction_id and owner_id=new.owner_id;
 if not found then return new; end if;
 if v_tx.type='purchase' then
  new.inventory_ref:=coalesce(new.inventory_ref,new.product_id);
  return new;
 end if;
 if v_tx.type<>'sale' then return new; end if;
 if tg_op='UPDATE' then
  if coalesce(new.inventory_ref,new.product_id) is distinct from coalesce(old.inventory_ref,old.product_id)
    then new.source_purchase_date:=null; end if;
 end if;
 if new.source_purchase_date is not null then return new; end if;
 v_ref:=coalesce(new.inventory_ref,new.product_id);
 if v_ref is null then return new; end if;
 select max(coalesce(p.invoice_date,p.created_at::date)) into v_date
 from public.transaction_items pi join public.transactions p on p.id=pi.transaction_id
 where pi.owner_id=new.owner_id and p.owner_id=new.owner_id and p.type='purchase'
  and coalesce(pi.inventory_ref,pi.product_id)=v_ref
  and p.created_at<=v_tx.created_at
  and coalesce(p.invoice_date,p.created_at::date)<=coalesce(v_tx.invoice_date,v_tx.created_at::date);
 if v_date is null then
  select last_purchase_date into v_date from public.products
   where id=v_ref and owner_id=new.owner_id
    and last_purchase_date<=coalesce(v_tx.invoice_date,v_tx.created_at::date)
    and created_at<=v_tx.created_at;
 end if;
 new.source_purchase_date:=v_date;
 return new;
end $$;
drop trigger if exists capture_invoice_article_purchase_date on public.transaction_items;
create trigger capture_invoice_article_purchase_date
before insert or update of product_id,inventory_ref on public.transaction_items
for each row execute function public.capture_invoice_article_purchase_date();

-- Populate older invoices where a dated purchase can still be linked.
update public.transaction_items ti set source_purchase_date=(
 select max(coalesce(p.invoice_date,p.created_at::date))
 from public.transaction_items pi join public.transactions p on p.id=pi.transaction_id
 where pi.owner_id=ti.owner_id and p.owner_id=ti.owner_id and p.type='purchase'
  and coalesce(pi.inventory_ref,pi.product_id)=coalesce(ti.inventory_ref,ti.product_id)
  and p.created_at<=tx.created_at
  and coalesce(p.invoice_date,p.created_at::date)<=coalesce(tx.invoice_date,tx.created_at::date)
)
from public.transactions tx where tx.id=ti.transaction_id and tx.type='sale'
 and ti.source_purchase_date is null;
notify pgrst, 'reload schema';
