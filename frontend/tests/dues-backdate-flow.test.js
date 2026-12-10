import test from 'node:test';
import assert from 'node:assert/strict';
import { monthYearControl } from '../src/components/ui.js';
import { createDuesService } from '../src/services/dues-service.js';
import { state } from '../src/state.js';
import { boardPage } from '../src/views/board-page.js';
import { page } from '../src/pages.js';

test('month and year control permits selecting an earlier year directly', () => {
  const html = monthYearControl('dues_month', 'Tháng bắt đầu áp dụng', '2025-03');
  assert.match(html, /name="dues_month_month"/);
  assert.match(html, /name="dues_month_year"/);
  assert.match(html, /value="2025"/);
  assert.match(html, /value="03" selected/);
  assert.doesNotMatch(html, /type="month"|min="2026/);
});

test('board dues rate can be created or edited in a past month', async () => {
  const calls = [];
  const service = createDuesService({ supabase: {
    rpc: async (name, args) => {
      calls.push([name, args]);
      return { data: { id: args.p_id || 5, effective_month: args.p_effective_month }, error: null };
    },
  } });
  const data = { team_id: 8, amount: 100000, effective_month: '2024-05' };
  await service.handleDuesRequest('/clubs/2/board-dues-rate', 'POST', data, new URLSearchParams(), 2);
  await service.handleDuesRequest('/clubs/2/board-dues-rates/5', 'PATCH', data, new URLSearchParams(), 2);
  assert.deepEqual(calls, [
    ['save_shared_board_dues_rate', { p_club_id: 2, p_team_id: 8, p_amount: 100000, p_effective_month: '2024-05-01', p_id: null }],
    ['save_shared_board_dues_rate', { p_club_id: 2, p_team_id: 8, p_amount: 100000, p_effective_month: '2024-05-01', p_id: 5 }],
  ]);
});

test('club owner sees edit action for an existing board rate', () => {
  Object.assign(state, {
    clubs: [{ id: 2, name: 'CLB', membership_role: 'owner', can_manage_finance: true }],
    clubId: 2, boardSharedRates: [{ id: 5, team_id: 8, team_name: 'Đội A', effective_month: '2024-05-01', amount: 100000 }],
    boardMembers: [], teams: [{ id: 8, name: 'Đội A' }], boardTasks: [], clubMemberships: [],
  });
  assert.match(boardPage(), /data-action="edit-board-shared-rate" data-id="5"/);
});

test('team card shows historical rates even when a newer rate is current', () => {
  Object.assign(state, {
    loading: false, route: 'teams', error: '',
    clubs: [{ id: 2, name: 'CLB', membership_role: 'owner', can_view_finance: true, can_manage_finance: true }],
    clubId: 2,
    teams: [{ id: 8, name: 'Đội A', format: '7', members_count: 0, managers: [],
      monthly_dues: { amount: 200000, effective_month: '2026-01-01' },
      dues_rates: [{ amount: 200000, effective_month: '2026-01-01' }, { amount: 100000, effective_month: '2024-05-01' }],
    }],
  });
  const html = page();
  assert.match(html, /Xem 2 mức quỹ theo tháng/);
  assert.match(html, /Từ 05\/2024/);
  assert.match(html, /Từ 01\/2026/);
});
