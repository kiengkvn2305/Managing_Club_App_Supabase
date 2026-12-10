-- Migration: 20261210000002_excel_import_finance_and_dues.sql
-- 1. RPC import_finance_transactions: Nhập hàng loạt khoản Thu / Chi từ Excel vào Sổ thu chi (kiểm tra khóa kỳ kế toán, toàn vẹn giao dịch all-or-nothing)
-- 2. RPC import_club_dues: Nhập hàng loạt Đóng quỹ thành viên theo từng đội từ Excel, tự động ghi nhận vào team_dues_entries và tạo bút toán Thu đầy đủ (Ngày, Danh mục, Người nộp/thu, Ghi chú/Chứng từ) trong Sổ thu chi

-- ============================================================================
-- 1. Nhập Excel Sổ thu chi (import_finance_transactions)
-- ============================================================================
create or replace function public.import_finance_transactions(
  p_club_id bigint,
  p_rows jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_len integer;
  v_idx integer;
  v_row jsonb;
  v_source_row integer;
  v_type text;
  v_amount numeric;
  v_occurred_on date;
  v_description text;
  v_category text;
  v_paid_by text;
  v_notes text;
  v_imported integer := 0;
  v_income_total numeric := 0;
  v_expense_total numeric := 0;
  v_last_tx_id bigint;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  if not public.can_manage_finance(p_club_id, v_uid) then
    raise exception 'forbidden';
  end if;

  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'Dữ liệu nhập không hợp lệ.';
  end if;

  v_len := jsonb_array_length(p_rows);
  if v_len < 1 or v_len > 500 then
    raise exception 'Mỗi lần nhập từ 1 đến tối đa 500 dòng.';
  end if;

  perform 1
  from public.clubs
  where id = p_club_id and status = 'active' and deleted_at is null
  for update;

  if not found then
    raise exception 'inactive_club';
  end if;

  for v_idx in 0 .. v_len - 1 loop
    v_row := p_rows -> v_idx;
    v_source_row := coalesce((v_row ->> 'source_row')::integer, v_idx + 2);
    v_type := lower(trim(coalesce(v_row ->> 'type', '')));
    v_description := trim(coalesce(v_row ->> 'description', ''));
    v_category := nullif(trim(coalesce(v_row ->> 'category', '')), '');
    v_paid_by := nullif(trim(coalesce(v_row ->> 'paid_by', '')), '');
    v_notes := nullif(trim(coalesce(v_row ->> 'notes', '')), '');

    if v_type not in ('income', 'expense') then
      raise exception 'Dòng %: Loại giao dịch phải là Thu hoặc Chi.', v_source_row;
    end if;

    if v_description = '' then
      raise exception 'Dòng %: Nội dung giao dịch không được để trống.', v_source_row;
    end if;

    begin
      v_occurred_on := (v_row ->> 'occurred_on')::date;
    exception when others then
      raise exception 'Dòng %: Ngày giao dịch không hợp lệ.', v_source_row;
    end;

    if v_occurred_on is null then
      raise exception 'Dòng %: Ngày giao dịch không được để trống.', v_source_row;
    end if;

    begin
      v_amount := (v_row ->> 'amount')::numeric;
    exception when others then
      raise exception 'Dòng %: Số tiền không hợp lệ.', v_source_row;
    end;

    if v_amount is null or v_amount <= 0 or v_amount > 1000000000000 or v_amount <> round(v_amount, 0) then
      raise exception 'Dòng %: Số tiền phải là số nguyên dương từ 1 đến 1.000.000.000.000 đ.', v_source_row;
    end if;

    perform public.assert_financial_period_open(p_club_id, v_occurred_on);

    insert into public.finance_transactions (
      club_id,
      created_by,
      type,
      amount,
      occurred_on,
      description,
      category,
      paid_by,
      notes,
      status
    ) values (
      p_club_id,
      v_uid,
      v_type::public.finance_type,
      v_amount,
      v_occurred_on,
      v_description,
      v_category,
      v_paid_by,
      v_notes,
      'posted'
    )
    returning id into v_last_tx_id;

    v_imported := v_imported + 1;
    if v_type = 'income' then
      v_income_total := v_income_total + v_amount;
    else
      v_expense_total := v_expense_total + v_amount;
    end if;
  end loop;

  insert into public.audit_logs (club_id, actor_id, action, subject_type, subject_id)
  values (p_club_id, v_uid, 'finance.imported', 'FinanceTransaction', v_last_tx_id);

  return jsonb_build_object(
    'imported', v_imported,
    'income_total', v_income_total,
    'expense_total', v_expense_total
  );
end;
$$;

revoke all on function public.import_finance_transactions(bigint, jsonb) from public, anon;
grant execute on function public.import_finance_transactions(bigint, jsonb) to authenticated;

-- ============================================================================
-- 2. Nhập Excel Đóng quỹ thành viên & kết hợp ghi Sổ thu chi (import_club_dues)
-- ============================================================================
create or replace function public.import_club_dues(
  p_club_id bigint,
  p_rows jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_len integer;
  v_idx integer;
  v_row jsonb;
  v_source_row integer;
  v_full_name text;
  v_email text;
  v_team_name text;
  v_status text;
  v_month date;
  v_occurred_on date;
  v_months integer;
  v_custom_amount numeric;
  v_category text;
  v_paid_by text;
  v_notes text;
  v_player_id bigint;
  v_resolved_player_name text;
  v_match_count integer;
  v_team_id bigint;
  v_resolved_team_name text;
  v_cursor_month date;
  v_n integer;
  v_rate numeric;
  v_row_total numeric;
  v_row_months_recorded integer;
  v_tx_id bigint;
  v_desc text;
  v_recorded_rows integer := 0;
  v_skipped_rows integer := 0;
  v_grand_total numeric := 0;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  if not public.can_manage_finance(p_club_id, v_uid) then
    raise exception 'forbidden';
  end if;

  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'Dữ liệu nhập không hợp lệ.';
  end if;

  v_len := jsonb_array_length(p_rows);
  if v_len < 1 or v_len > 500 then
    raise exception 'Mỗi lần nhập từ 1 đến tối đa 500 dòng.';
  end if;

  perform 1
  from public.clubs
  where id = p_club_id and status = 'active' and deleted_at is null
  for update;

  if not found then
    raise exception 'inactive_club';
  end if;

  for v_idx in 0 .. v_len - 1 loop
    v_row := p_rows -> v_idx;
    v_source_row := coalesce((v_row ->> 'source_row')::integer, v_idx + 2);
    v_full_name := trim(coalesce(v_row ->> 'full_name', ''));
    v_email := nullif(lower(trim(coalesce(v_row ->> 'email', ''))), '');
    v_team_name := nullif(trim(coalesce(v_row ->> 'team_name', '')), '');
    v_status := lower(trim(coalesce(v_row ->> 'status', 'paid')));
    v_category := coalesce(nullif(trim(coalesce(v_row ->> 'category', '')), ''), 'Đóng quỹ');
    v_paid_by := nullif(trim(coalesce(v_row ->> 'paid_by', '')), '');
    v_notes := nullif(trim(coalesce(v_row ->> 'notes', '')), '');

    if v_status not in ('paid', 'exempt') then
      raise exception 'Dòng %: Hình thức phải là "Đã đóng" hoặc "Miễn đóng".', v_source_row;
    end if;

    begin
      v_month := date_trunc('month', (v_row ->> 'month')::date)::date;
    exception when others then
      raise exception 'Dòng %: Tháng đóng quỹ không hợp lệ.', v_source_row;
    end;

    if v_month is null then
      raise exception 'Dòng %: Thiếu tháng đóng quỹ.', v_source_row;
    end if;

    begin
      v_occurred_on := coalesce(nullif(v_row ->> 'occurred_on', '')::date, (now() at time zone 'Asia/Ho_Chi_Minh')::date);
    exception when others then
      raise exception 'Dòng %: Ngày thu không hợp lệ.', v_source_row;
    end;

    v_months := coalesce(nullif(v_row ->> 'months', '')::integer, 1);
    if v_months < 1 or v_months > 24 then
      raise exception 'Dòng %: Số tháng phải từ 1 đến 24.', v_source_row;
    end if;

    v_custom_amount := null;
    if nullif(trim(coalesce(v_row ->> 'amount', '')), '') is not null then
      v_custom_amount := (v_row ->> 'amount')::numeric;
      if v_custom_amount <= 0 or v_custom_amount > 1000000000000 or v_custom_amount <> round(v_custom_amount, 0) then
        raise exception 'Dòng %: Số tiền không hợp lệ.', v_source_row;
      end if;
    end if;

    -- 1. Tìm thành viên trong CLB (ưu tiên Email nếu có, sau đó khớp Họ tên)
    v_player_id := null;
    v_resolved_player_name := null;

    if v_email is not null then
      select id, full_name
      into v_player_id, v_resolved_player_name
      from public.player_profiles
      where club_id = p_club_id and lower(coalesce(email, '')) = v_email
      order by id asc
      limit 1;
    end if;

    if v_player_id is null then
      if v_full_name = '' then
        raise exception 'Dòng %: Phải nhập Họ tên thành viên hoặc Email.', v_source_row;
      end if;

      select count(*), min(id), min(full_name)
      into v_match_count, v_player_id, v_resolved_player_name
      from public.player_profiles
      where club_id = p_club_id and lower(trim(full_name)) = lower(v_full_name);

      if v_match_count = 0 then
        raise exception 'Dòng %: Không tìm thấy thành viên "%" trong danh sách Thành viên CLB.', v_source_row, v_full_name;
      elsif v_match_count > 1 then
        raise exception 'Dòng %: Có % thành viên trùng tên "%", vui lòng điền thêm cột Email để phân biệt.', v_source_row, v_match_count, v_full_name;
      end if;
    end if;

    -- 2. Xác định đội bóng (tách riêng từng đội)
    v_team_id := null;
    v_resolved_team_name := null;

    if v_team_name is not null then
      select id, name
      into v_team_id, v_resolved_team_name
      from public.teams
      where club_id = p_club_id and lower(trim(name)) = lower(v_team_name)
      limit 1;

      if v_team_id is null then
        raise exception 'Dòng %: Không tìm thấy đội bóng "%" trong CLB.', v_source_row, v_team_name;
      end if;

      if not exists (
        select 1 from public.team_players tp
        where tp.club_id = p_club_id and tp.team_id = v_team_id and tp.player_id = v_player_id
        union
        select 1 from public.player_profiles pp
        where pp.club_id = p_club_id and pp.id = v_player_id and pp.team_id = v_team_id
      ) then
        raise exception 'Dòng %: Thành viên "%" không thuộc đội "%".', v_source_row, v_resolved_player_name, v_resolved_team_name;
      end if;
    else
      select count(*), min(t.id), min(t.name)
      into v_match_count, v_team_id, v_resolved_team_name
      from (
        select tp.team_id
        from public.team_players tp
        where tp.club_id = p_club_id and tp.player_id = v_player_id
        union
        select pp.team_id
        from public.player_profiles pp
        where pp.club_id = p_club_id and pp.id = v_player_id and pp.team_id is not null
      ) m
      join public.teams t on t.club_id = p_club_id and t.id = m.team_id;

      if v_match_count = 0 then
        raise exception 'Dòng %: Thành viên "%" chưa được xếp vào đội bóng nào.', v_source_row, v_resolved_player_name;
      elsif v_match_count > 1 then
        raise exception 'Dòng %: Thành viên "%" tham gia nhiều đội bóng, vui lòng ghi rõ tên Đội trong file Excel.', v_source_row, v_resolved_player_name;
      end if;
    end if;

    -- 3. Tính số tháng chưa đóng và số tiền cần thu cho đúng đội đó
    v_cursor_month := v_month;
    v_n := 0;
    v_row_total := 0;
    v_row_months_recorded := 0;

    while v_n < v_months loop
      v_rate := public.get_player_team_dues_rate(p_club_id, v_team_id, v_player_id, v_cursor_month);
      if v_rate is null and v_custom_amount is null then
        raise exception 'Dòng %: Đội "%" chưa cài đặt mức quỹ cho tháng %.', v_source_row, v_resolved_team_name, to_char(v_cursor_month, 'MM/YYYY');
      end if;

      if not exists (
        select 1 from public.team_dues_entries e
        where e.club_id = p_club_id
          and e.team_id = v_team_id
          and e.player_id = v_player_id
          and e.month = v_cursor_month
          and e.status in ('paid', 'exempt')
      ) then
        if v_status = 'paid' then
          if v_custom_amount is not null then
            v_row_total := v_row_total + round(v_custom_amount / v_months, 0);
          elsif coalesce(v_rate, 0) > 0 then
            v_row_total := v_row_total + v_rate;
          end if;
        end if;
        v_row_months_recorded := v_row_months_recorded + 1;
      end if;

      v_cursor_month := (v_cursor_month + interval '1 month')::date;
      v_n := v_n + 1;
    end loop;

    if v_row_months_recorded = 0 then
      v_skipped_rows := v_skipped_rows + 1;
      continue;
    end if;

    -- Nếu người dùng nhập tổng số tiền cụ thể ở dòng này cho N tháng chưa đóng thì lấy đúng tổng số tiền đó
    if v_status = 'paid' and v_custom_amount is not null and v_row_months_recorded = v_months then
      v_row_total := v_custom_amount;
    end if;

    v_tx_id := null;
    if v_status = 'paid' and v_row_total > 0 then
      perform public.assert_financial_period_open(p_club_id, v_occurred_on);
      v_desc := 'Thu quỹ ' || v_resolved_player_name || ' · ' || v_resolved_team_name
        || ' từ ' || to_char(v_month, 'MM/YYYY')
        || ' (' || v_row_months_recorded || ' tháng)';

      insert into public.finance_transactions (
        club_id,
        created_by,
        type,
        amount,
        occurred_on,
        description,
        category,
        paid_by,
        notes,
        status
      ) values (
        p_club_id,
        v_uid,
        'income',
        v_row_total,
        v_occurred_on,
        v_desc,
        v_category,
        coalesce(v_paid_by, v_resolved_player_name),
        v_notes,
        'posted'
      )
      returning id into v_tx_id;

      v_grand_total := v_grand_total + v_row_total;
    end if;

    -- 4. Ghi nhận trạng thái đóng quỹ từng tháng cho đội
    v_cursor_month := v_month;
    v_n := 0;
    while v_n < v_months loop
      v_rate := coalesce(
        case when v_custom_amount is not null then round(v_custom_amount / v_months, 0) else null end,
        public.get_player_team_dues_rate(p_club_id, v_team_id, v_player_id, v_cursor_month),
        0
      );

      if not exists (
        select 1 from public.team_dues_entries e
        where e.club_id = p_club_id
          and e.team_id = v_team_id
          and e.player_id = v_player_id
          and e.month = v_cursor_month
          and e.status in ('paid', 'exempt')
      ) then
        insert into public.team_dues_entries (
          club_id,
          team_id,
          player_id,
          month,
          status,
          amount,
          finance_transaction_id,
          created_by
        ) values (
          p_club_id,
          v_team_id,
          v_player_id,
          v_cursor_month,
          v_status,
          v_rate,
          v_tx_id,
          v_uid
        )
        on conflict (team_id, player_id, month) do update
        set status = excluded.status,
            amount = excluded.amount,
            finance_transaction_id = excluded.finance_transaction_id,
            updated_at = now();
      end if;

      v_cursor_month := (v_cursor_month + interval '1 month')::date;
      v_n := v_n + 1;
    end loop;

    v_recorded_rows := v_recorded_rows + 1;
  end loop;

  insert into public.audit_logs (club_id, actor_id, action, subject_type, subject_id)
  values (p_club_id, v_uid, 'dues.imported', 'Club', p_club_id);

  return jsonb_build_object(
    'recorded', v_recorded_rows,
    'skipped', v_skipped_rows,
    'total_amount', v_grand_total
  );
end;
$$;

revoke all on function public.import_club_dues(bigint, jsonb) from public, anon;
grant execute on function public.import_club_dues(bigint, jsonb) to authenticated;
