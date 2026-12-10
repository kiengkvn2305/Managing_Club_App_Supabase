import test from 'node:test';
import assert from 'node:assert/strict';
import { earliestDuesMonth, vietnamToday } from '../src/utils.js';
import { createRosterService } from '../src/services/roster-service.js';

test('team dues month follows the before-day-3 rule, including December rollover', () => {
  assert.equal(earliestDuesMonth('2026-12-02'), '2026-12');
  assert.equal(earliestDuesMonth('2026-12-03'), '2027-01');
  assert.equal(earliestDuesMonth('2026-06-10'), '2026-07');
});

test('team details save through one atomic RPC', async () => {
  const calls = [];
  const service = createRosterService({
    supabase: {
      rpc: async (name, args) => {
        calls.push([name, args]);
        return { data: { id: 9, name: args.p_name, format: args.p_format }, error: null };
      },
      from: () => { throw new Error('Unexpected direct table write'); },
    },
    authService: {},
  });
  const month = earliestDuesMonth();
  const result = await service.handleRosterRequest('/clubs/3/teams/9', 'PATCH', {
    name: 'Đội mới', format: '7', membership_ids: [12, 13], dues_amount: '150000', dues_month: month,
  }, new URLSearchParams(), 3, {});
  assert.equal(result.data.name, 'Đội mới');
  assert.deepEqual(calls, [['save_team_details', {
    p_club_id: 3, p_team_id: 9, p_name: 'Đội mới', p_format: '7',
    p_membership_ids: [12, 13], p_dues_amount: 150000,
    p_dues_month: `${month}-01`, p_captain_id: null, p_update_captain: false,
  }]]);
});

test('invalid dues month stops team update before the RPC is called', async () => {
  let called = false;
  const service = createRosterService({
    supabase: { rpc: async () => { called = true; return { data: {}, error: null }; } },
    authService: {},
  });
  const [year, month] = vietnamToday().split('-').map(Number);
  const pastMonth = `${year - 1}-${String(month).padStart(2, '0')}`;
  await assert.rejects(
    service.handleRosterRequest('/clubs/3/teams/9', 'PATCH', {
      name: 'Đội mới', format: '7', dues_amount: '150000', dues_month: pastMonth,
    }, new URLSearchParams(), 3, {}),
    /Tháng áp dụng không hợp lệ/
  );
  assert.equal(called, false);
});
