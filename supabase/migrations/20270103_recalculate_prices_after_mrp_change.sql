create or replace function public.update_product_mrp(p_product_id uuid,p_mrp numeric)
returns public.products language plpgsql security definer set search_path=public,pg_temp as $$
declare
 v_owner uuid:=auth.uid(); v_product public.products; v_tx record; v_old_total numeric(14,2); v_total numeric(14,2); v_subtotal numeric(14,2); v_tax numeric(14,2); v_discount numeric(14,2);
begin
 if v_owner is null then raise exception 'Sign in required'; end if;
 if p_mrp is null or p_mrp<=0 then raise exception 'MRP must be greater than zero'; end if;
 select * into v_product from public.products where id=p_product_id and owner_id=v_owner for update;
 if not found then raise exception 'Inventory article not found'; end if;
 update public.products set mrp=p_mrp,purchase_rate=round(p_mrp*.60,2),rate_discount_percent=40,
  gst_amount=round(p_mrp*.60*.95*.05,2),cost_price=round(p_mrp*.60*.95*1.05,2),
  dealer_discount_percent=round((1-(p_mrp*.60*.95*1.05)/p_mrp)*100,3),retail_price=p_mrp
  where id=p_product_id and owner_id=v_owner returning * into v_product;
 update public.transaction_items ti set mrp=p_mrp
  from public.transactions tx where tx.id=ti.transaction_id and ti.owner_id=v_owner and tx.owner_id=v_owner and tx.type='sale' and tx.sale_type='wholesale'
   and coalesce(ti.inventory_ref,ti.product_id)=p_product_id;
 for v_tx in select distinct tx.id,tx.total,tx.customer_id from public.transactions tx join public.transaction_items ti on ti.transaction_id=tx.id
  where tx.owner_id=v_owner and tx.type='sale' and tx.sale_type='wholesale' and coalesce(ti.inventory_ref,ti.product_id)=p_product_id
 loop
  v_old_total:=v_tx.total;
  select coalesce(sum(round(ti.mrp*(1-ti.sale_discount_rate/100)/1.05,2)*ti.quantity),0),
   coalesce(sum(round((ti.mrp*(1-ti.sale_discount_rate/100)-round(ti.mrp*(1-ti.sale_discount_rate/100)/1.05,2))*ti.quantity,2)),0),
   coalesce(sum(round((ti.mrp-ti.mrp*(1-ti.sale_discount_rate/100))*ti.quantity,2)),0)
   into v_subtotal,v_tax,v_discount from public.transaction_items ti where ti.transaction_id=v_tx.id and ti.owner_id=v_owner;
  v_total:=v_subtotal+v_tax;
  update public.transaction_items ti set unit_price=round(ti.mrp*(1-ti.sale_discount_rate/100)/1.05,2),
   line_total=round(round(ti.mrp*(1-ti.sale_discount_rate/100)/1.05,2)*ti.quantity,2),
   net_value=round(round(ti.mrp*(1-ti.sale_discount_rate/100)/1.05,2)*ti.quantity,2),
   gst_amount=round((ti.mrp*(1-ti.sale_discount_rate/100)-round(ti.mrp*(1-ti.sale_discount_rate/100)/1.05,2))*ti.quantity,2),
   item_total=round(ti.mrp*(1-ti.sale_discount_rate/100)*ti.quantity,2),calculated_amount=round(round(ti.mrp*(1-ti.sale_discount_rate/100)/1.05,2)*ti.quantity,2)
   where ti.transaction_id=v_tx.id and ti.owner_id=v_owner;
  update public.transactions set subtotal=v_subtotal,tax=v_tax,total=v_total,net_value=v_subtotal,discount_amount=v_discount where id=v_tx.id and owner_id=v_owner;
  if v_tx.customer_id is not null then update public.customers set balance=balance+(v_total-v_old_total),updated_at=now() where id=v_tx.customer_id and owner_id=v_owner; end if;
 end loop;
 return v_product;
end $$;
revoke all on function public.update_product_mrp(uuid,numeric) from public;
grant execute on function public.update_product_mrp(uuid,numeric) to authenticated;
