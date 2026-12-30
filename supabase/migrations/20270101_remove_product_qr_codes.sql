-- Remove retired inventory QR data for existing Supabase projects.
drop index if exists public.products_owner_qr_code_unique;
alter table public.products drop column if exists qr_code;
