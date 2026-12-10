import test from 'node:test';
import assert from 'node:assert/strict';
import { financeChart } from '../src/finance-chart.js';
import { financePage } from '../src/finance-page.js';
import { createFinanceService } from '../src/services/finance-service.js';
import { state } from '../src/state.js';

test('finance chart renders accessible paired column bars across multi-year quarters, months, and days', () => {
  const html = financeChart([
    { period: '2021-01', type: 'income', total: 10 },
    { period: '2021-02', type: 'income', total: 20 },
    { period: '2021-03', type: 'expense', total: 4 },
    { period: '2022-12', type: 'income', total: 8 },
  ], { period: 'range', month: '2022-12', year: '2022', years: '2' });
  assert.match(html, /Q1\/2021/);
  assert.match(html, /Q4\/2022/);
  assert.match(html, /Thu: <strong>38 đ<\/strong>/);
  assert.match(html, /Chi: <strong>4 đ<\/strong>/);
  assert.match(html, /Chênh lệch: <strong[^>]*>\+34 đ<\/strong>/);
  assert.match(html, /class="finance-bar income"/);
  assert.match(html, /class="finance-bar expense"/);
  assert.doesNotMatch(html, /finance-series-line/);
});

test('finance page shows year-only range and current lock status', () => {
  Object.assign(state, {
    clubs: [{ id: 1, can_view_finance: true, can_manage_finance: true }], clubId: 1,
    financePeriod: 'range', financeMonth: '2022-12', financeYear: '2022', financeYears: '5', financeLockYear: '2021',
    finance: { summary: {}, data: [], chart: [], meta: {}, closedYears: [{ year: 2021, closed_at: '2022-01-01T00:00:00Z' }] },
  });
  const html = financePage();
  assert.match(html, /name="years" min="2" max="10"/);
  assert.match(html, /Năm 2021: Đã khóa sổ/);
  assert.match(html, /page-actions[\s\S]*data-action="toggle-finance-year"[\s\S]*Mở khóa sổ 2021[\s\S]*data-action="export-finance"[\s\S]*data-action="import-finance"/);
  assert.match(html, /Thu trừ chi trong kỳ/);
});

test('finance service routes year closing to the protected RPC', async () => {
  const calls = [];
  const service = createFinanceService({
    supabase: { rpc: async (name, args) => { calls.push([name, args]); return { data: { year: args.p_year, closed: args.p_closed }, error: null }; } },
    authService: {},
  });
  const result = await service.handleFinanceRequest('/clubs/7/finance/years/2021/close', 'POST', { closed: true }, new URLSearchParams(), 7);
  assert.deepEqual(calls, [['set_finance_year_closed', { p_club_id: 7, p_year: 2021, p_closed: true }]]);
  assert.deepEqual(result.data, { year: 2021, closed: true });
});
