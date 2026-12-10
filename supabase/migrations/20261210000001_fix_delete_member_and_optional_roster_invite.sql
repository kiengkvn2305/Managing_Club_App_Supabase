-- Migration: 20261210000001_fix_delete_member_and_optional_roster_invite.sql
-- 1. Sửa lỗi không xóa được thành viên CLB (player_profiles) do vướng khóa ngoại ON DELETE RESTRICT ở các bảng con & tự động đồng bộ lại
-- 2. Khi tạo CLB (create_club) hoặc đăng ký/nhận lời mời: KHÔNG tự động thêm tài khoản vào danh sách thành viên CLB (player_profiles)
-- 3. Bổ sung cờ add_to_roster (mặc định false) khi tạo mã mời: chỉ khi tick "Thêm vào danh sách thành viên CLB" thì người nhận mã mới được tạo hồ sơ trong player_profiles, ngược lại chỉ là tài khoản truy cập (club_members)

-- ============================================================================
-- 1. Gỡ RPC tự động chèn club_members vào player_profiles & cập nhật create_club
-- ============================================================================
drop function if exists public.sync_missing_club_player_profiles(bigint);

create or replace function public.create_club(
  p_name text,
  p_description text default null,
  p_city text default null,
  p_home_ground text default null,
  p_formats jsonb default '["7"]'::jsonb
) returns public.clubs
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.clubs;
  slug_base text;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  if jsonb_typeof(p_formats) <> 'array' or jsonb_array_length(p_formats) = 0 then
    raise exception 'invalid_formats';
  end if;

  slug_base := regexp_replace(lower(coalesce(nullif(trim(p_name), ''), 'club')), '[^a-z0-9]+', '-', 'g');

  insert into public.clubs(name, description, city, home_ground, format, formats, slug, activity_start_date)
  values(
    trim(p_name),
    p_description,
    p_city,
    p_home_ground,
    p_formats->>0,
    p_formats,
    slug_base || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
    (now() at time zone 'Asia/Ho_Chi_Minh')::date
  )
  returning * into c;

  -- Chỉ cấp tài khoản quản trị truy cập CLB (club_members), không tự động chèn vào danh sách Thành viên CLB (player_profiles)
  insert into public.club_members(club_id, user_id, role, status, title, permissions)
  values(c.id, auth.uid(), 'owner', 'active', 'Chủ nhiệm CLB', '{}'::jsonb);

  insert into public.audit_logs(club_id, actor_id, action, subject_type, subject_id)
  values(c.id, auth.uid(), 'club.created', 'Club', c.id);

  return c;
end;
$$;

revoke all on function public.create_club(text, text, text, text, jsonb) from public, anon;
grant execute on function public.create_club(text, text, text, text, jsonb) to authenticated;

-- ============================================================================
-- 2. RPC xóa triệt để hồ sơ Thành viên CLB (delete_player_profile) không bị chặn bởi FK
-- ============================================================================
create or replace function public.delete_player_profile(
  p_club_id bigint,
  p_player_id bigint
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_player public.player_profiles;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  if not public.can_manage_roster(p_club_id) then
    raise exception 'forbidden';
  end if;

  select * into v_player
  from public.player_profiles
  where club_id = p_club_id and id = p_player_id
  for update;

  if v_player.id is null then
    raise exception 'player_profile_not_found';
  end if;

  -- 1. Gỡ băng đội trưởng nếu đang giữ
  update public.teams
  set captain_id = null
  where club_id = p_club_id and captain_id = p_player_id;

  -- 2. Dọn dẹp Ban chủ nhiệm & công việc gắn với hồ sơ này
  delete from public.board_tasks
  where club_id = p_club_id
    and board_member_id in (
      select id from public.club_board_members
      where club_id = p_club_id and player_id = p_player_id
    );

  delete from public.board_membership_periods
  where club_id = p_club_id and player_id = p_player_id;

  delete from public.board_dues_rates
  where club_id = p_club_id and player_id = p_player_id;

  delete from public.club_board_members
  where club_id = p_club_id and player_id = p_player_id;

  -- 3. Gỡ khỏi đội hình các đội bóng & lịch sử kỳ tham gia đội
  delete from public.team_players
  where club_id = p_club_id and player_id = p_player_id;

  delete from public.team_membership_periods
  where club_id = p_club_id and player_id = p_player_id;

  -- 4. Gỡ liên kết tham chiếu ở bảng thanh toán & trạng thái đóng quỹ đội (giữ nguyên sổ cái finance_transactions)
  update public.payment_allocations
  set dues_entry_id = null
  where club_id = p_club_id
    and dues_entry_id in (
      select id from public.team_dues_entries
      where club_id = p_club_id and player_id = p_player_id
    );

  update public.payments
  set player_id = null
  where club_id = p_club_id and player_id = p_player_id;

  delete from public.team_dues_adjustments
  where club_id = p_club_id and player_id = p_player_id;

  delete from public.team_dues_entries
  where club_id = p_club_id and player_id = p_player_id;

  delete from public.dues_collection_requests
  where club_id = p_club_id and player_id = p_player_id;

  -- 5. Dọn khen thưởng, điểm danh/thống kê/chia tiền trận đấu
  delete from public.club_awards
  where club_id = p_club_id and player_id = p_player_id;

  delete from public.match_attendances
  where club_id = p_club_id and player_id = p_player_id;

  delete from public.player_match_stats
  where club_id = p_club_id and player_id = p_player_id;

  delete from public.match_cost_receivables
  where club_id = p_club_id and player_id = p_player_id;

  -- 6. Gỡ liên kết phiếu bàn giao kho (giữ nguyên lịch sử xuất nhập kho inventory_movements)
  update public.inventory_movements
  set inventory_assignment_id = null
  where club_id = p_club_id
    and inventory_assignment_id in (
      select id from public.inventory_assignments
      where club_id = p_club_id and player_id = p_player_id
    );

  delete from public.inventory_assignments
  where club_id = p_club_id and player_id = p_player_id;

  -- 7. Xóa hồ sơ thành viên CLB (tài khoản truy cập club_members nếu có vẫn được giữ riêng)
  delete from public.player_profiles
  where club_id = p_club_id and id = p_player_id;

  insert into public.audit_logs (club_id, actor_id, action, subject_type, subject_id)
  values (p_club_id, auth.uid(), 'player.deleted', 'PlayerProfile', p_player_id);

  return jsonb_build_object(
    'id', p_player_id,
    'avatar_path', v_player.avatar_path
  );
end;
$$;

revoke all on function public.delete_player_profile(bigint, bigint) from public, anon;
grant execute on function public.delete_player_profile(bigint, bigint) to authenticated;

-- Cho phép Phó chủ nhiệm (co_owner) cũng xóa được tài khoản truy cập thường khỏi CLB (trừ Chủ nhiệm)
create or replace function public.remove_club_member(p_club_id bigint, p_member_id bigint)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_member public.club_members;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  if not (
    public.is_system_admin(auth.uid())
    or public.is_club_owner(p_club_id, auth.uid())
    or public.is_club_co_owner(p_club_id, auth.uid())
  ) then
    raise exception 'forbidden';
  end if;

  select * into v_member
  from public.club_members
  where club_id = p_club_id and id = p_member_id
  for update;

  if v_member.id is null then
    raise exception 'member_not_found';
  end if;

  if v_member.role = 'owner' then
    raise exception 'cannot_remove_owner';
  end if;

  delete from public.team_managers
  where club_id = p_club_id and membership_id = v_member.id;

  if v_member.user_id is not null then
    delete from public.board_tasks
    where club_id = p_club_id and board_member_id in (
      select bm.id from public.club_board_members bm
      join public.player_profiles pp on pp.id = bm.player_id and pp.club_id = p_club_id
      where pp.user_id = v_member.user_id
    );

    delete from public.board_membership_periods
    where club_id = p_club_id and player_id in (
      select id from public.player_profiles
      where club_id = p_club_id and user_id = v_member.user_id
    );

    delete from public.club_board_members
    where club_id = p_club_id and player_id in (
      select id from public.player_profiles
      where club_id = p_club_id and user_id = v_member.user_id
    );

    update public.player_profiles
    set user_id = null
    where club_id = p_club_id and user_id = v_member.user_id;
  end if;

  delete from public.club_members
  where club_id = p_club_id and id = v_member.id;

  insert into public.audit_logs (club_id, actor_id, action, subject_type, subject_id)
  values (p_club_id, auth.uid(), 'member.removed', 'ClubMember', v_member.id);

  return true;
end;
$$;

revoke all on function public.remove_club_member(bigint, bigint) from public, anon;
grant execute on function public.remove_club_member(bigint, bigint) to authenticated;

-- ============================================================================
-- 3. Tùy chọn "Thêm vào danh sách thành viên CLB" (add_to_roster) trên mã mời
-- ============================================================================
alter table public.club_invitations
  add column if not exists add_to_roster boolean not null default false;

drop function if exists public.create_club_invitation(bigint, text, public.club_role, text, jsonb);
drop function if exists public.create_club_invitation(bigint, text, public.club_role);

create or replace function public.create_club_invitation(
  p_club_id bigint,
  p_email text default null,
  p_role public.club_role default 'member',
  p_title text default 'Thành viên',
  p_permissions jsonb default '{}'::jsonb,
  p_add_to_roster boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token text := encode(extensions.gen_random_bytes(24), 'hex');
  v_raw_code text := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
  v_code text := 'INV-' || v_raw_code;
  v_inv public.club_invitations;
  v_actor_role public.club_role := public.club_role(p_club_id);
  v_norm_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
  v_title text := coalesce(nullif(trim(p_title), ''), 'Thành viên');
  v_perms jsonb := coalesce(p_permissions, '{}'::jsonb);
  v_add_to_roster boolean := coalesce(p_add_to_roster, false);
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  if not (
    public.is_system_admin(auth.uid())
    or public.is_club_owner(p_club_id, auth.uid())
    or public.is_club_co_owner(p_club_id, auth.uid())
    or public.has_club_permission(p_club_id, 'can_manage_club', auth.uid())
    or public.has_club_permission(p_club_id, 'can_manage_roster', auth.uid())
    or v_actor_role in ('owner', 'co_owner', 'general_manager', 'hr_manager')
  ) then
    raise exception 'forbidden';
  end if;

  if not exists(select 1 from public.clubs where id = p_club_id and status = 'active' and deleted_at is null) then
    raise exception 'inactive_club';
  end if;

  if v_norm_email is not null then
    if exists(
      select 1 from public.club_members m
      join public.profiles p on p.id = m.user_id
      where m.club_id = p_club_id and m.status = 'active' and lower(p.email) = v_norm_email
    ) then
      raise exception 'already_member';
    end if;
  end if;

  insert into public.club_invitations (
    club_id,
    invited_by,
    email,
    role,
    title,
    permissions,
    add_to_roster,
    invite_code,
    token_hash,
    status,
    expires_at
  ) values (
    p_club_id,
    auth.uid(),
    v_norm_email,
    p_role,
    v_title,
    v_perms,
    v_add_to_roster,
    v_code,
    encode(extensions.digest(v_token, 'sha256'), 'hex'),
    'pending',
    now() + interval '7 days'
  )
  returning * into v_inv;

  return jsonb_build_object(
    'id', v_inv.id,
    'club_id', v_inv.club_id,
    'email', v_inv.email,
    'role', v_inv.role,
    'title', v_inv.title,
    'permissions', v_inv.permissions,
    'add_to_roster', v_inv.add_to_roster,
    'invite_code', v_inv.invite_code,
    'token', v_token,
    'expires_at', v_inv.expires_at
  );
end;
$$;

revoke all on function public.create_club_invitation(bigint, text, public.club_role, text, jsonb, boolean) from public, anon;
grant execute on function public.create_club_invitation(bigint, text, public.club_role, text, jsonb, boolean) to authenticated;

create or replace function public.list_club_invitations(p_club_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows jsonb;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  if not (
    public.is_system_admin(auth.uid())
    or public.is_club_owner(p_club_id, auth.uid())
    or public.is_club_co_owner(p_club_id, auth.uid())
    or public.has_club_permission(p_club_id, 'can_manage_club', auth.uid())
    or public.has_club_permission(p_club_id, 'can_manage_roster', auth.uid())
    or public.club_role(p_club_id) in ('owner', 'co_owner', 'general_manager', 'hr_manager')
  ) then
    raise exception 'forbidden';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', i.id,
        'club_id', i.club_id,
        'email', i.email,
        'role', i.role,
        'title', i.title,
        'permissions', i.permissions,
        'add_to_roster', coalesce(i.add_to_roster, false),
        'invite_code', i.invite_code,
        'status', case
          when i.status = 'pending' and i.expires_at < now() then 'expired'
          else i.status
        end,
        'expires_at', i.expires_at,
        'created_at', i.created_at,
        'accepted_at', i.accepted_at,
        'creator_name', creator.name,
        'accepted_by_name', accepter.name
      )
      order by i.created_at desc
    ),
    '[]'::jsonb
  ) into v_rows
  from public.club_invitations i
  left join public.profiles creator on creator.id = i.invited_by
  left join public.profiles accepter on accepter.id = i.accepted_by
  where i.club_id = p_club_id;

  return v_rows;
end;
$$;

revoke all on function public.list_club_invitations(bigint) from public, anon;
grant execute on function public.list_club_invitations(bigint) to authenticated;

create or replace function public.accept_club_invitation(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_clean text := trim(coalesce(p_token, ''));
  v_hash text;
  v_inv public.club_invitations;
  v_club public.clubs;
  v_user_profile public.profiles;
  v_member public.club_members;
  v_linked_id bigint;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  select * into v_user_profile from public.profiles where id = v_uid;
  if v_user_profile.id is null then
    raise exception 'profile_not_found';
  end if;

  if v_clean ~* 'token=' then
    v_clean := regexp_replace(v_clean, '^.*[?&#]token=([^&#]+).*$', '\1');
  end if;
  v_clean := trim(v_clean);
  if length(v_clean) < 4 or length(v_clean) > 256 then
    raise exception 'invalid_or_expired_invitation';
  end if;

  v_hash := encode(extensions.digest(v_clean, 'sha256'), 'hex');

  select * into v_inv
  from public.club_invitations
  where (
    invite_code = upper(v_clean)
    or token_hash = v_hash
    or invite_code = v_clean
    or token_hash = encode(extensions.digest(upper(v_clean), 'sha256'), 'hex')
  )
  and status = 'pending'
  and expires_at > now()
  order by id desc
  limit 1
  for update;

  if v_inv.id is null then
    raise exception 'invalid_or_expired_invitation';
  end if;

  if exists (
    select 1 from public.club_members
    where club_id = v_inv.club_id and user_id = v_uid and role = 'owner' and status = 'active'
  ) then
    raise exception 'already_owner_cannot_demote';
  end if;

  select * into v_club from public.clubs where id = v_inv.club_id for update;
  if v_club.id is null or v_club.status <> 'active' or v_club.deleted_at is not null then
    raise exception 'inactive_club';
  end if;

  if v_inv.email is not null and trim(v_inv.email) <> '' then
    if lower(v_inv.email) <> lower(v_user_profile.email) and not public.is_system_admin(v_uid) then
      raise exception 'email_mismatch';
    end if;
  end if;

  insert into public.club_members (
    club_id,
    user_id,
    role,
    status,
    title,
    permissions
  ) values (
    v_inv.club_id,
    v_uid,
    v_inv.role,
    'active',
    coalesce(v_inv.title, 'Thành viên'),
    coalesce(v_inv.permissions, '{}'::jsonb)
  )
  on conflict (club_id, user_id) do update set
    role = excluded.role,
    status = 'active',
    title = excluded.title,
    permissions = excluded.permissions,
    updated_at = now()
  returning * into v_member;

  -- Chỉ thêm vào danh sách Thành viên CLB (player_profiles) khi người tạo mã mời tick "Thêm vào danh sách thành viên CLB"
  if coalesce(v_inv.add_to_roster, false) = true then
    select id into v_linked_id
    from public.player_profiles
    where club_id = v_inv.club_id and user_id = v_uid
    limit 1;

    if v_linked_id is null and v_inv.email is not null and trim(v_inv.email) <> '' then
      update public.player_profiles
      set user_id = v_uid
      where id = (
        select p.id
        from public.player_profiles p
        where p.club_id = v_inv.club_id
          and p.user_id is null
          and p.email is not null
          and lower(p.email) = lower(v_inv.email)
        order by p.id asc
        limit 1
      )
      returning id into v_linked_id;
    end if;

    if v_linked_id is null then
      insert into public.player_profiles (
        club_id,
        user_id,
        full_name,
        email,
        status
      ) values (
        v_inv.club_id,
        v_uid,
        coalesce(nullif(trim(v_user_profile.name), ''), coalesce(v_inv.title, 'Thành viên CLB')),
        case
          when exists (
            select 1 from public.player_profiles p
            where p.club_id = v_inv.club_id
              and p.email is not null
              and lower(p.email) = lower(v_user_profile.email)
          ) then null
          else v_user_profile.email
        end,
        'active'
      );
    end if;
  end if;

  update public.club_invitations
  set status = 'accepted',
      accepted_at = now(),
      accepted_by = v_uid,
      updated_at = now()
  where id = v_inv.id;

  insert into public.audit_logs (club_id, actor_id, action, subject_type, subject_id)
  values (v_inv.club_id, v_uid, 'invitation.accepted', 'ClubInvitation', v_inv.id);

  return jsonb_build_object(
    'id', v_inv.club_id,
    'club_name', v_club.name,
    'role', v_member.role,
    'title', v_member.title,
    'permissions', v_member.permissions,
    'add_to_roster', coalesce(v_inv.add_to_roster, false)
  );
end;
$$;

revoke all on function public.accept_club_invitation(text) from public, anon;
grant execute on function public.accept_club_invitation(text) to authenticated;
