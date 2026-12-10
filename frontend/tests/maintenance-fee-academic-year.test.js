import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { currentAcademicYear, statusLabel } from '../src/utils.js';
import { parseMembers, buildMembersWorkbook, buildDuesExportWorkbook } from '../src/spreadsheets.js';
import { duesPage, getFilteredDuesRows } from '../src/dues-page.js';
import { createDuesController } from '../src/controllers/dues-controller.js';
import { state } from '../src/state.js';
import { createDuesService } from '../src/services/dues-service.js';
import { createRosterService } from '../src/services/roster-service.js';

test('currentAcademicYear accurately calculates school year for Sept-May cycle', () => {
  // Month is 0-indexed in Date (0 = Jan, 4 = May, 8 = Sept, 11 = Dec)
  assert.equal(currentAcademicYear(new Date(2026, 4, 15)), '2025-2026'); // May 2026 -> 2025-2026
  assert.equal(currentAcademicYear(new Date(2025, 8, 1)), '2025-2026');  // Sept 2025 -> 2025-2026
  assert.equal(currentAcademicYear(new Date(2025, 11, 31)), '2025-2026'); // Dec 2025 -> 2025-2026
  assert.equal(currentAcademicYear(new Date(2026, 0, 10)), '2025-2026'); // Jan 2026 -> 2025-2026
  assert.equal(currentAcademicYear(new Date(2026, 7, 20)), '2025-2026'); // Aug 2026 -> 2025-2026
  assert.equal(currentAcademicYear(new Date(2026, 8, 1)), '2026-2027');  // Sept 2026 -> 2026-2027
});

test('statusLabel correctly translates graduated and inactive statuses', () => {
  assert.equal(statusLabel('graduated'), 'Đã ra trường');
  assert.equal(statusLabel('inactive'), 'Tạm ngưng');
  assert.equal(statusLabel('active'), 'Đang hoạt động');
  assert.equal(statusLabel('injured'), 'Chấn thương');
});

test('duesPage displays maintenance fee settings, amount, and suspended badges', () => {
  Object.assign(state, {
    clubs: [{
      id: 1,
      membership_role: 'owner',
      can_view_finance: true,
      can_manage_finance: true,
      maintenance_fee: 75000,
    }],
    clubId: 1,
    duesMonth: '2026-05',
    duesSearch: '',
    duesTeam: '',
    duesStatus: '',
    duesDirection: 'asc',
    teams: [{ id: 10, name: 'Đội 1' }],
    dues: [
      {
        player_id: 101,
        name: 'Trần Bình',
        date_of_birth: '2001-05-10',
        email: 'binh@test.com',
        notes: '',
        status: 'inactive',
        total: 75000,
        teams: [
          {
            team_id: 10,
            name: 'Đội 1',
            amount: 75000,
            status: 'debt',
            is_maintenance: true,
          },
        ],
      },
    ],
  });

  const html = duesPage();
  assert.match(html, /Cài đặt phí duy trì/);
  assert.match(html, /75\.000 đ\/tháng/);
  assert.match(html, /Trần Bình/);
  assert.match(html, />Tạm ngưng<\/span>/);
  assert.match(html, />\(Phí duy trì\)<\/div>/);
  assert.doesNotMatch(html, /name="team_id"/);
  assert.match(html, /data-action="export-dues"/);
  assert.match(html, /data-action="import-dues"/);
  assert.match(html, /data-action="record-dues" data-id="101"/);
});

test('duesPage merges a member in 2 teams into 1 row with combined monthly total, breakdown, no team filter, and Excel export', async () => {
  Object.assign(state, {
    clubs: [{ id: 1, membership_role: 'treasurer', can_view_finance: true, can_manage_finance: true, maintenance_fee: 50000 }],
    clubId: 1,
    duesMonth: '2026-11',
    duesSearch: '',
    duesStatus: '',
    duesDirection: 'asc',
    teams: [{ id: 10, name: 'Futsal Đội Lớn' }, { id: 11, name: 'UIT Sân 11' }],
    dues: [
      {
        player_id: 1,
        name: 'Nguyễn Chí Bảo',
        date_of_birth: '2005-06-17',
        email: 'bao@uit.edu.vn',
        status: 'active',
        teams: [
          { team_id: 10, name: 'Futsal Đội Lớn', amount: 150000, status: 'debt' },
          { team_id: 11, name: 'UIT Sân 11', amount: 150000, status: 'debt' },
        ],
      },
    ],
  });

  const html = duesPage();
  const rowMatches = html.match(/Nguyễn Chí Bảo/g) || [];
  assert.equal(rowMatches.length, 1, '1 member in 2 teams must render as exactly 1 merged row');
  assert.match(html, /Futsal Đội Lớn \+ UIT Sân 11/);
  assert.match(html, /300\.000 đ/);
  assert.match(html, /Futsal Đội Lớn: 150\.000 đ \+ UIT Sân 11: 150\.000 đ/);
  assert.doesNotMatch(html, /name="team_id"/);

  const exportRows = getFilteredDuesRows();
  const book = await buildDuesExportWorkbook(exportRows, '2026-11');
  const sheet = book.worksheets[0];
  assert.equal(sheet.getRow(2).getCell(2).value, 'Nguyễn Chí Bảo');
  assert.equal(sheet.getRow(2).getCell(5).value, 'Futsal Đội Lớn + UIT Sân 11');
  assert.equal(sheet.getRow(2).getCell(7).value, 300000);
});

test('duesService passes p_team_id when recording dues for a specific team', async () => {
  let captured = null;
  const duesService = createDuesService({
    supabase: {
      async rpc(fn, args) {
        captured = { fn, args };
        return { data: { player_id: args.p_player_id, team_id: args.p_team_id, amount: 150000 }, error: null };
      },
    },
  });

  const res = await duesService.handleDuesRequest(
    '/clubs/1/dues',
    'POST',
    {
      player_id: 55,
      team_id: 12,
      month: '2026-11',
      months: 1,
      status: 'paid',
      idempotency_key: '11111111-1111-4111-8111-111111111111',
    },
    new URLSearchParams(),
    1
  );

  assert.equal(captured.fn, 'record_player_dues');
  assert.equal(captured.args.p_team_id, 12);
  assert.equal(res.data.team_id, 12);
});

test('parseMembers supports 8-column format and buildMembersWorkbook exports club activity_start_date', async () => {
  const headers = ['full_name', 'email', 'phone', 'date_of_birth', 'position', 'preferred_foot', 'status', 'notes'];
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Thanh vien');
  sheet.addRow(headers);
  sheet.addRow(['Lê Cường', 'cuong@test.com', '0901234567', '2002-03-15', 'PIVOT', 'left', 'graduated', 'Đã tốt nghiệp']);
  const buf = await book.xlsx.writeBuffer();
  const file = { name: 'members.xlsx', size: buf.byteLength, arrayBuffer: async () => buf };

  const parsed = await parseMembers(file);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].full_name, 'Lê Cường');
  assert.equal(parsed[0].status, 'graduated');

  // Test buildMembersWorkbook exports activity_start_date
  const exportBook = await buildMembersWorkbook(parsed, '', { activity_start_date: '2025-09-01' });
  const exportSheet = exportBook.worksheets[0];
  const row1 = exportSheet.getRow(1).values.slice(1);
  assert.ok(row1.includes('Ngày bắt đầu hoạt động CLB'));
  const row2 = exportSheet.getRow(2);
  assert.equal(row2.getCell(row1.length).value, '01/09/2025');
});

test('duesService charges maintenance fee for inactive members and skips graduated members', async () => {
  const mockSupabase = {
    from(table) {
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        in() {
          return this;
        },
        not() {
          return this;
        },
        lte() {
          return this;
        },
        order() {
          return this;
        },
        is() {
          return this;
        },
        async maybeSingle() {
          if (table === 'clubs') {
            return { data: { maintenance_fee: 60000 }, error: null };
          }
          return { data: null, error: null };
        },
        then(resolve) {
          if (table === 'team_dues_entries') {
            resolve({ data: [], error: null });
          } else if (table === 'team_players') {
            resolve({
              data: [
                {
                  team_id: 1,
                  player_id: 201,
                  player: { id: 201, full_name: 'Người Active', status: 'active' },
                  team: { id: 1, name: 'Đội A' },
                },
                {
                  team_id: 1,
                  player_id: 202,
                  player: { id: 202, full_name: 'Người Inactive', status: 'inactive' },
                  team: { id: 1, name: 'Đội A' },
                },
                {
                  team_id: 1,
                  player_id: 203,
                  player: { id: 203, full_name: 'Người Graduated', status: 'graduated' },
                  team: { id: 1, name: 'Đội A' },
                },
              ],
              error: null,
            });
          } else if (table === 'player_profiles') {
            resolve({ data: [], error: null });
          } else if (table === 'teams') {
            resolve({ data: [{ id: 1, name: 'Đội A' }], error: null });
          } else if (table === 'team_dues_rates') {
            resolve({
              data: [{ team_id: 1, effective_month: '2026-01-01', amount: 150000 }],
              error: null,
            });
          } else if (table === 'club_board_members') {
            resolve({ data: [], error: null });
          } else if (table === 'shared_board_dues_rates') {
            resolve({ data: [], error: null });
          } else if (table === 'board_dues_rates') {
            resolve({ data: [], error: null });
          } else {
            resolve({ data: [], error: null });
          }
        },
      };
    },
  };

  const duesService = createDuesService({ supabase: mockSupabase });
  const result = await duesService.getDues(1, new URLSearchParams('month=2026-05'));
  const rows = result.data;

  // Active member pays standard rate (150,000)
  const active = rows.find((r) => r.player_id === 201);
  assert.ok(active);
  assert.equal(active.total, 150000);
  assert.equal(active.teams[0].amount, 150000);
  assert.equal(active.teams[0].is_maintenance, false);

  // Inactive member pays maintenance fee (60,000)
  const inactive = rows.find((r) => r.player_id === 202);
  assert.ok(inactive);
  assert.equal(inactive.total, 60000);
  assert.equal(inactive.teams[0].amount, 60000);
  assert.equal(inactive.teams[0].is_maintenance, true);

  // Graduated member is NOT charged dues
  const graduated = rows.find((r) => r.player_id === 203);
  assert.equal(graduated, undefined);
});

test('rosterService filters members without academic_year requirement', async () => {
  const mockMembers = [
    { id: 1, full_name: 'SV Năm 1', status: 'active', team_players: [] },
    { id: 2, full_name: 'SV Năm 2', status: 'inactive', team_players: [] },
    { id: 3, full_name: 'SV Năm 3', status: 'graduated', team_players: [] },
  ];

  const mockSupabase = {
    from() {
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        order() {
          return this;
        },
        range() {
          return this;
        },
        then(resolve) {
          resolve({ data: mockMembers, count: mockMembers.length, error: null });
        },
      };
    },
  };

  const rosterService = createRosterService({ supabase: mockSupabase });
  const res = await rosterService.members(1, new URLSearchParams('status=active'));
  assert.equal(res.data.length, 1);
  assert.equal(res.data[0].full_name, 'SV Năm 1');
});

test('duesPage paginates 55 members at 15 per page (1 / 4) and saving record/correct dues preserves page and scroll', async () => {
  const members55 = Array.from({ length: 55 }, (_, i) => ({
    player_id: i + 1,
    name: `Thành viên ${String(i + 1).padStart(2, '0')}`,
    date_of_birth: '2004-01-15',
    email: null,
    status: 'active',
    teams: [{ team_id: 10, name: 'Đội 1', amount: 150000, status: 'debt' }],
  }));

  Object.assign(state, {
    clubs: [{ id: 1, membership_role: 'treasurer', can_view_finance: true, can_manage_finance: true }],
    clubId: 1,
    duesMonth: '2026-11',
    duesSearch: '',
    duesStatus: '',
    duesDirection: 'asc',
    duesPage: 1,
    dues: members55,
  });

  const page1Html = duesPage();
  assert.match(page1Html, /55 thành viên/);
  assert.match(page1Html, /1 \/ 4/);
  assert.match(page1Html, /data-action="dues-prev"[^>]*disabled/);
  assert.doesNotMatch(page1Html, /data-action="dues-next"[^>]*disabled/);
  assert.equal((page1Html.match(/data-action="correct-dues"/g) || []).length, 15);
  assert.equal(getFilteredDuesRows().length, 55);

  const loadViewCalls = [];
  const renderCalls = [];
  let submittedHandler = null;
  const ctrl = createDuesController({
    state,
    currentClub: () => state.clubs[0],
    requirePermission: () => true,
    e: (v) => String(v ?? ''),
    number: (v) => String(v ?? 0),
    select: () => '<select></select>',
    field: () => '<input min="0" max="999">',
    base: (s = '') => `/clubs/1${s}`,
    api: {
      post: async () => ({ data: {} }),
      patch: async () => ({ data: {} }),
    },
    dialog: (_t, _d, _f, onSubmit) => {
      submittedHandler = onSubmit;
      return true;
    },
    submit: async (_form, _kind, fn) => {
      await fn({ months: 1, status: 'paid', reason: 'Đã chuyển khoản' });
      return true;
    },
    loadView: async (opts) => {
      loadViewCalls.push(opts);
    },
    render: (opts) => {
      renderCalls.push(opts);
    },
    toast: () => {},
  });

  await ctrl.handleAction('dues-next', { dataset: {} });
  await ctrl.handleAction('dues-next', { dataset: {} });
  assert.equal(state.duesPage, 3);
  assert.deepEqual(renderCalls.at(-1), { preserveScroll: true });

  const page3Html = duesPage();
  assert.match(page3Html, /3 \/ 4/);

  await ctrl.handleAction('record-dues', { dataset: { id: '35' } });
  await submittedHandler({ dataset: {} });
  assert.equal(state.duesPage, 3, 'record-dues must keep user on page 3');
  assert.deepEqual(loadViewCalls.at(-1), { preserveScroll: true });

  await ctrl.handleAction('correct-dues', { dataset: { id: '35' } });
  await submittedHandler({ dataset: {} });
  assert.equal(state.duesPage, 3, 'correct-dues must keep user on page 3');
  assert.deepEqual(loadViewCalls.at(-1), { preserveScroll: true });
});
