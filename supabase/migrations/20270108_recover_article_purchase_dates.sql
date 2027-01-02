-- Recover missing purchase dates from invoice dates and article identifiers.
-- This migration can be run after 20270107 or on its own.
alter table public.transaction_items add column if not exists source_purchase_date date;
create index if not exists transaction_items_owner_inventory_ref_idx
 on public.transaction_items(owner_id,inventory_ref);

create or replace function public.purchase_article_key(p_name text,p_number text,p_colour text,p_size text)
returns text language plpgsql immutable set search_path=public,pg_temp as $$
declare parts text[];
begin
 if nullif(trim(p_number),'') is not null and nullif(trim(p_colour),'') is not null and nullif(trim(p_size),'') is not null then
  return regexp_replace(lower(p_number||p_colour||p_size),'[^a-z0-9]','','g');
 end if;
 parts:=regexp_match(lower(coalesce(p_name,'')), '\m([a-z]{1,5}[ -]*[0-9]{3,}[a-z0-9]*)[ -]+([a-z]+)[ -]+([0-9]{1,2} *x *[0-9]{1,2})\M');
 if parts is null then return null; end if;
 return regexp_replace(parts[1]||parts[2]||parts[3],'[^a-z0-9]','','g');
end $$;

create or replace function public.resolve_article_purchase_date(p_line public.transaction_items,p_sale_date date)
returns date language plpgsql stable set search_path=public,pg_temp as $$
declare
 v_product public.products; v_ref uuid:=coalesce(p_line.inventory_ref,p_line.product_id);
 v_name text; v_key text; v_date date;
begin
 select * into v_product from public.products where id=v_ref and owner_id=p_line.owner_id;
 v_name:=regexp_replace(lower(coalesce(p_line.product_name,v_product.name,'')),'[^a-z0-9]','','g');
 v_key:=public.purchase_article_key(coalesce(p_line.product_name,v_product.name),
  coalesce(p_line.inventory_article_number,v_product.article_number),
  coalesce(p_line.inventory_colour,v_product.colour),coalesce(p_line.inventory_size,v_product.size));
 with candidates as (
  select coalesce(tx.invoice_date,tx.created_at::date) as purchase_date,
   regexp_replace(lower(coalesce(pi.product_name,'')),'[^a-z0-9]','','g') as name_key,
   coalesce(pi.inventory_ref,pi.product_id) as ref,
   public.purchase_article_key(pi.product_name,coalesce(pi.inventory_article_number,pp.article_number),
    coalesce(pi.inventory_colour,pp.colour),coalesce(pi.inventory_size,pp.size)) as sku
  from public.transaction_items pi join public.transactions tx on tx.id=pi.transaction_id and tx.owner_id=pi.owner_id
  left join public.products pp on pp.id=coalesce(pi.inventory_ref,pi.product_id) and pp.owner_id=pi.owner_id
  where pi.owner_id=p_line.owner_id and tx.type='purchase'
 ), ranked as (
  select *,case when v_ref is not null and ref=v_ref then 0
    when v_name<>'' and name_key=v_name then 1
    when v_key is not null and sku=v_key and
      (select count(distinct c.name_key) from candidates c where c.sku=v_key)=1 then 2
    else 3 end as priority from candidates
 )
 select purchase_date into v_date from ranked where priority<3 and purchase_date is not null
 order by priority,case when purchase_date<=p_sale_date then 0 else 1 end,purchase_date desc limit 1;
 return coalesce(v_date,v_product.last_purchase_date);
end $$;

create or replace function public.capture_invoice_article_purchase_date()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare v_tx public.transactions;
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
 if new.source_purchase_date is null then
  new.source_purchase_date:=public.resolve_article_purchase_date(new,coalesce(v_tx.invoice_date,v_tx.created_at::date));
 end if;
 return new;
end $$;
drop trigger if exists capture_invoice_article_purchase_date on public.transaction_items;
create trigger capture_invoice_article_purchase_date
before insert or update of product_id,inventory_ref on public.transaction_items
for each row execute function public.capture_invoice_article_purchase_date();

-- Fill previously unavailable dates using the actual purchase invoice date.
update public.transaction_items ti set source_purchase_date=
 public.resolve_article_purchase_date(ti,coalesce(tx.invoice_date,tx.created_at::date))
from public.transactions tx where tx.id=ti.transaction_id and tx.owner_id=ti.owner_id
 and tx.type='sale' and ti.source_purchase_date is null;
notify pgrst, 'reload schema';
