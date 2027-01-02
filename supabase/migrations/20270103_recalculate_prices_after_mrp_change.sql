create or replace function public.update_product_mrp(p_product_id uuid,p_mrp numeric)
returns public.products language plpgsql security definer set search_path=public,pg_temp as $$
declare
 v_owner uuid:=auth.uid(); v_product public.products; v_tx record;
 v_total numeric(14,2); v_subtotal numeric(14,2); v_tax numeric(14,2); v_discount numeric(14,2);
begin
 if v_owner is null then raise exception 'Sign in required'; end if;
 if p_mrp is null or p_mrp<=0 then raise exception 'MRP must be greater than zero'; end if;
 select * into v_product from public.products where id=p_product_id and owner_id=v_owner for update;
 if not found then raise exception 'Inventory article not found'; end if;
 update public.products set mrp=p_mrp,purchase_rate=round(p_mrp*.60,2),wholesale_price=round(p_mrp*.60,2),
  rate_discount_percent=40,gst_amount=round(p_mrp*.60*.95*.05,2),cost_price=round(p_mrp*.60*.95*1.05,2),
  dealer_discount_percent=round((1-(p_mrp*.60*.95*1.05)/p_mrp)*100,3),retail_price=p_mrp
  where id=p_product_id and owner_id=v_owner returning * into v_product;
 for v_tx in select distinct tx.id,tx.total,tx.customer_id from public.transactions tx
  join public.transaction_items ti on ti.transaction_id=tx.id
  where tx.owner_id=v_owner and ti.owner_id=v_owner and tx.type='sale' and tx.sale_type='wholesale'
   and coalesce(ti.inventory_ref,ti.product_id)=p_product_id
 loop
  with prices as (
   select id,quantity,round(p_mrp*(1-coalesce(sale_discount_rate,0)/100),2) as incl
   from public.transaction_items where transaction_id=v_tx.id and owner_id=v_owner
    and coalesce(inventory_ref,product_id)=p_product_id
  ), amounts as (
   select *,round(incl/1.05,2) as base from prices
  )
  update public.transaction_items ti set mrp=p_mrp,unit_price=a.base,
   line_total=round(a.base*a.quantity,2),net_value=round(a.base*a.quantity,2),
   gst_amount=round((a.incl-a.base)*a.quantity,2),item_total=round(a.incl*a.quantity,2),
   calculated_amount=round(a.base*a.quantity,2),discount_amount=round((p_mrp-a.incl)*a.quantity,2),
   cost_price=v_product.cost_price,dealer_discount_percent=v_product.dealer_discount_percent
   from amounts a where ti.id=a.id and ti.owner_id=v_owner;
  with prices as (
   select quantity,mrp,round(mrp*(1-coalesce(sale_discount_rate,0)/100),2) as incl
   from public.transaction_items where transaction_id=v_tx.id and owner_id=v_owner
  ), amounts as (
   select *,round(incl/1.05,2) as base from prices
  )
  select coalesce(sum(round(base*quantity,2)),0),coalesce(sum(round((incl-base)*quantity,2)),0),
   coalesce(sum(round(incl*quantity,2)),0),coalesce(sum(round((mrp-incl)*quantity,2)),0)
   into v_subtotal,v_tax,v_total,v_discount from amounts;
  update public.transactions set subtotal=v_subtotal,tax=v_tax,total=v_total,net_value=v_subtotal,
   discount_amount=v_discount,early_payment_discount=round(v_total*coalesce(extra_discount_rate,0)/100,2)
   where id=v_tx.id and owner_id=v_owner;
  if v_tx.customer_id is not null then
   update public.customers set balance=balance+(v_total-v_tx.total),updated_at=now()
    where id=v_tx.customer_id and owner_id=v_owner;
  end if;
 end loop;
 return v_product;
end $$;
revoke all on function public.update_product_mrp(uuid,numeric) from public;
grant execute on function public.update_product_mrp(uuid,numeric) to authenticated;
