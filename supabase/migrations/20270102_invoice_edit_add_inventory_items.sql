-- Supports adding existing inventory articles to a saved wholesale invoice while revising it.
-- Run in Supabase SQL Editor, or apply with the project's migration workflow.
create or replace function public.revise_wholesale_sale(p_transaction_id uuid,p_discount_rate numeric,p_extra_discount_rate numeric,p_payment_days integer,p_print_discount_rate boolean,p_amount_paid numeric,p_items jsonb)
returns public.transactions language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_owner uuid:=auth.uid(); v_tx public.transactions; v_customer public.customers; v_line public.transaction_items; v_item jsonb; v_product public.products;
  v_qty numeric(14,3); v_delta numeric(14,3); v_line_discount numeric(8,3); v_inclusive numeric(14,2); v_price numeric(14,2); v_gst numeric(14,2);
  v_subtotal numeric(14,2):=0; v_tax numeric(14,2):=0; v_total numeric(14,2):=0; v_discount numeric(14,2):=0; v_old_due numeric(14,2);
begin
  if v_owner is null then raise exception 'Sign in required'; end if;
  select * into v_tx from public.transactions where id=p_transaction_id and owner_id=v_owner and type='sale' and sale_type='wholesale' for update;
  if not found then raise exception 'Wholesale invoice not found'; end if;
  select * into v_customer from public.customers where id=v_tx.customer_id and owner_id=v_owner for update;
  if not found then raise exception 'Invoice customer not found'; end if;
  if p_discount_rate<0 or p_discount_rate>=100 or p_extra_discount_rate<0 or p_extra_discount_rate>=100 or p_payment_days<0 then raise exception 'Discount and payment terms are invalid'; end if;
  if p_items is null or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)=0 then raise exception 'Invoice must contain at least one item'; end if;
  v_old_due:=v_tx.total-v_tx.amount_paid;
  for v_item in select value from jsonb_array_elements(p_items) loop
    v_qty:=coalesce(nullif(v_item->>'quantity','')::numeric,0);
    v_line_discount:=coalesce(nullif(v_item->>'discount_rate','')::numeric,p_discount_rate);
    if v_qty<=0 or v_line_discount<0 or v_line_discount>=100 then raise exception 'Enter a positive quantity and an item discount below 100%%'; end if;
    if nullif(v_item->>'transaction_item_id','') is null then
      select * into v_product from public.products where id=(v_item->>'product_id')::uuid and owner_id=v_owner for update;
      if not found then raise exception 'Inventory article not found'; end if;
      if v_product.stock_quantity<v_qty then raise exception 'Not enough stock for %',v_product.name; end if;
      if v_product.mrp<=0 then raise exception 'MRP is missing for %',v_product.name; end if;
      update public.products set stock_quantity=stock_quantity-v_qty where id=v_product.id and owner_id=v_owner;
      insert into public.transaction_items(owner_id,transaction_id,product_id,inventory_ref,product_name,quantity,unit_price,line_total,mrp,unit,discount_amount,net_value,gst_amount,item_total,calculated_amount,amount_verified,sale_discount_rate,dealer_discount_percent,cost_price)
      values(v_owner,v_tx.id,v_product.id,v_product.id,v_product.name,v_qty,0,0,v_product.mrp,v_product.unit,0,0,0,0,0,false,v_line_discount,v_product.dealer_discount_percent,v_product.cost_price)
      returning * into v_line;
    else
      select * into v_line from public.transaction_items where id=(v_item->>'transaction_item_id')::uuid and transaction_id=v_tx.id and owner_id=v_owner for update;
      if not found then raise exception 'Invoice line not found'; end if;
      v_delta:=v_line.quantity-v_qty;
      select * into v_product from public.products where id=coalesce(v_line.inventory_ref,v_line.product_id) and owner_id=v_owner for update;
      if found then
        if v_delta<0 and v_product.stock_quantity < -v_delta then raise exception 'There is not enough remaining stock to increase %',v_line.product_name; end if;
        update public.products set stock_quantity=stock_quantity+v_delta where id=v_product.id and owner_id=v_owner;
        update public.transaction_items set product_id=v_product.id,inventory_ref=v_product.id where id=v_line.id;
      elsif v_delta>0 then
        insert into public.products(id,owner_id,name,unit,stock_quantity,mrp,retail_price,cost_price,dealer_discount_percent)
        values(coalesce(v_line.inventory_ref,gen_random_uuid()),v_owner,v_line.product_name,coalesce(v_line.unit,'unit'),v_delta,v_line.mrp,v_line.mrp,0,v_line.dealer_discount_percent)
        returning * into v_product;
        update public.transaction_items set product_id=v_product.id,inventory_ref=v_product.id where id=v_line.id;
      elsif v_delta<0 then raise exception 'There is no remaining inventory record for %; receive the stock before increasing this invoice quantity',v_line.product_name;
      end if;
    end if;
    v_inclusive:=round(v_line.mrp*(1-v_line_discount/100),2); v_price:=round(v_inclusive/1.05,2); v_gst:=v_inclusive-v_price;
    v_subtotal:=v_subtotal+round(v_price*v_qty,2); v_tax:=v_tax+round(v_gst*v_qty,2); v_total:=v_total+round(v_inclusive*v_qty,2);
    v_discount:=v_discount+round((v_line.mrp-v_inclusive)*v_qty,2);
    update public.transaction_items set quantity=v_qty,sale_discount_rate=v_line_discount,unit_price=v_price,line_total=round(v_price*v_qty,2),
      discount_amount=round((v_line.mrp-v_inclusive)*v_qty,2),net_value=round(v_price*v_qty,2),gst_amount=round(v_gst*v_qty,2),
      item_total=round(v_inclusive*v_qty,2),calculated_amount=round(v_price*v_qty,2),amount_verified=true where id=v_line.id;
  end loop;
  if p_amount_paid<0 or p_amount_paid>v_total then raise exception 'Payment received cannot exceed the revised invoice total'; end if;
  update public.transactions set subtotal=v_subtotal,tax=v_tax,total=v_total,amount_paid=p_amount_paid,discount_rate=p_discount_rate,
    discount_amount=v_discount,net_value=v_subtotal,extra_discount_rate=p_extra_discount_rate,payment_days=p_payment_days,
    discount_due_date=case when p_payment_days>0 then created_at::date+p_payment_days else null end,
    early_payment_discount=round(v_total*p_extra_discount_rate/100,2),print_discount_rate=coalesce(p_print_discount_rate,true)
    where id=v_tx.id and owner_id=v_owner returning * into v_tx;
  update public.customers set balance=balance+(v_total-p_amount_paid-v_old_due),updated_at=now() where id=v_customer.id and owner_id=v_owner;
  delete from public.products where owner_id=v_owner and stock_quantity=0;
  return v_tx;
end $$;
revoke all on function public.revise_wholesale_sale(uuid,numeric,numeric,integer,boolean,numeric,jsonb) from public;
grant execute on function public.revise_wholesale_sale(uuid,numeric,numeric,integer,boolean,numeric,jsonb) to authenticated;
