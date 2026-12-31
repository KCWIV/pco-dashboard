import { esc, fmt } from "./utils.js";

export function miniBars(data, tone = "on") {
  if (!data || data.length < 2) return "";
  const d = data.slice(-10);
  const mx = Math.max(...d, 1);
  const n = d.length;
  return `<div class="spark">${d.map((v, i) => {
    const h = Math.max(8, Math.round(((v || 0) / mx) * 100));
    const cls = i >= n - 3 ? tone : "";
    return `<b class="${cls}" style="height:${h}%"></b>`;
  }).join("")}</div>`;
}

export function statCard({ label, value, sub = "", status = null, badge = "" }) {
  return `<div class="metric">
    <div class="k"><span>${esc(label)}</span>${badge}</div>
    <div class="n"${status ? ` style="color:${status}"` : ""}>${value}</div>
    ${sub ? `<div class="d">${sub}</div>` : ""}
  </div>`;
}

// Home chart: plain grey bars with the last Sunday picked out in the pearl gradient
export function sundayBars(items) {
  const W = 660, H = 250, base = H - 26;
  const max = Math.max(...items.map(i => i.value || 0), 1) * 1.12;
  const step = (W - 60) / 7;
  const n = items.length;
  const bars = items.map((it, k) => {
    const on = k === n - 1;
    const cx = W - 30 - (n - 1 - k) * step;
    const h = it.value > 0 ? Math.max(4, ((it.value) / max) * (H - 50)) : 0;
    const y = base - h;
    const top = it.note || (it.value > 0 ? fmt(it.value) : "—");
    return `<rect x="${cx - 24}" y="${h ? y : base - 4}" width="48" height="${h || 4}" rx="${h ? 10 : 2}" fill="${on ? "url(#pearlBar)" : "#e7e7ed"}"/>
      <text x="${cx}" y="${(h ? y : base - 4) - 8}" text-anchor="middle"${on ? ' class="on"' : ""}>${esc(top)}</text>
      <text x="${cx}" y="${H - 6}" text-anchor="middle">${esc(it.label)}</text>`;
  }).join("");
  return `<svg class="sunday-bars" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(items.map(i => `${i.label}: ${i.note || fmt(i.value)}`).join(", "))}">
    <defs><linearGradient id="pearlBar" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#a9b4f4"/><stop offset=".5" stop-color="#c9a8f0"/><stop offset="1" stop-color="#f2a8ce"/></linearGradient></defs>
    ${bars}</svg>`;
}

export function barChart(labels, datasets, height = 175, opts = {}) {
  const showYAxis = opts.showYAxis !== false;
  const showValues = opts.showValues !== false;
  const stacked = !!opts.stacked && datasets.length > 1;
  const showTotals = !!opts.showTotals;

  const allZero = !labels.length || datasets.every(d => (d.data || []).every(v => !v));
  if (allZero) {
    return `<div style="display:flex;align-items:center;justify-content:center;height:${height}px;color:var(--muted2);font-size:13px;background:var(--surface);border-radius:14px">No data available for this range</div>`;
  }

  let maxVal = stacked
    ? Math.max(...labels.map((_, i) => datasets.reduce((s, d) => s + (d.data[i] || 0), 0)), 1)
    : Math.max(...datasets.flatMap(d => d.data), 1);

  const yAxisW = showYAxis ? 46 : 0;
  const topPad = showTotals ? (stacked ? 28 : 34) : (showValues ? 22 : 6);
  const botPad = 26;
  const cols = stacked ? 1 : datasets.length;
  const barW = Math.max(16, Math.min(stacked ? 52 : 38, Math.floor(660 / Math.max(1, labels.length) / cols)));
  const barGap = 3;
  const groupW = barW * cols + barGap * (cols - 1);
  const groupGap = Math.max(16, Math.floor(420 / Math.max(1, labels.length)));
  const chartW = labels.length * (groupW + groupGap);
  const totalW = yAxisW + chartW;
  const svgH = height + topPad + botPad;

  let svg = `<div class="bar-chart"><svg width="100%" viewBox="0 0 ${totalW} ${svgH}" preserveAspectRatio="xMidYMid meet">`;

  if (showYAxis) {
    const niceSteps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000];
    const yStep = niceSteps.find(s => s >= maxVal / 4) || niceSteps[niceSteps.length - 1];
    maxVal = Math.max(yStep, Math.ceil(maxVal / yStep) * yStep);
    const ticks = Math.round(maxVal / yStep);
    for (let t = 0; t <= ticks; t++) {
      const tv = t * yStep;
      const ty = topPad + height - Math.round((tv / maxVal) * height);
      svg += `<line x1="${yAxisW}" y1="${ty}" x2="${totalW}" y2="${ty}" stroke="#ececf1" stroke-width="1"/>`;
      svg += `<text x="${yAxisW - 8}" y="${ty + 4}" text-anchor="end" fill="#656571" font-size="10.5">${fmt(tv)}</text>`;
    }
  }

  if (stacked) {
    labels.forEach((l, i) => {
      const x = yAxisW + i * (groupW + groupGap) + groupGap / 2;
      let yCursor = topPad + height;
      let topIdx = -1;
      datasets.forEach((ds, di) => { if ((ds.data[i] || 0) > 0) topIdx = di; });
      datasets.forEach((ds, di) => {
        const val = ds.data[i] || 0;
        if (val <= 0) return;
        const bh = Math.round((val / maxVal) * height);
        yCursor -= bh;
        const tip = `<title>${esc(l)} · ${esc(ds.label)}: ${fmt(val)}</title>`;
        if (di === topIdx && bh >= 4) {
          const r = 4;
          svg += `<path d="M${x},${yCursor + r} a${r},${r} 0 0 1 ${r},-${r} h${barW - 2 * r} a${r},${r} 0 0 1 ${r},${r} v${bh - r} h-${barW} z" fill="${ds.color}" opacity=".92">${tip}</path>`;
        } else {
          svg += `<rect x="${x}" y="${yCursor}" width="${barW}" height="${bh}" fill="${ds.color}" opacity=".92">${tip}</rect>`;
        }
        if (showValues && bh >= 15) {
          svg += `<text x="${x + barW / 2}" y="${yCursor + bh / 2 + 3.5}" text-anchor="middle" fill="#15151a" font-size="10" font-weight="600">${fmt(val)}</text>`;
        }
      });
    });
  } else {
    datasets.forEach((ds, di) => {
      ds.data.forEach((val, i) => {
        const v = val || 0;
        const bh = Math.round((v / maxVal) * height);
        const x = yAxisW + i * (groupW + groupGap) + di * (barW + barGap) + groupGap / 2;
        const y = topPad + height - bh;
        svg += `<rect x="${x}" y="${y}" width="${barW}" height="${bh}" fill="${ds.color}" rx="4" opacity=".9"><title>${esc(labels[i])} · ${esc(ds.label)}: ${fmt(v)}</title></rect>`;
        if (showValues && v > 0) {
          svg += `<text x="${x + barW / 2}" y="${y - 5}" text-anchor="middle" fill="#4a4a55" font-size="10" font-weight="600">${fmt(v)}</text>`;
        }
      });
    });
  }

  if (showTotals) {
    labels.forEach((_, i) => {
      const tot = datasets.reduce((s, ds) => s + (ds.data[i] || 0), 0);
      if (tot <= 0) return;
      const tallest = stacked ? tot : Math.max(...datasets.map(ds => ds.data[i] || 0));
      const th = Math.round((tallest / maxVal) * height);
      const cx = yAxisW + i * (groupW + groupGap) + groupW / 2 + groupGap / 2;
      const ty = topPad + height - th - (stacked ? 7 : 17);
      svg += `<text x="${cx}" y="${ty}" text-anchor="middle" fill="#15151a" font-size="11" font-weight="700">${fmt(tot)}</text>`;
    });
  }

  // Short reasons for an empty bar ("At home", "No counts")
  (opts.notes || []).forEach((note, i) => {
    if (!note) return;
    const nx = yAxisW + i * (groupW + groupGap) + groupW / 2 + groupGap / 2;
    svg += `<text x="${nx}" y="${topPad + height - 6}" text-anchor="middle" fill="#656571" font-size="10">${esc(note)}</text>`;
  });

  labels.forEach((l, i) => {
    const lx = yAxisW + i * (groupW + groupGap) + groupW / 2 + groupGap / 2;
    svg += `<text x="${lx}" y="${topPad + height + 18}" text-anchor="middle" fill="#656571" font-size="11">${esc(l)}</text>`;
  });

  return svg + "</svg></div>";
}

export function sparkline(data, color = "var(--brand)") {
  if (!data || data.length < 2) return "";
  const w = 120, h = 32;
  const mn = Math.min(...data), mx = Math.max(...data), r = mx - mn || 1;
  const pts = data.map((v, i) => `${((i / (data.length - 1)) * w).toFixed(1)},${(h - ((v - mn) / r) * h).toFixed(1)}`).join(" ");
  const last = pts.split(" ").pop().split(",");
  return `<svg width="${w}" height="${h}" style="overflow:visible;display:block;margin-top:6px">
    <polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round"/>
    <circle cx="${last[0]}" cy="${last[1]}" r="3" fill="${color}"/>
  </svg>`;
}
