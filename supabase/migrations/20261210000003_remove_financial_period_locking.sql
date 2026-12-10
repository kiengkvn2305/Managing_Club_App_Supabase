-- Migration: 20261210000003_remove_financial_period_locking.sql
-- Loại bỏ hoàn toàn chức năng Kỳ kế toán / Khóa sổ theo yêu cầu người dùng:
-- 1. Vô hiệu hóa hàm assert_financial_period_open thành no-op để không chặn bất kỳ giao dịch hay lần nhập Excel nào
-- 2. Xóa các RPC create_financial_period, close_financial_period và bảng financial_periods (gỡ bỏ mọi kỳ đã khóa trước đó nếu có)

create or replace function public.assert_financial_period_open(
  p_club_id bigint,
  p_on date
) returns void
language plpgsql
immutable
security definer
set search_path = public
as $$
begin
  return;
end;
$$;

revoke all on function public.assert_financial_period_open(bigint, date) from public, anon, authenticated;

drop function if exists public.create_financial_period(bigint, date, date);
drop function if exists public.close_financial_period(bigint, bigint);
drop table if exists public.financial_periods cascade;
