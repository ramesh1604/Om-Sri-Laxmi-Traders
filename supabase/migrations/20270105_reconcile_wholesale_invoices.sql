-- Reprice a reviewed wholesale invoice using its linked inventory articles.
-- Stock quantities and recorded payments are left unchanged.
create or replace function public.reconcile_wholesale_invoice(p_transaction_id uuid)
returns public.transactions language plpgsql security definer set search_path=public,pg_temp as $$
declare
 v_owner uuid:=auth.uid(); v_tx public.transactions;
 v_total numeric(14,2); v_subtotal numeric(14,2); v_tax numeric(14,2); v_discount numeric(14,2);
begin
 if v_owner is null then raise exception 'Sign in required'; end if;
 select * into v_tx from public.transactions where id=p_transaction_id and owner_id=v_owner
  and type='sale' and sale_type='wholesale' for update;
 if not found then raise exception 'Wholesale invoice not found'; end if;
 if not exists(select 1 from public.transaction_items where transaction_id=v_tx.id and owner_id=v_owner and quantity>0)
 then raise exception 'Invoice has no active lines'; end if;
 if exists(select 1 from public.transaction_items ti left join public.products p
   on p.id=coalesce(ti.inventory_ref,ti.product_id) and p.owner_id=v_owner
   where ti.transaction_id=v_tx.id and ti.owner_id=v_owner and ti.quantity>0 and (p.id is null or p.mrp<=0))
 then raise exception 'An invoice article has no linked inventory MRP. Resolve the missing article first.'; end if;
 -- Keep the inventory prices stable while this invoice is recalculated.
 perform p.id from public.products p where p.owner_id=v_owner and p.id in
  (select coalesce(inventory_ref,product_id) from public.transaction_items
   where transaction_id=v_tx.id and owner_id=v_owner and quantity>0) order by p.id for update;
 with prices as (
  select ti.id,ti.quantity,p.mrp,p.cost_price,p.dealer_discount_percent,
   round(p.mrp*(1-coalesce(ti.sale_discount_rate,0)/100),2) as incl
  from public.transaction_items ti join public.products p
   on p.id=coalesce(ti.inventory_ref,ti.product_id) and p.owner_id=v_owner
  where ti.transaction_id=v_tx.id and ti.owner_id=v_owner and ti.quantity>0
 ), amounts as (select *,round(incl/1.05,2) as base from prices)
 update public.transaction_items ti set mrp=a.mrp,unit_price=a.base,
  line_total=round(a.base*a.quantity,2),net_value=round(a.base*a.quantity,2),
  gst_amount=round((a.incl-a.base)*a.quantity,2),item_total=round(a.incl*a.quantity,2),
  calculated_amount=round(a.base*a.quantity,2),discount_amount=round((a.mrp-a.incl)*a.quantity,2),
  cost_price=a.cost_price,dealer_discount_percent=a.dealer_discount_percent,amount_verified=true
 from amounts a where ti.id=a.id and ti.owner_id=v_owner;
 select coalesce(sum(net_value),0),coalesce(sum(gst_amount),0),coalesce(sum(item_total),0),coalesce(sum(discount_amount),0)
 into v_subtotal,v_tax,v_total,v_discount from public.transaction_items
 where transaction_id=v_tx.id and owner_id=v_owner and quantity>0;
 if v_tx.amount_paid>v_total then raise exception 'Recorded payment exceeds the recalculated total. Review the payment first.'; end if;
 update public.transactions set subtotal=v_subtotal,tax=v_tax,total=v_total,net_value=v_subtotal,
  discount_amount=v_discount,early_payment_discount=round(v_total*coalesce(extra_discount_rate,0)/100,2)
 where id=v_tx.id and owner_id=v_owner;
 if v_tx.customer_id is not null then
  update public.customers set balance=balance+(v_total-v_tx.total),updated_at=now()
   where id=v_tx.customer_id and owner_id=v_owner;
 end if;
 select * into v_tx from public.transactions where id=p_transaction_id and owner_id=v_owner;
 return v_tx;
end $$;
revoke all on function public.reconcile_wholesale_invoice(uuid) from public;
grant execute on function public.reconcile_wholesale_invoice(uuid) to authenticated;
