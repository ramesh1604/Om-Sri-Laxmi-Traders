alter table public.products
  add column if not exists qr_code text;

create unique index if not exists products_owner_qr_code_unique
  on public.products (owner_id, qr_code)
  where qr_code is not null and length(btrim(qr_code)) > 0;
