import { escapeHtml as e, formatDate, number } from './utils.js';

const money = (value) => `${number(value || 0)} đ`;
const compact = (value) => {
  const n = Number(value) || 0;
  if (Math.abs(n) >= 1_000_000_000) return `${number(Math.round(n / 1_000_000_000))} tỷ`;
  if (Math.abs(n) >= 1_000_000) return `${number(Math.round(n / 1_000_000))} tr`;
  if (Math.abs(n) >= 1_000) return `${number(Math.round(n / 1_000))}k`;
  return number(Math.round(n));
};

export function financeChart(chart, { period, month, year, years }) {
  const totals = new Map();
  for (const row of chart || []) {
    const key = period === 'range'
      ? `${row.period.slice(0, 4)}-Q${Math.ceil(Number(row.period.slice(5, 7)) / 3)}`
      : row.period;
    const value = totals.get(key) || { income: 0, expense: 0 };
    value[row.type] = (value[row.type] || 0) + (Number(row.total) || 0);
    totals.set(key, value);
  }

  const entries = [];
  if (period === 'range') {
    const start = Number(year) - Number(years) + 1;
    for (let y = start; y <= Number(year); y++) {
      for (let q = 1; q <= 4; q++) {
        const key = `${y}-Q${q}`;
        entries.push([key, totals.get(key) || { income: 0, expense: 0 }, `Q${q}/${y}`]);
      }
    }
  } else if (period === 'year') {
    for (let m = 1; m <= 12; m++) {
      const key = `${year}-${String(m).padStart(2, '0')}`;
      entries.push([key, totals.get(key) || { income: 0, expense: 0 }, `T${m}/${year}`]);
    }
  } else {
    const [y, m] = month.split('-').map(Number);
    for (let d = 1; d <= new Date(y, m, 0).getDate(); d++) {
      const key = `${month}-${String(d).padStart(2, '0')}`;
      entries.push([key, totals.get(key) || { income: 0, expense: 0 }, formatDate(key)]);
    }
  }

  const active = entries.filter(([, value]) => value.income || value.expense);
  if (!active.length) return '<p class="muted">Chưa có khoản thu chi trong khoảng thời gian đã chọn.</p>';
  const totalIncome = entries.reduce((sum, [, value]) => sum + value.income, 0);
  const totalExpense = entries.reduce((sum, [, value]) => sum + value.expense, 0);
  const width = Math.max(860, entries.length * (period === 'range' ? 46 : 28) + 100);
  const left = 82;
  const right = width - 24;
  const top = 20;
  const bottom = 232;
  const height = 318;
  const maximum = Math.max(1, ...entries.flatMap(([, value]) => [value.income, value.expense]));
  const magnitude = 10 ** Math.floor(Math.log10(maximum / 4));
  const step = Math.ceil(maximum / 4 / magnitude) * magnitude;
  const ceiling = step * 4;
  const x = (index) => left + index * (right - left) / Math.max(1, entries.length - 1);
  const y = (value) => bottom - value / ceiling * (bottom - top);
  const grid = Array.from({ length: 5 }, (_, i) => {
    const value = step * i;
    const pos = y(value);
    return `<line x1="${left}" x2="${right}" y1="${pos}" y2="${pos}" class="finance-chart-grid"/><text x="${left - 12}" y="${pos + 4}" text-anchor="end" class="finance-axis-text">${e(compact(value))}</text>`;
  }).join('');
  const line = (type) => entries.map(([, value], i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(value[type]).toFixed(1)}`).join(' ');
  const labels = entries.map(([key, value, label], i) => {
    const show = period === 'range' || period === 'year' || i % 5 === 0 || i === entries.length - 1;
    const tooltip = `${label} · Thu: ${money(value.income)} · Chi: ${money(value.expense)}`;
    return `<g><rect x="${x(i) - 12}" y="${top}" width="24" height="${bottom - top}" fill="transparent"><title>${e(tooltip)}</title></rect>${show ? `<text x="${x(i)}" y="${bottom + 18}" transform="rotate(-42 ${x(i)} ${bottom + 18})" text-anchor="end" class="finance-tick-text">${e(label)}</text>` : ''}</g>`;
  }).join('');
  const details = active.map(([, value, label]) => `<tr><td>${e(label)}</td><td class="text-right tabular-nums">${e(money(value.income))}</td><td class="text-right tabular-nums">${e(money(value.expense))}</td></tr>`).join('');

  return `<div class="finance-chart-header"><div class="finance-chart-legend"><span class="finance-series income"><i></i>Thu: <strong>${e(money(totalIncome))}</strong></span><span class="finance-series expense"><i></i>Chi: <strong>${e(money(totalExpense))}</strong></span></div><small class="finance-chart-meta">${active.length}/${entries.length} kỳ có giao dịch · Di chuột lên biểu đồ để xem số tiền</small></div>
    <div class="finance-chart-scroll"><svg class="finance-line-chart" viewBox="0 0 ${width} ${height}" style="min-width:${width}px" role="img" aria-label="Biểu đồ đường thu và chi theo ${period === 'range' ? 'quý' : period === 'year' ? 'tháng' : 'ngày'}">${grid}<path d="${line('income')}" class="finance-series-line income"/><path d="${line('expense')}" class="finance-series-line expense"/>${labels}</svg></div>
    <details class="finance-chart-details"><summary>Xem bảng số liệu (${active.length} kỳ)</summary><div class="table-wrap"><table><thead><tr><th>Thời gian</th><th class="text-right">Thu</th><th class="text-right">Chi</th></tr></thead><tbody>${details}</tbody></table></div></details>`;
}
