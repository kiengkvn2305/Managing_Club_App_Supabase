import { escapeHtml as e, formatDate, number } from './utils.js';

const money = (value) => `${number(value || 0)} đ`;

function compactMoney(value) {
  const n = Math.abs(Number(value) || 0);
  const sign = Number(value) < 0 ? '-' : '';
  if (n === 0) return '0';
  if (n >= 1_000_000_000) {
    const v = (n / 1_000_000_000).toFixed(n % 1_000_000_000 === 0 ? 0 : 1).replace(/\.0$/, '').replace('.', ',');
    return `${sign}${v} tỷ`;
  }
  if (n >= 1_000_000) {
    const v = (n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1).replace(/\.0$/, '').replace('.', ',');
    return `${sign}${v} tr`;
  }
  if (n >= 10_000) {
    return `${sign}${number(Math.round(n / 1_000))}k`;
  }
  return `${sign}${number(Math.round(n))}`;
}

export function financeChart(chart, { period, month, year, years }) {
  const totals = new Map();
  for (const row of chart || []) {
    const key =
      period === 'range'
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
        entries.push([key, totals.get(key) || { income: 0, expense: 0 }, `Q${q}/${y}`, `Q${q}/${y}`]);
      }
    }
  } else if (period === 'year') {
    for (let m = 1; m <= 12; m++) {
      const key = `${year}-${String(m).padStart(2, '0')}`;
      entries.push([key, totals.get(key) || { income: 0, expense: 0 }, `Tháng ${m}/${year}`, `T${m}`]);
    }
  } else {
    const [y, m] = String(month || '2026-01').split('-').map(Number);
    const days = new Date(y, m, 0).getDate();
    for (let d = 1; d <= days; d++) {
      const dd = String(d).padStart(2, '0');
      const key = `${month}-${dd}`;
      entries.push([key, totals.get(key) || { income: 0, expense: 0 }, formatDate(key), dd]);
    }
  }

  const active = entries.filter(([, value]) => value.income > 0 || value.expense > 0);
  if (!active.length) {
    return '<p class="muted">Chưa có khoản thu chi trong khoảng thời gian đã chọn.</p>';
  }

  const totalIncome = entries.reduce((sum, [, value]) => sum + value.income, 0);
  const totalExpense = entries.reduce((sum, [, value]) => sum + value.expense, 0);
  const netFlow = totalIncome - totalExpense;

  const slotMin = period === 'year' ? 62 : period === 'range' ? 58 : 26;
  const width = Math.max(840, entries.length * slotMin + 108);
  const left = 78;
  const right = width - 22;
  const top = 28;
  const bottom = 236;
  const rotateTicks = period === 'range' && entries.length > 12;
  const height = rotateTicks ? 302 : 276;
  const plotWidth = right - left;
  const plotHeight = bottom - top;

  const maximum = Math.max(1, ...entries.flatMap(([, value]) => [value.income, value.expense]));
  const power = 10 ** Math.floor(Math.log10(maximum));
  const scaled = maximum / power;
  const ceiling =
    (scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 2.5 ? 2.5 : scaled <= 4 ? 4 : scaled <= 5 ? 5 : scaled <= 8 ? 8 : 10) *
    power;

  const slotWidth = plotWidth / Math.max(1, entries.length);
  const barWidth =
    period === 'year'
      ? Math.min(22, Math.max(12, slotWidth * 0.32))
      : period === 'range'
        ? Math.min(20, Math.max(10, slotWidth * 0.32))
        : Math.min(11, Math.max(5.5, slotWidth * 0.36));
  const barGap = period === 'month' ? 2 : 4;
  const y = (value) => bottom - (value / ceiling) * plotHeight;

  const grid = Array.from({ length: 5 }, (_, i) => {
    const value = (ceiling * i) / 4;
    const pos = y(value);
    return `
      <line x1="${left}" x2="${right}" y1="${pos.toFixed(1)}" y2="${pos.toFixed(1)}" class="finance-chart-grid ${i === 0 ? 'baseline' : ''}"/>
      <text x="${left - 10}" y="${(pos + 4).toFixed(1)}" text-anchor="end" class="finance-axis-text">${e(compactMoney(value))}</text>
    `;
  }).join('');

  let peakVal = 0;
  let peakIndex = -1;
  entries.forEach(([, v], idx) => {
    const m = Math.max(v.income, v.expense);
    if (m > peakVal) {
      peakVal = m;
      peakIndex = idx;
    }
  });

  const showDirectValues = period === 'year' || (period === 'range' && entries.length <= 16) || active.length <= 8;

  const bars = entries
    .map(([, value, fullLabel, shortTick], i) => {
      const slotX = left + slotWidth * i;
      const centerX = slotX + slotWidth / 2;
      const hasIncome = value.income > 0;
      const hasExpense = value.expense > 0;
      const hasActivity = hasIncome || hasExpense;
      const diff = value.income - value.expense;
      const tooltip = `${fullLabel} · Thu: ${money(value.income)} · Chi: ${money(value.expense)} · Chênh lệch: ${diff > 0 ? '+' : ''}${money(diff)}`;

      const incH = hasIncome ? Math.max(5, bottom - y(value.income)) : 0;
      const expH = hasExpense ? Math.max(5, bottom - y(value.expense)) : 0;

      const incX =
        hasIncome && hasExpense
          ? centerX - barWidth - barGap / 2
          : centerX - barWidth / 2;
      const expX =
        hasIncome && hasExpense
          ? centerX + barGap / 2
          : centerX - barWidth / 2;

      const showTick =
        period !== 'month' ||
        i === 0 ||
        i === entries.length - 1 ||
        (i + 1) % 5 === 0 ||
        (hasActivity && active.length <= 10);

      const topY = Math.min(hasIncome ? bottom - incH : bottom, hasExpense ? bottom - expH : bottom);
      const valueCallout =
        hasActivity && (showDirectValues || i === peakIndex)
          ? `<text x="${centerX.toFixed(1)}" y="${Math.max(14, topY - 6).toFixed(1)}" text-anchor="middle" class="finance-bar-value">${e(compactMoney(Math.max(value.income, value.expense)))}</text>`
          : '';

      const tickMarkup = showTick
        ? rotateTicks
          ? `<text x="${centerX.toFixed(1)}" y="${bottom + 16}" transform="rotate(-35 ${centerX.toFixed(1)} ${bottom + 16})" text-anchor="end" class="finance-tick-text ${hasActivity ? 'is-active' : ''}">${e(shortTick)}</text>`
          : `<text x="${centerX.toFixed(1)}" y="${bottom + 20}" text-anchor="middle" class="finance-tick-text ${hasActivity ? 'is-active' : ''}">${e(shortTick)}</text>`
        : '';

      return `
        <g class="finance-bar-group ${hasActivity ? 'is-active' : ''}">
          <rect x="${slotX.toFixed(1)}" y="${top}" width="${slotWidth.toFixed(1)}" height="${plotHeight}" rx="4" class="finance-slot-hit">
            <title>${e(tooltip)}</title>
          </rect>
          ${
            hasActivity
              ? ''
              : `<line x1="${centerX.toFixed(1)}" x2="${centerX.toFixed(1)}" y1="${bottom - 3}" y2="${bottom}" class="finance-zero-tick"/>`
          }
          ${
            incH > 0
              ? `<rect x="${incX.toFixed(1)}" y="${(bottom - incH).toFixed(1)}" width="${barWidth.toFixed(1)}" height="${incH.toFixed(1)}" rx="3.5" class="finance-bar income"><title>${e(fullLabel)} · Thu: ${e(money(value.income))}</title></rect>`
              : ''
          }
          ${
            expH > 0
              ? `<rect x="${expX.toFixed(1)}" y="${(bottom - expH).toFixed(1)}" width="${barWidth.toFixed(1)}" height="${expH.toFixed(1)}" rx="3.5" class="finance-bar expense"><title>${e(fullLabel)} · Chi: ${e(money(value.expense))}</title></rect>`
              : ''
          }
          ${valueCallout}
          ${tickMarkup}
        </g>
      `;
    })
    .join('');

  const details = active
    .map(([, value, fullLabel]) => {
      const diff = value.income - value.expense;
      return `<tr><td>${e(fullLabel)}</td><td class="text-right tabular-nums">${e(money(value.income))}</td><td class="text-right tabular-nums">${e(money(value.expense))}</td><td class="text-right tabular-nums ${diff < 0 ? 'text-danger' : 'text-green'}">${diff > 0 ? '+' : ''}${e(money(diff))}</td></tr>`;
    })
    .join('');

  return `
    <div class="finance-chart-header">
      <div class="finance-chart-legend">
        <span class="finance-series income"><i></i>Thu: <strong>${e(money(totalIncome))}</strong></span>
        <span class="finance-series expense"><i></i>Chi: <strong>${e(money(totalExpense))}</strong></span>
        <span class="finance-series net">Chênh lệch: <strong class="${netFlow < 0 ? 'text-danger' : 'text-green'}">${netFlow > 0 ? '+' : ''}${e(money(netFlow))}</strong></span>
      </div>
      <small class="finance-chart-meta">${active.length}/${entries.length} kỳ có phát sinh · Chạm hoặc di chuột vào cột để xem chi tiết</small>
    </div>
    <div class="finance-chart-scroll">
      <svg class="finance-bar-chart" viewBox="0 0 ${width} ${height}" style="min-width:${width}px" role="img" aria-label="Biểu đồ cột thu và chi theo ${period === 'range' ? 'quý' : period === 'year' ? 'tháng' : 'ngày'}">
        ${grid}
        ${bars}
      </svg>
    </div>
    <details class="finance-chart-details">
      <summary>Xem bảng số liệu chi tiết (${active.length} kỳ có giao dịch)</summary>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Thời gian</th>
              <th class="text-right">Thu</th>
              <th class="text-right">Chi</th>
              <th class="text-right">Chênh lệch</th>
            </tr>
          </thead>
          <tbody>${details}</tbody>
        </table>
      </div>
    </details>
  `;
}
