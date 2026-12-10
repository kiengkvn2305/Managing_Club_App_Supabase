import test from 'node:test';
import assert from 'node:assert/strict';
import { monthStart } from '../src/utils.js';
import { createRosterService } from '../src/services/roster-service.js';
import { createDuesService } from '../src/services/dues-service.js';

test('team dues rates accept a past month but reject invalid month values', () => {
  assert.equal(monthStart('2025-02'), '2025-02-01');
  assert.equal(monthStart('2025-02-01'), '2025-02-01');
  assert.equal(monthStart('2025-13'), null);
  assert.equal(monthStart('2025-02-15'), null);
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
  const month = '2025-01';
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

test('invalid month stops team update before the RPC is called', async () => {
  let called = false;
  const service = createRosterService({
    supabase: { rpc: async () => { called = true; return { data: {}, error: null }; } },
    authService: {},
  });
  await assert.rejects(
    service.handleRosterRequest('/clubs/3/teams/9', 'PATCH', {
      name: 'Đội mới', format: '7', dues_amount: '150000', dues_month: '2025-13',
    }, new URLSearchParams(), 3, {}),
    /Tháng áp dụng mức quỹ không hợp lệ/
  );
  assert.equal(called, false);
});

test('dedicated team dues rate editor also accepts an earlier month', async () => {
  let saved;
  const chain = {
    upsert: (value) => { saved = value; return chain; },
    select: () => chain,
    single: async () => ({ data: saved, error: null }),
  };
  const service = createDuesService({ supabase: {
    from: (table) => { assert.equal(table, 'team_dues_rates'); return chain; },
  } });
  const result = await service.handleDuesRequest('/clubs/3/teams/9/dues-rate', 'PATCH', {
    dues_amount: '150000', dues_month: '2025-01',
  }, new URLSearchParams(), 3);
  assert.equal(result.data.effective_month, '2025-01-01');
  assert.equal(result.data.amount, 150000);
});
