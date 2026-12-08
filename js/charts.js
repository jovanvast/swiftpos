// js/charts.js — lightweight SVG charts (offline, theme-aware)

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function cssVar(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function emptyChart(host, msg = "No data in this range.") {
  if (!host) return;
  host.innerHTML = `<div class="chart-empty">${esc(msg)}</div>`;
}

function themeColors() {
  return {
    accent:  cssVar("--accent", "#4fa8ff"),
    success: cssVar("--success", "#3dd68c"),
    warning: cssVar("--warning", "#f5a623"),
    danger:  cssVar("--danger", "#f25656"),
    muted:   cssVar("--muted", "#7090b0"),
    text:    cssVar("--text", "#edf2f9"),
    border:  cssVar("--border", "#2e3f54"),
    surface: cssVar("--surface2", "#1c2433"),
  };
}

/** Vertical bar chart: items = [{ label, value }] */
export function renderBarChart(host, items, { formatValue } = {}) {
  if (!host) return;
  if (!items?.length || !items.some(i => i.value > 0)) {
    emptyChart(host);
    return;
  }

  const c = themeColors();
  const fmt = formatValue || (v => String(Math.round(v)));
  const max = Math.max(...items.map(i => i.value), 1);
  const W = 480, H = 200;
  const padL = 8, padR = 8, padT = 16, padB = 36;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const gap = Math.min(8, plotW / items.length * 0.2);
  const barW = Math.max(4, (plotW - gap * (items.length + 1)) / items.length);

  // Sparse x labels when many days
  const labelEvery = items.length > 14 ? Math.ceil(items.length / 7) : 1;

  let bars = "";
  items.forEach((item, i) => {
    const h = (item.value / max) * plotH;
    const x = padL + gap + i * (barW + gap);
    const y = padT + plotH - h;
    const title = `${esc(item.label)}: ${esc(fmt(item.value))}`;
    bars += `<rect class="chart-bar" x="${x}" y="${y}" width="${barW}" height="${Math.max(h, 1)}"
      rx="3" fill="${c.accent}" opacity="0.9"><title>${title}</title></rect>`;
    if (i % labelEvery === 0 || i === items.length - 1) {
      const lx = x + barW / 2;
      bars += `<text x="${lx}" y="${H - 10}" text-anchor="middle" class="chart-axis-label">${esc(item.short || item.label)}</text>`;
    }
  });

  host.innerHTML = `
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Revenue over time">
      <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}"
        stroke="${c.border}" stroke-width="1"/>
      ${bars}
    </svg>
    <div class="chart-caption">Peak ${esc(fmt(max))}</div>`;
}

/** Horizontal bars: items = [{ label, value }] */
export function renderHBarChart(host, items, { formatValue, color } = {}) {
  if (!host) return;
  if (!items?.length || !items.some(i => i.value > 0)) {
    emptyChart(host);
    return;
  }

  const c = themeColors();
  const fill = color || c.accent;
  const fmt = formatValue || (v => String(Math.round(v)));
  const max = Math.max(...items.map(i => i.value), 1);
  const rowH = 28;
  const W = 480;
  const labelW = 120, gap = 8, barMax = W - labelW - gap - 70;
  const H = items.length * rowH + 8;

  let rows = "";
  items.forEach((item, i) => {
    const y = i * rowH + 4;
    const bw = Math.max(2, (item.value / max) * barMax);
    const name = item.label.length > 18 ? item.label.slice(0, 17) + "…" : item.label;
    rows += `
      <text x="0" y="${y + 14}" class="chart-axis-label chart-hbar-label">${esc(name)}</text>
      <rect x="${labelW}" y="${y + 4}" width="${bw}" height="16" rx="4" fill="${fill}" opacity="0.9">
        <title>${esc(item.label)}: ${esc(fmt(item.value))}</title>
      </rect>
      <text x="${labelW + bw + 6}" y="${y + 15}" class="chart-axis-label">${esc(fmt(item.value))}</text>`;
  });

  host.innerHTML = `
    <svg class="chart-svg chart-svg-hbar" viewBox="0 0 ${W} ${H}" role="img" aria-label="Top products">
      ${rows}
    </svg>`;
}

/**
 * Donut chart: slices = [{ label, value, color? }]
 * centerLabel / centerSub optional
 */
export function renderDonutChart(host, slices, { formatValue, centerLabel, centerSub } = {}) {
  if (!host) return;
  const data = (slices || []).filter(s => s.value > 0);
  if (!data.length) {
    emptyChart(host);
    return;
  }

  const c = themeColors();
  const palette = [c.accent, c.success, c.warning, c.danger, c.muted, "#9b7bff", "#2dd4bf"];
  const fmt = formatValue || (v => String(Math.round(v)));
  const total = data.reduce((a, s) => a + s.value, 0);
  const size = 180;
  const cx = size / 2, cy = size / 2;
  const R = 72, r = 44;

  let angle = -Math.PI / 2;
  let paths = "";
  data.forEach((s, i) => {
    const sweep = (s.value / total) * Math.PI * 2;
    const a0 = angle;
    const a1 = angle + sweep;
    angle = a1;
    const large = sweep > Math.PI ? 1 : 0;
    const x0 = cx + R * Math.cos(a0), y0 = cy + R * Math.sin(a0);
    const x1 = cx + R * Math.cos(a1), y1 = cy + R * Math.sin(a1);
    const xi0 = cx + r * Math.cos(a0), yi0 = cy + r * Math.sin(a0);
    const xi1 = cx + r * Math.cos(a1), yi1 = cy + r * Math.sin(a1);
    const color = s.color || palette[i % palette.length];
    // Donut segment as path (outer arc then inner reverse)
    const d = [
      `M ${x0} ${y0}`,
      `A ${R} ${R} 0 ${large} 1 ${x1} ${y1}`,
      `L ${xi1} ${yi1}`,
      `A ${r} ${r} 0 ${large} 0 ${xi0} ${yi0}`,
      "Z",
    ].join(" ");
    const pct = ((s.value / total) * 100).toFixed(0);
    paths += `<path d="${d}" fill="${color}" opacity="0.92">
      <title>${esc(s.label)}: ${esc(fmt(s.value))} (${pct}%)</title>
    </path>`;
  });

  const legend = data.map((s, i) => {
    const color = s.color || palette[i % palette.length];
    const pct = ((s.value / total) * 100).toFixed(0);
    return `<div class="chart-legend-item">
      <span class="chart-swatch" style="background:${color}"></span>
      <span class="chart-legend-label">${esc(s.label)}</span>
      <span class="chart-legend-val">${esc(fmt(s.value))} · ${pct}%</span>
    </div>`;
  }).join("");

  const center = centerLabel != null
    ? `<div class="chart-donut-center">
         <div class="chart-donut-main">${esc(centerLabel)}</div>
         ${centerSub != null ? `<div class="chart-donut-sub">${esc(centerSub)}</div>` : ""}
       </div>`
    : "";

  host.innerHTML = `
    <div class="chart-donut-wrap">
      <div class="chart-donut-svg-wrap">
        <svg class="chart-svg chart-svg-donut" viewBox="0 0 ${size} ${size}" role="img">
          ${paths}
        </svg>
        ${center}
      </div>
      <div class="chart-legend">${legend}</div>
    </div>`;
}
