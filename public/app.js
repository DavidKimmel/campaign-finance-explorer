/* global Chart, ChartDataLabels, d3 */
document.addEventListener('DOMContentLoaded', () => {
  // ---------------- DOM helpers ----------------
  const $  = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const setStatus = (m) => {
    const el = $('#status');
    if (el) {
      el.textContent = m || '';
      el.classList.toggle('loading', !!m);
    }
  };
  const fmtMoney = (n) => Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 0 });
  const debounce = (fn, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  // Compact currency for legends (idempotent)
  function fmtShort(n) {
    const v = Number(n) || 0;
    const a = Math.abs(v);
    if (a >= 1_000_000_000) return `$${(v/1_000_000_000).toFixed(2)}B`;
    if (a >= 1_000_000)     return `$${(v/1_000_000).toFixed(2)}M`;
    if (a >= 1_000)         return `$${(v/1_000).toFixed(0)}K`;
    return `$${v.toFixed(0)}`;
  }

  // ===== External Chart.js tooltip (clamped, multi-line, wrapped) =====
  // ===== External Chart.js tooltip (clamped, multi-line, wrapped) =====
  function externalClampedTooltip(containerSel = '#instOutWrap') {
    return (ctx) => {
      const { chart, tooltip } = ctx;
      const container = document.querySelector(containerSel);
      if (!container) return;
  
      // Create once
      let tip = container.querySelector('.chart-tip');
      if (!tip) {
        tip = document.createElement('div');
        tip.className = 'chart-tip';
        container.appendChild(tip);
      }
  
      // Hide when not active
      if (!tooltip || tooltip.opacity === 0 || !tooltip.dataPoints || tooltip.dataPoints.length === 0) {
        tip.style.opacity = '0';
        return;
      }
  
      // Build content safely
      // Prefer callbacks' title/body; fall back to dataPoints if body not provided.
      const title = (tooltip.title && tooltip.title.length)
        ? tooltip.title.join(' · ')
        : (tooltip.dataPoints[0].label || tooltip.dataPoints[0].dataset?.label || '');
  
      let lines = [];
      if (tooltip.body && tooltip.body.length) {
        lines = tooltip.body.flatMap(b => b.lines || []);
      } else {
        // Fallback: build a basic line from the active element
        const dp = tooltip.dataPoints[0];
        const lab = dp.label || dp.dataset?.label || '';
        const val = (dp.raw != null ? dp.raw : dp.parsed);
        lines = [`${lab}: ${val}`];
      }
  
      tip.innerHTML = '';
      if (title) {
        const t = document.createElement('div');
        t.className = 'tip-title';
        t.textContent = title;
        tip.appendChild(t);
      }
      for (const line of lines) {
        const s = document.createElement('span');
        s.className = 'tip-line';
        s.textContent = line;
        tip.appendChild(s);
      }
  
      // Position (container-relative) and clamp inside
      const contRect = container.getBoundingClientRect();
      const canvRect = chart.canvas.getBoundingClientRect();
      // tooltip.caretX/Y are canvas-relative
      const relX = canvRect.left - contRect.left + (tooltip.caretX ?? 0);
      const relY = canvRect.top  - contRect.top  + (tooltip.caretY ?? 0);
  
      // Measure
      tip.style.left = '0px';
      tip.style.top  = '0px';
      tip.style.opacity = '0';
      const w = Math.min(260, tip.scrollWidth + 1);
      const h = tip.scrollHeight;
  
      const pad = 10;
      let left = Math.max(pad, Math.min(contRect.width  - w - pad, relX + 12));
      let top  = Math.max(pad, Math.min(contRect.height - h - pad, relY + 12));
  
      // If close to bottom edge, flip above the cursor
      if (relY + h + 24 > contRect.height) top = Math.max(pad, relY - h - 12);
  
      tip.style.left = left + 'px';
      tip.style.top  = top  + 'px';
      tip.style.opacity = '1';
    };
  }
  
  
  // ------------- Small UI toggle: Explore vs Compare -------------
  function toggleCompareUI(isCompare) {
    $('#map')?.classList.toggle('hidden', isCompare);
    $('#legendBar')?.classList.toggle('hidden', isCompare);
    $('#compareSvgs')?.classList.toggle('hidden', !isCompare);

    $('#details')?.classList.toggle('hidden', isCompare);
    $('#compareCard')?.classList.toggle('hidden', !isCompare);
    $('#exitCompare')?.classList.toggle('hidden', !isCompare);
  }

  // ---------------- HTTP ----------------
  async function getJson(url) {
    let r = await fetch(url, { cache: 'no-store' });
    if (r.status === 304) r = await fetch(url, { cache: 'reload' });
    const t = await r.text();
    if (!r.ok) throw new Error('HTTP ' + r.status + ': ' + t.slice(0, 160) + '…');
    try { return JSON.parse(t); } catch { throw new Error('Non-JSON (' + r.status + '): ' + t.slice(0, 160) + '…'); }
  }
  // === Quantile breaks with K classes (returns K+1 cut points) ===
  // Handles short/flat datasets by shrinking K as needed.
  function quantileBreaks(values, K = 7) {
    const v = (values || []).filter(n => Number.isFinite(n) && n > 0).sort((a,b)=>a-b);
    if (v.length === 0) return [0, 0];
    // If too few distinct values, reduce class count
    const uniq = Array.from(new Set(v));
    const k = Math.max(2, Math.min(K, uniq.length)); // at least 1 class -> 2 breakpoints
    const breaks = [];
    for (let i = 0; i <= k; i++) {
      const p = i / k;
      const idx = Math.floor((v.length - 1) * p);
      breaks.push(v[idx]);
    }
    // Ensure strictly non-decreasing and end at max
    breaks[0] = v[0];
    breaks[breaks.length - 1] = v[v.length - 1];
    return breaks;
  }

  // ================= Party-aware color ramps =================
  const PARTY_RAMPS = {
    DEM: ['#eff6ff','#dbeafe','#bfdbfe','#93c5fd','#60a5fa','#3b82f6','#1d4ed8'],
    REP: ['#fef2f2','#fee2e2','#fecaca','#fca5a5','#f87171','#ef4444','#b91c1c'],
    OTHER: ['#f5f5f5','#e7e7e7','#d9d9d9','#c9c9c9','#bdbdbd','#9e9e9e','#7a7a7a']
  };
  // Bar colors for party totals
  const PARTY_COLORS = {
    DEM: '#3b82f6',   // blue
    REP: '#ef4444',   // red
    OTHER: '#9ca3af'
  };
  const getPartyRamp = (p) => PARTY_RAMPS[p] || PARTY_RAMPS.OTHER;

  function sampleRamp(ramp, classes) {
    const n = Math.max(1, classes|0);
    if (n === ramp.length) return ramp.slice();
    const idx = Array.from({ length: n }, (_, i) =>
      Math.round(i * (ramp.length - 1) / (n - 1))
    );
    return idx.map(i => ramp[i]);
  }

  // Given [b0,b1,...,bk], return 0..k-1 class index for v
  function classIndex(breaks, v){
    if (!Array.isArray(breaks) || breaks.length < 2) return 0;
    for (let i=1;i<breaks.length;i++){
      if (v <= breaks[i]) return i-1;
    }
    return breaks.length-2;
  }

  // ================= Legends =================
  function renderLegend(breaks, colors) {
    const bar = $('#legendBar');
    if (!bar) return;
    bar.innerHTML = '';
    if (!Array.isArray(breaks) || breaks.length < 2) {
      bar.innerHTML = '<span class="lab muted">No data</span>';
      return;
    }
    const frag = document.createDocumentFragment();
    for (let i=0; i<colors.length && i<breaks.length-1; i++){
      const item = document.createElement('div');
      item.className = 'item';
      const sw = document.createElement('span'); sw.className = 'sw'; sw.style.background = colors[i];
      const lab = document.createElement('span'); lab.className = 'lab';
      lab.textContent = `${fmtShort(breaks[i])}–${fmtShort(breaks[i+1])}`;
      item.appendChild(sw); item.appendChild(lab);
      frag.appendChild(item);
    }
    bar.appendChild(frag);
  }

  function renderLegendTo(container, breaks, colors) {
    if (!container) return;
    container.innerHTML = '';
    if (!Array.isArray(breaks) || breaks.length < 2) {
      container.innerHTML = '<span class="lab muted">No data</span>';
      return;
    }
    const frag = document.createDocumentFragment();
    for (let i=0; i<colors.length && i<breaks.length-1; i++){
      const item = document.createElement('div');
      item.className = 'item';
      const sw = document.createElement('span'); sw.className = 'sw'; sw.style.background = colors[i];
      const lab = document.createElement('span'); lab.className = 'lab';
      lab.textContent = `${fmtShort(breaks[i])}–${fmtShort(breaks[i+1])}`;
      item.appendChild(sw); item.appendChild(lab);
      frag.appendChild(item);
    }
    container.appendChild(frag);
  }
  

  // --- Party tab: presidential-only + hide unneeded controls ---
  function enforcePartyPresidentialYears(opts = {}) {
    const { hideOffice = true, hideState = true, hideCandidate = false } = opts;
    const allowed = ['2024', '2020', '2016', '2012', '2008'];
  
    // Limit #partyYear to presidential cycles (seed + prune + sort desc)
    const ySel = document.getElementById('partyYear');
    if (ySel) {
      const cur = ySel.value;
      // Remove disallowed options
      Array.from(ySel.options).forEach(opt => { if (!allowed.includes(opt.value)) opt.remove(); });
      // Add any missing allowed (future-proof if HTML omitted some)
      const have = new Set(Array.from(ySel.options).map(o => o.value));
      allowed.forEach(val => {
        if (!have.has(val)) { const o = document.createElement('option'); o.value = val; o.textContent = val; ySel.appendChild(o); }
      });
      // Sort descending (visual)
      const optsArr = Array.from(ySel.options).sort((a,b)=>Number(b.value)-Number(a.value));
      ySel.innerHTML = ''; optsArr.forEach(o=>ySel.appendChild(o));
      if (!allowed.includes(cur)) ySel.value = '2024';
    }
  
    // Force Office = President and hide the row
    const oSel = document.getElementById('partyOffice');
    if (oSel) {
      oSel.value = 'P';
      oSel.disabled = true;
      if (hideOffice) {
        const row = oSel.closest('.form-row') || oSel.parentElement;
        if (row) { row.style.display = 'none'; row.setAttribute('aria-hidden', 'true'); }
      }
    }
  
    // Force State = All and hide the row (so users don’t see a disabled control)
    const sSel = document.getElementById('partyState');
    if (sSel) {
      sSel.value = ''; // All States
      sSel.disabled = true; // keep it inert even if shown by CSS somewhere
      if (hideState) {
        const row = sSel.closest('.form-row') || sSel.parentElement;
        if (row) { row.style.display = 'none'; row.setAttribute('aria-hidden', 'true'); }
      }
    }
  
    // Optional: hide Candidate on Party if you want a super-minimal filter
    const cSel = document.getElementById('partyCandidate');
    if (cSel && hideCandidate) {
      cSel.value = ''; // All Candidates
      cSel.disabled = true;
      const row = cSel.closest('.form-row') || cSel.parentElement;
      if (row) { row.style.display = 'none'; row.setAttribute('aria-hidden', 'true'); }
    }
  }
  
  // === Presidential helpers (new) ===
  // === Presidential helpers (fixed) ===
  // Returns an array of per-candidate rows for the cycle.
  // Returns per-candidate totals for a presidential cycle using an endpoint we already have.
  async function fetchPresCycleSummary(year) {
    const qs = new URLSearchParams({
      election_year: String(year),
      office: 'P',
      is_active_candidate: 'true',
      has_raised_funds: 'true',
      min_receipts: '1',
      sort: '-receipts',
      per_page: '100'
    }).toString();
  
    const resp = await getJson(`/api/candidates/totals?${qs}`).catch(() => null);
    // normalize: your proxy sometimes returns {results: [...]}, sometimes a bare array
    const rows = Array.isArray(resp?.results) ? resp.results : (Array.isArray(resp) ? resp : []);
    return rows;
  }
  
  
  
  // Normalizes a row to a numeric "receipts" value (handle different shapes)
  function presRowReceipts(row) {
    // candidates/totals exposes "receipts" or "total_receipts"
    return Number(
      (typeof row.receipts === 'number' && row.receipts) ||
      (typeof row.total_receipts === 'number' && row.total_receipts) ||
      (typeof row.net_receipts === 'number' && row.net_receipts) ||
      0
    );
  }
  
  

  // ================= Shared GeoJSON + states =================
  let usStatesGeojson = null;
  let usStateCodes = [];

  async function loadStatesOnce() {
    if (usStatesGeojson) return usStatesGeojson;
    const gj = await (await fetch('./us-states.json')).json();
    usStatesGeojson = gj;
    const codes = new Set();
    (gj.features || []).forEach(f => {
      const st = f.properties?.STUSPS || f.properties?.postal || f.properties?.state_abbr;
      if (st) codes.add(st);
    });
    usStateCodes = Array.from(codes).sort();
    return gj;
  }

  function fillStateSelect(sel) {
    if (!sel) return;
    const cur = sel.value;
    sel.innerHTML = '<option value="">All States</option>';
    usStateCodes.forEach(c => {
      const o = document.createElement('option');
      o.value = c; o.textContent = c;
      sel.appendChild(o);
    });
    if (cur) sel.value = cur;
  }


  // ================= DONUT (in/out-of-state) =================
  let donutChart = null;

  function getHomeState(candidateObj) {
    return (candidateObj?.state || candidateObj?.state_full || '').toUpperCase();
  }

  function computeInOut(byStateArr, homeState) {
    const total = byStateArr.reduce((s, r) => s + Number(r.amount || 0), 0);
    const inAmt = byStateArr
      .filter(r => (r.state || r.contribution_state || '').toUpperCase() === homeState)
      .reduce((s, r) => s + Number(r.amount || 0), 0);
    const outAmt = Math.max(0, total - inAmt);
    return { total, inAmt, outAmt };
  }

  function renderInOutDonut(party, inAmt, outAmt, homeState) {
    const wrap = document.getElementById('instOutWrap');
    const canvas = document.getElementById('donut');
    if (!wrap || !canvas) return;

    const total = (inAmt || 0) + (outAmt || 0);

    const oldEmpty = wrap.querySelector('.empty');
    if (oldEmpty) oldEmpty.remove();

    if (!total || total < 1) {
      if (donutChart) { donutChart.destroy(); donutChart = null; }
      canvas.style.display = 'none';
      const div = document.createElement('div');
      div.className = 'empty muted';
      div.style.padding = '8px 0';
      div.textContent = 'No data for in-state/out-of-state.';
      wrap.appendChild(div);
      return;
    }

    canvas.style.display = 'block';

    const ramp = getPartyRamp(party);
    const inColor  = ramp[5];
    const outColor = ramp[2];
    const pctIn = Math.round((inAmt / total) * 100);

    const centerText = {
      id: 'centerText',
      afterDraw(chart) {
        const { ctx, chartArea, width } = chart;
        const cx = (chartArea.left + chartArea.right) / 2;
        const cy = (chartArea.top + chartArea.bottom) / 2;

        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#111';
        const size = width < 240 ? 14 : 18;
        ctx.font = `700 ${size}px ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial`;
        ctx.fillText(`${pctIn}% in-state`, cx, cy);
        ctx.restore();
      }
    };

    if (donutChart) donutChart.destroy();
    donutChart = new Chart(canvas.getContext('2d'), {
      type: 'doughnut',
      data: {
        labels: [
          `In-State${homeState ? ` (${homeState})` : ''} — $${Number(inAmt).toLocaleString()}`,
          `Out-of-State — $${Number(outAmt).toLocaleString()}`
        ],
        datasets: [{
          data: [inAmt, outAmt],
          backgroundColor: [inColor, outColor],
          borderColor: '#fff',
          borderWidth: 2,
          hoverOffset: 6
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '72%',
        plugins: {
          legend: { position: 'bottom', labels: { boxWidth: 14 } },
          tooltip: {
            enabled: false,
            external: externalClampedTooltip('#instOutWrap'),
            callbacks: {
              label: (ctx) => {
                const v = ctx.parsed || 0;
                const pct = total ? ((v / total) * 100).toFixed(1) : '0.0';
                return `${ctx.label} (${pct}%)`;
              },
              title: (items) => (items && items[0]) ? 'Contributions' : ''
            }
          },

          datalabels: { display: false }
        },
        interaction: { mode: 'nearest', intersect: false },
        animation: {
          duration: 800,
          easing: 'easeInOutQuart',
          animateRotate: true,
          animateScale: true
        }
      },
      plugins: [centerText]
    });
  }
  function drawDonutEmpty(msg = 'No data') {
    const canvas = document.getElementById('donut');
    if (!canvas) return;
    if (donutChart) { try { donutChart.destroy(); } catch {} }
    donutChart = new Chart(canvas.getContext('2d'), {
      type: 'doughnut',
      data: { labels: [msg], datasets: [{ data: [1], backgroundColor: ['#e5e7eb'], borderWidth: 0 }] },
      options: { cutout: '68%', plugins: { legend: { display: false }, tooltip: { enabled: false }, datalabels: { display: false } } }
    });
  }
  

  // === Presidential donut (new) ===
  // === Presidential donut (polished) ===
  // Shows candidate's share of total presidential receipts for the selected cycle.
  async function drawPresidentialDonut({ year, candId, candName, party, mineOverride }) {
    const rows = await fetchPresCycleSummary(year);
    if (!rows.length) { drawDonutEmpty('No presidential totals'); return; }
  
    // --- Denominator fix: replace feed value for THIS candidate with accurate summary number, if provided ---
    // Accept an optional mineOverride in the function signature (see call-site in runExplore).
    const idUp = String(candId || '').toUpperCase();
  
    // Sum of feed values across all candidates
    const sumFeed = rows.reduce((acc, r) => acc + presRowReceipts(r), 0);
  
    // This candidate's value in the feed
    const feedRow = rows.find(r => String(r.candidate_id || '').toUpperCase() === idUp);
    const feedVal = feedRow ? presRowReceipts(feedRow) : 0;
  
    // Prefer the accurate total we pass from /candidate/{id}/summary; fall back to the feed value
    const mine = (typeof mineOverride === 'number') ? mineOverride : feedVal;
  
    // Denominator with corrected numerator
    const total = (sumFeed - feedVal) + mine;
  
    const other = Math.max(0, total - mine);
    const pct   = total > 0 ? Math.round((mine / total) * 100) : 0;
  
  
    const cColor = (PARTY_COLORS && PARTY_COLORS[party]) || '#6366f1';
    const oColor = '#e5e7eb';
  
    const canvas = document.getElementById('donut');
    if (!canvas) return;
    if (donutChart) { try { donutChart.destroy(); } catch {} }
  
    // Draw big % in the middle so we don't need datalabels on slices
    const centerText = {
      id: 'centerText',
      afterDraw(chart) {
        const { ctx, chartArea, width } = chart;
        const cx = (chartArea.left + chartArea.right) / 2;
        const cy = (chartArea.top + chartArea.bottom) / 2;
  
        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        // Line 1: 44%
        const size1 = width < 280 ? 22 : 26;
        ctx.fillStyle = '#111';
        ctx.font = `700 ${size1}px ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial`;
        ctx.fillText(`${pct}%`, cx, cy - 10);
  
        // Line 2: “of ${year} cycle”
        const size2 = width < 280 ? 11 : 12;
        ctx.fillStyle = '#6b7280';
        ctx.font = `600 ${size2}px ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial`;
        ctx.fillText(`of ${year} cycle`, cx, cy + 14);
        ctx.restore();
      }
    };
  
    donutChart = new Chart(canvas.getContext('2d'), {
      type: 'doughnut',
      data: {
        labels: [`${candName} share`, 'Other candidates'],
        datasets: [{
          data: [mine, other],
          backgroundColor: [cColor, oColor],
          borderWidth: 0
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '72%',
        layout: { padding: { top: 14, right: 14, bottom: 14, left: 14 } },
        plugins: {
          legend: { display: false },
          tooltip: {
            enabled: false,
            external: externalClampedTooltip('#instOutWrap'),
            callbacks: {
              label: (item) => {
                const val = Number(item.raw || 0);
                const p = total ? Math.round((val / total) * 100) : 0;
                return `${item.label}: ${p}% — ${fmtShort(val)}`;
              },
              title: (items) => items?.[0]?.dataset?.label || candName
            }
          },

          datalabels: { display: false }
        },
        interaction: { mode: 'nearest', intersect: false },
        animation: {
          duration: 800,
          easing: 'easeInOutQuart',
          animateRotate: true,
          animateScale: true
        }
      },
      plugins: [ChartDataLabels, centerText]
    });
  
    // Optional tiny caption under donut
    const wrap = document.getElementById('instOutWrap');
    if (wrap) {
      let cap = wrap.querySelector('.muted.xs.caption');
      if (!cap) { cap = document.createElement('div'); cap.className = 'muted xs caption'; cap.style.marginTop = '6px'; wrap.appendChild(cap); }
      cap.textContent = `Share of all presidential receipts, ${year}`;
    }
  }
  
  
  // ================== D3 Map Factory (main + party) ==================
  let tipEl = null;
  function tipShow(html, x, y) {
    if (!tipEl) { tipEl = document.createElement('div'); tipEl.className = 'cmp-tip'; document.body.appendChild(tipEl); }
    tipEl.innerHTML = html;
    tipEl.style.left = (x + 12) + 'px';
    tipEl.style.top  = (y + 12) + 'px';
    tipEl.style.opacity = '0.96';
  }
  function tipHide(){ if (tipEl) tipEl.style.opacity = '0'; }

  function createD3Map(containerSel) {
    const holder = document.querySelector(containerSel);
    if (!holder) return null;
    holder.innerHTML = '';

    const svg = d3.select(holder)
      .append('svg')
      .attr('class','geo-main')
      .attr('viewBox','0 0 960 580')
      .attr('preserveAspectRatio','xMidYMid meet');

    const g = svg.append('g');
    const proj = d3.geoAlbersUsa().fitSize([960, 580], usStatesGeojson);
    const path = d3.geoPath(proj);

    const paths = g.selectAll('path.state')
      .data(usStatesGeojson.features, d => d.properties?.STUSPS)
      .join('path')
      .attr('class', 'state')
      .attr('d', path)
      .attr('data-st', d => d.properties?.STUSPS);

    let pinned = null;

    function paint(byStateMap, breaks, colors) {
      paths
        .attr('fill', d => {
          if (!breaks || breaks.length < 2) return '#f0f0f0';
          const st = d.properties?.STUSPS;
          const v = byStateMap.get(st) || 0;
          const idx = classIndex(breaks, v);
          return colors[Math.max(0, Math.min(colors.length - 1, idx))] || '#eee';
        })
        .on('mousemove', function(event, d) {
          const st = d.properties?.STUSPS;
          const v  = byStateMap.get(st) || 0;
          tipShow(`<b>${st}</b>: ${fmtShort(v)}`, event.clientX, event.clientY);
          d3.select(this).classed('state-hover', true);
        })
        .on('mouseleave', function() {
          tipHide();
          if (!pinned) d3.select(this).classed('state-hover', false);
        })
        .on('click', function(event, d) {
          const st = d.properties?.STUSPS;
          if (pinned === st) {
            pinned = null;
            d3.selectAll('.state').classed('state-pinned', false).classed('state-hover', false);
            tipHide();
          } else {
            pinned = st;
            d3.selectAll('.state').classed('state-pinned', false).classed('state-hover', false);
            d3.select(this).classed('state-pinned', true).classed('state-hover', true);
            const v = byStateMap.get(st) || 0;
            tipShow(`<b>${st}</b>: ${fmtShort(v)}`, event.clientX, event.clientY);
          }
        });
    }

    return {
      update(byStateMap, party, breaks, colors, legendSel) {
        if (!breaks || breaks.length < 2) {
          const vals = Array.from(byStateMap.values()).filter(v=>v>0).sort((a,b)=>a-b);
          breaks = (vals.length >= 8) ? jenks(vals, 5) : quantiles(vals);
          colors = sampleRamp(getPartyRamp(party), Math.max(1, breaks.length - 1));
        }
        paint(byStateMap, breaks, colors);
        if (legendSel) renderLegendTo(document.querySelector(legendSel), breaks, colors);
      },
      clear(legendSel) {
        paint(new Map(), null, null);
        if (legendSel) { const el = document.querySelector(legendSel); if (el) el.innerHTML=''; }
      }
    };
  }

  // Holders
  let mainMap = null;    // Explore
  let partyMap = null;   // Party

  // ================= Tabs (Explore + Party only) =================
  $$('.tab').forEach(btn => btn.addEventListener('click', () => {
    $$('.tab').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    const pane = btn.dataset.tab;

    $$('.panel').forEach(p => p.classList.toggle('active', p.id === pane));
    if (pane === 'explore') bootExploreOnce();
    if (pane === 'party') bootPartyOnce();

    window.scrollTo({ top: 0, behavior: 'smooth' });
  }));

  // ================= EXPLORE =================
  let exploreBooted = false;
  let lastByState = [];

  async function resolveNameToId(name) {
    const q = (name || '').trim();
    if (q.length < 3) return '';
    const cycle = $('#exploreYear')?.value || '2024';
    const office = $('#exploreOffice')?.value || '';
    const state  = $('#exploreState')?.value || '';
    const resp = await getJson(`/api/candidates/search?${new URLSearchParams({ q, cycle, office, state, limit: '1' })}`);
    return resp?.results?.[0]?.candidate_id || '';
  }

  async function doExploreSearch() {
    try {
      setStatus('Searching…');

      // 1) Prefer dropdown selection
      let id = $('#exploreCandidate')?.value || '';

      // 2) Then the stored id from the typeahead
      const qEl = $('#q');
      if (!id && qEl?.dataset?.cid) id = qEl.dataset.cid;

      // 3) Else try resolving the typed name
      if (!id && qEl?.value && qEl.value.trim().length >= 3) {
        id = await resolveNameToId(qEl.value);
      }

      if (!id) { setStatus('Enter ≥3 chars or choose a candidate.'); return; }

      // Keep dropdown in sync
      const sel = $('#exploreCandidate');
      if (sel && Array.from(sel.options).some(o => o.value === id)) sel.value = id;

      toggleCompareUI(false);           // ensure Explore UI
      await runExplore(id);
      setStatus('');
    } catch (e) {
      console.error(e);
      setStatus('Search failed');
    }
  }

  async function bootExploreOnce() {
    if (exploreBooted) return;
    exploreBooted = true;

    await loadStatesOnce();
    fillStateSelect($('#exploreState'));
    if (!mainMap) mainMap = createD3Map('#map');

    // Populate Candidate dropdown based on filters (money-aware)
    const refreshExploreCandidates = debounce(async () => {
      try {
        const year   = $('#exploreYear')?.value || '2024';
        const office = $('#exploreOffice')?.value || '';
        const state  = $('#exploreState')?.value || '';
        const url = `/api/candidates/totals?` + new URLSearchParams({
          election_year: year,
          office,
          state,
          is_active_candidate: 'true',
          has_raised_funds: 'true',
          min_receipts: '1',
          sort: '-receipts',
          per_page: '100'
        }).toString();

        const json = await getJson(url);
        const sel = $('#exploreCandidate'); if (!sel) return;

        const old = sel.value;
        sel.innerHTML = '<option value="">All Candidates</option>';

        (json.results || []).forEach(r => {
          const opt = document.createElement('option');
          const amt = Number(r.receipts ?? r.total_receipts ?? 0);
          opt.value = r.candidate_id;
          const party = r.party || '—';
          const st = r.state ? `, ${r.state}` : '';
          opt.textContent = `${r.name} — ${fmtShort(amt)} (${party}${st})`;
          sel.appendChild(opt);
        });

        if (old) sel.value = old;
      } catch (e) {
        console.error(e);
        setStatus('Candidate list failed to load.');
      }
    }, 200);

    ['exploreYear', 'exploreOffice', 'exploreState'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', refreshExploreCandidates);
    });
    refreshExploreCandidates();

    // TYPEAHEADS
    // EXPLORE search: show the name, stash id, sync dropdown, and auto-run
    bindTypeahead('#q', '#suggest', (r, input) => {
      input.value = r.name;
      input.dataset.cid = r.id;
      const sel = $('#exploreCandidate');
      if (sel && Array.from(sel.options).some(o => o.value === r.id)) sel.value = r.id;
      toggleCompareUI(false);
      runExplore(r.id);
    });

    // COMPARE inputs: keep ids in the inputs
    bindTypeahead('#idA', '#suggestA');
    bindTypeahead('#idB', '#suggestB');

    // Enter-to-search
    $('#q')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); doExploreSearch(); }
    });

    // Buttons
    $('#search')?.addEventListener('click', doExploreSearch);
    $('#runCompare')?.addEventListener('click', () => {
      const a = ($('#idA')?.value || '').trim();
      const b = ($('#idB')?.value || '').trim();
      if (!(a && b)) { setStatus('Provide Candidate A and B.'); return; }
      toggleCompareUI(true);
      runCompare(a, b);
    });
    $('#exitCompare')?.addEventListener('click', (e) => {
      e.preventDefault();
      toggleCompareUI(false);
    });

    // Auto-run when a candidate is chosen from the dropdown
    $('#exploreCandidate')?.addEventListener('change', (e) => {
      const sel = e.currentTarget;
      const id = sel.value;
      const opt = sel.options[sel.selectedIndex];
      const name = opt ? opt.textContent : '';
      const qEl = $('#q');
      if (qEl) { qEl.value = name; qEl.dataset.cid = id; }
      if (id) { toggleCompareUI(false); runExplore(id); }
    });

    // Clear/reset
    $('#clearAll')?.addEventListener('click', () => {
      $('#exploreYear').value   = '2024';
      $('#exploreOffice').value = 'P';
      $('#exploreState').value  = '';
      $('#exploreCandidate').value = '';
      const qEl = $('#q'); if (qEl) { qEl.value = ''; delete qEl.dataset.cid; }
      lastByState = [];
      mainMap?.clear('#legendBar');
      toggleCompareUI(false);
      setStatus('');
    });
  }

  async function runExplore(candidateId) {
    try {
      const cycle  = $('#exploreYear')?.value || '2024';
      const office = $('#exploreOffice')?.value || '';
      const state  = $('#exploreState')?.value || '';
      const qs = new URLSearchParams({ cycle, office, state }).toString();

      setStatus('Loading candidate…');
      const json = await getJson(`/api/candidate/${candidateId}/summary?${qs}`);

      const eff  = (json?.effective_cycle || json?.meta?.effective_cycle) || cycle;
      const t = (json?.totals || json?.totalsForCycle) || {};
      const candTotalAccurate = Number(t.receipts || t.total_receipts || t.net_receipts || 0);      
      const c    = json?.candidate || {};
      const parts = [];
      if (c.office_full || c.office) parts.push(c.office_full || c.office);
      if (c.state) parts.push(c.state);
      parts.push('Cycle: ' + eff + (String(eff) !== String(cycle) ? ` (selected ${cycle})` : ''));
      $('#candName') && ($('#candName').textContent = c.name || candidateId);
      $('#candMeta') && ($('#candMeta').textContent = parts.join(' • '));

      const rawArr = (json?.by_state || json?.byState) || [];
      const byStateArr = rawArr.map(r => ({
        state: r.state || r.contribution_state,
        amount: Number(r.amount || r.contribution_receipt_amount || 0)
      }));
      lastByState = byStateArr.slice();

      const home = getHomeState(c);
      if ((c.office || c.office_full || '').toUpperCase().startsWith('P')) {
        // Presidential: show share of the total presidential pie
        await drawPresidentialDonut({
          year: eff,
          candId: c.candidate_id || candidateId,
          candName: c.name || candidateId,
          party: c.party || 'OTHER',
          mineOverride: candTotalAccurate   // <-- pass the accurate numerator
        });
      } else {
        // House/Senate: in-state vs out-of-state
        const { inAmt, outAmt } = computeInOut(byStateArr, home);
        renderInOutDonut(c.party, inAmt, outAmt, home);
      }
      

      const vals   = byStateArr.map(r => r.amount).filter(v => v > 0).sort((a, b) => a - b);
      const breaks = quantileBreaks(vals, 7);   // evenly-spaced by count, ~7 bins
      const classes = Math.max(1, breaks.length - 1);
      const colors  = sampleRamp(getPartyRamp(c.party), classes);
      const byState = new Map(byStateArr.map(r => [r.state, r.amount]));

      mainMap?.update(byState, c.party, breaks, colors, '#legendBar');

      // Top states list
      const top = byStateArr.slice().sort((a, b) => b.amount - a.amount).slice(0, 10);
      const ol = $('#topStates');
      if (ol) {
        ol.innerHTML = '';
        top.forEach(r => {
          const li = document.createElement('li');
          li.textContent = `${r.state}: ${fmtShort(r.amount)}`;
          ol.appendChild(li);
        });
      }

      setStatus('');
    } catch (err) {
      console.error(err); setStatus(err.message || 'Explore failed');
    }
  }

  // ===== Compare: mini-bars + dual D3 maps =====
  async function runCompare(aId, bId) {
    try {
      const cycle  = $('#exploreYear')?.value || '2024';
      const office = $('#exploreOffice')?.value || '';
      const state  = $('#exploreState')?.value || '';
      const qs = new URLSearchParams({ cycle, office, state }).toString();

      setStatus('Loading compare…');

      const [aJson, bJson] = await Promise.all([
        getJson(`/api/candidate/${aId}/summary?${qs}`),
        getJson(`/api/candidate/${bId}/summary?${qs}`)
      ]);

      const totalFor = (o) => {
        const t = (o && (o.totals || o.totalsForCycle)) || {};
        return Number(t.receipts || t.total_receipts || t.net_receipts || 0);
      };

      const A = {
        id: aId,
        label: aJson?.candidate?.name || aJson?.candidate_id || aId,
        party: aJson?.candidate?.party || 'OTHER',
        amount: totalFor(aJson)
      };
      const B = {
        id: bId,
        label: bJson?.candidate?.name || bJson?.candidate_id || bId,
        party: bJson?.candidate?.party || 'OTHER',
        amount: totalFor(bJson)
      };

      // --- Normalize by-state arrays for compare maps (pass rows, not whole JSON) ---
      const rowsA = ((aJson?.by_state || aJson?.byState) || []).map(r => ({
        state: r.state || r.contribution_state,
        amount: Number(r.amount || r.contribution_receipt_amount || 0)
      }));
      const rowsB = ((bJson?.by_state || bJson?.byState) || []).map(r => ({
        state: r.state || r.contribution_state,
        amount: Number(r.amount || r.contribution_receipt_amount || 0)
      }));

      // --- Optional: set compare titles above each mini-map ---
      const tA = document.getElementById('cmpATitle');
      const tB = document.getElementById('cmpBTitle');
      if (tA) tA.textContent = `${A.label} — ${fmtShort(A.amount)}`;
      if (tB) tB.textContent = `${B.label} — ${fmtShort(B.amount)}`;

      // Sidebar mini bars
      const wrap = $('#compareMini');
      const card = $('#compareCard');
      if (wrap && card) {
        card.classList.remove('hidden');
        $('#details')?.classList.add('hidden');

        wrap.innerHTML = '';
        const maxAmt = Math.max(A.amount, B.amount, 1);
        [A, B].forEach(x => {
          const row = document.createElement('div'); row.className = 'mc-row';

          const label = document.createElement('div'); label.className = 'mc-label'; label.textContent = x.label;

          const bar = document.createElement('div'); bar.className = 'mc-bar';
          const fill = document.createElement('div');
          fill.className = 'mc-fill ' + (x.party === 'DEM' ? 'dem' : x.party === 'REP' ? 'rep' : 'other');
          fill.style.width = ((x.amount / maxAmt) * 100).toFixed(2) + '%';
          bar.appendChild(fill);

          const leftCol = document.createElement('div'); leftCol.appendChild(label); leftCol.appendChild(bar);

          const amt = document.createElement('div'); amt.className = 'mc-amt'; amt.textContent = fmtShort(x.amount);

          row.appendChild(leftCol); row.appendChild(amt);
          wrap.appendChild(row);
        });
      }

      drawCompareMaps(rowsA, A.party, rowsB, B.party);

      // Center uses SVGs now
      $('#map')?.classList.add('hidden');
      $('#legendBar')?.classList.add('hidden');
      $('#compareSvgs')?.classList.remove('hidden');

      setStatus('');
    } catch (err) {
      console.error(err);
      setStatus(err.message || 'Compare failed');
      toggleCompareUI(false);
    }
  }

  // ===== D3 compare maps =====
  const cmpMaps = { A: new Map(), B: new Map() }; // path registries for cross-highlight
  let cmpTipEl = null;
  function tipShowCmp(html, x, y) {
    if (!cmpTipEl) { cmpTipEl = document.createElement('div'); cmpTipEl.className = 'cmp-tip'; document.body.appendChild(cmpTipEl); }
    cmpTipEl.innerHTML = html;
    cmpTipEl.style.left = (x + 12) + 'px';
    cmpTipEl.style.top  = (y + 12) + 'px';
    cmpTipEl.style.opacity = '0.96';
  }
  function tipHideCmp(){ if (cmpTipEl) cmpTipEl.style.opacity = '0'; }

  function drawCompareMaps(rowsA, partyA, rowsB, partyB) {
    function prep(rows, party) {
      const byState = new Map((rows || []).map(r => [r.state, Number(r.amount || 0)]));
      const vals = Array.from(byState.values()).filter(v => v > 0).sort((a,b)=>a-b);
  
      const breaks  = quantileBreaks(vals, 7);                 // uses your existing helper
      const classes = Math.max(1, breaks.length - 1);
      const ramp    = getPartyRamp(party || 'DEM');            // your existing helper
      const colors  = sampleRamp(ramp, classes);               // your existing helper
  
      return { byState, breaks, colors };
    }
  
    const A = prep(rowsA, partyA || 'DEM');
    const B = prep(rowsB, partyB || 'REP');
  
    drawOneSvgMap('A', '#cmpA', '#legendA', partyA, A.breaks, A.colors, A.byState);
    drawOneSvgMap('B', '#cmpB', '#legendB', partyB, B.breaks, B.colors, B.byState);
  }
  

  function drawOneSvgMap(key, svgSel, legendSel, party, breaks, colors, byStateMap) {
    const svg = d3.select(svgSel);
    if (svg.empty()) return;

    svg.selectAll('*').remove();

    const vb = svg.attr('viewBox')?.split(/\s+/).map(Number) || [0,0,960,580];
    const W = vb[2], H = vb[3];

    const proj = d3.geoAlbersUsa().fitSize([W, H], usStatesGeojson);
    const path = d3.geoPath(proj);

    cmpMaps[key] = new Map();

    svg.append('g')
      .selectAll('path.state')
      .data(usStatesGeojson.features, d => d.properties?.STUSPS)
      .join('path')
      .attr('class', 'state')
      .attr('d', path)
      .attr('data-st', d => d.properties?.STUSPS)
      .attr('fill', d => {
        const st = d.properties?.STUSPS;
        const v = byStateMap.get(st) || 0;
        const idx = classIndex(breaks, v);
        return colors[Math.max(0, Math.min(colors.length - 1, idx))] || '#eee';
      })
      .each(function(d){ const st = d.properties?.STUSPS; if (st) cmpMaps[key].set(st, this); })
      .on('mousemove', function(event, d) {
        const st = d.properties?.STUSPS;
        const v  = byStateMap.get(st) || 0;
        tipShowCmp(`<b>${st}</b>: ${fmtShort(v)}`, event.clientX, event.clientY);
        this.classList.add('state-hover');
        const other = cmpMaps[key === 'A' ? 'B' : 'A'].get(st);
        if (other) other.classList.add('state-hover');
      })
      .on('mouseleave', function(event, d) {
        tipHideCmp();
        this.classList.remove('state-hover');
        const st = d.properties?.STUSPS;
        const other = cmpMaps[key === 'A' ? 'B' : 'A'].get(st);
        if (other) other.classList.remove('state-hover');
      });

    renderLegendTo(document.querySelector(legendSel), breaks, colors);
  }

  // ================= PARTY =================
  let partyBooted = false;
  let partyTotalsChart = null;
  const partyCache = new Map(); // year -> results
  function disablePartyFilters(disabled = true) {
    ['partyOffice','partyState','partyCandidate','partyApply','partyReset'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.disabled = disabled;
    });
    // Tooltip to explain why
    const office = document.getElementById('partyOffice');
    const state  = document.getElementById('partyState');
    if (office) office.title = 'Preset to President for Party overview';
    if (state)  state.title  = 'All states; map already summarizes by donor state';
  }
  
  function setPartyExplainer(year) {
    const box = document.getElementById('partyExplainer');
    if (!box) return;
    box.innerHTML = `
      <div class="muted xs">
        <b>What you’re seeing</b> — Total receipts reported to the FEC by
        <b>presidential candidate committees</b> in <b>${year}</b>, grouped by party
        and mapped by <b>donor state</b>. Use the Year to change the cycle.
      </div>
    `;
  }

  async function bootPartyOnce() {
    if (partyBooted) return;
    partyBooted = true;
  
    await loadStatesOnce();
    enforcePartyPresidentialYears();   // <-- add this line
    fillStateSelect(document.getElementById('partyState'));
  
    if (!partyMap) partyMap = createD3Map('#partyMap');
  
    const yearSel = $('#partyYear');
    if (yearSel && !yearSel.options.length) {
      ['2024','2022','2020','2018','2016'].forEach(c => {
        const o = document.createElement('option'); o.value = c; o.textContent = c; yearSel.appendChild(o);
      });
      yearSel.value = '2024';
    }
  
    // NEW: lock filters and set explainer
    disablePartyFilters(true);
    setPartyExplainer($('#partyYear')?.value || '2024');
  
    // Keep state list filled (even though disabled) for consistency
    fillStateSelect($('#partyState'));
  
    // party toggle buttons (unchanged)
    document.querySelectorAll('.btn[data-party]').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.btn[data-party]').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        drawPartyView();
      });
    });
    document.querySelector('.btn[data-party="DEM"]')?.classList.add('active');
  
    // Only Year drives the data now
    document.getElementById('partyYear')?.addEventListener('change', () => {
      setPartyExplainer($('#partyYear')?.value || '—');
      drawPartyView();
    });
  
    await drawPartyView();
  }
  

  async function loadPartyCandidates() {
    const year   = $('#partyYear')?.value || '2024';
    const office = $('#partyOffice')?.value || '';
    const state  = $('#partyState')?.value || '';
    const url = `/api/candidates/search?${new URLSearchParams({ q: '', cycle: year, office, state, limit: '200' })}`;
    try {
      const json = await getJson(url);
      const sel = $('#partyCandidate'); if (!sel) return;
      const old = sel.value;
      sel.innerHTML = '<option value="">All Candidates</option>';
      (json.results || []).forEach(r => {
        const opt = document.createElement('option');
        opt.value = r.candidate_id;
        opt.textContent = `${r.name} (${r.party || '—'}${r.state ? `, ${r.state}` : ''})`;
        sel.appendChild(opt);
      });
      if (old) sel.value = old;
    } catch (e) { console.error(e); }
  }

  async function drawPartyView() {
    const year = $('#partyYear')?.value || '2024';
    const chosenParty = document.querySelector('.btn[data-party].active')?.dataset.party || 'DEM';
    setStatus('Loading party aggregates…');

    let arr = partyCache.get(year);
    if (!arr) {
      try {
        const resp = await getJson(`/api/aggregates/party-by-state?election_year=${year}`);
        arr = resp.results || {};
        partyCache.set(year, arr);
      } catch (e) {
        console.error(e);
        setStatus('Party aggregates unavailable for this year.');
        partyMap?.clear('#partyLegendBar');
        if (partyTotalsChart) { partyTotalsChart.destroy(); partyTotalsChart = null; }
        return;
      }
    }

    const rows = (arr || []).filter(r => r.party === chosenParty);
    const byState = new Map(rows.map(r => [r.state, Number(r.amount || 0)]));
    const vals = rows.map(r => Number(r.amount || 0)).filter(v => v > 0).sort((a, b) => a - b);
    const breaks = quantileBreaks(vals, 7);   // evenly-spaced by count, ~7 bins
    const classes = Math.max(1, breaks.length - 1);
    const colors  = sampleRamp(getPartyRamp(chosenParty), classes);

    partyMap?.update(byState, chosenParty, breaks, colors, '#partyLegendBar');

    // Compute totals and render DEM/REP bars with party colors
    const totals = (arr || []).reduce((acc, r) => {
      acc[r.party] = (acc[r.party] || 0) + Number(r.amount || 0);
      return acc;
    }, {});
    
    // Fixed order so colors map correctly
    const labels = ['DEM', 'REP'];
    const values = labels.map(p => totals[p] || 0);
    const barColors = labels.map(p => (p === 'DEM' ? PARTY_COLORS.DEM : PARTY_COLORS.REP));
    
    const ctx = $('#partyTotalsChart')?.getContext('2d');
    if (ctx) {
      if (partyTotalsChart) partyTotalsChart.destroy();
      partyTotalsChart = new Chart(ctx, {
        type: 'bar',
        data: {
          labels,
          datasets: [{
            data: values,
            backgroundColor: barColors,
            borderRadius: 6
          }]
        },
        options: {
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: (c) => `${c.label}: ${fmtShort(c.parsed.y)}`
              }
            }
          },
          scales: {
            y: {
              beginAtZero: true,
              ticks: { callback: (v) => fmtShort(v) }
            }
          },
          animation: {
            duration: 800,
            easing: 'easeInOutQuart',
            delay: (context) => context.dataIndex * 100
          }
        }
      });
    }
    

    setStatus('');
  }

  // ================= Breaks, typeahead =================
  function jenks(data, k) {
    if (!Array.isArray(data) || data.length === 0) return [];
    const d = data.slice().sort((a, b) => a - b);
    const mat1 = Array(d.length + 1).fill(null).map(() => Array(k + 1).fill(0));
    const mat2 = Array(d.length + 1).fill(null).map(() => Array(k + 1).fill(0));
    for (let i = 1; i <= k; i++) { mat1[0][i] = 1; mat2[0][i] = 0; for (let j = 1; j <= d.length; j++) mat2[j][i] = Infinity; }
    for (let l = 2; l <= d.length; l++) {
      let s1 = 0, s2 = 0, w = 0;
      for (let m = 1; m <= l; m++) {
        const i3 = l - m + 1, val = d[i3 - 1];
        s2 += val * val; s1 += val; w += 1;
        const v = s2 - (s1 * s1) / w;
        if (i3 !== 1) { for (let j = 2; j <= k; j++) { if (mat2[l][j] >= v + mat2[i3 - 1][j - 1]) { mat1[l][j] = i3; mat2[l][j] = v + mat2[i3 - 1][j - 1]; } } }
      }
      mat1[l][1] = 1; mat2[l][1] = s2 - (s1 * s1) / w;
    }
    const breaks = Array(k + 1).fill(0); breaks[k] = d[d.length - 1]; let kclass = d.length;
    for (let j = k; j >= 2; j--) { const id = mat1[kclass][j] - 2; breaks[j - 1] = d[id]; kclass = mat1[kclass][j] - 1; }
    breaks[0] = d[0]; return breaks;
  }

  function quantiles(sortedVals) {
    const v = sortedVals || []; if (!v.length) return [0,0,0,0,0,0];
    const s = v.slice().sort((a, b) => a - b);
    const q = [0, 0.2, 0.4, 0.6, 0.8, 1].map(p => s[Math.floor((s.length - 1) * p)] || 0);
    return q;
  }

  // === TYPEAHEAD (name-in-box for Explore; id-in-box for Compare) ===
  function bindTypeahead(inputSel, listSel, onPick) {
    const input = $(inputSel), list = $(listSel);
    if (!input || !list) return;
    let items = []; let ix = -1;

    const search = debounce(async () => {
      const q = (input.value || '').trim();
      if (q.length < 3) { list.classList.remove('show'); return; }
      const cycle = $('#exploreYear')?.value || '2024';
      const office = $('#exploreOffice')?.value || '';
      const state  = $('#exploreState')?.value || '';
      try {
        const resp = await getJson(`/api/candidates/search?${new URLSearchParams({ q, cycle, office, state, limit: '20' })}`);
        items = (resp.results || []).map(r => ({ id: r.candidate_id, name: r.name, party: r.party, state: r.state }));
        list.innerHTML = '';
        items.forEach((r, i) => {
          const li = document.createElement('li');
          li.textContent = `${r.name} (${r.party || '—'}${r.state ? `, ${r.state}` : ''})`;
          li.addEventListener('mousedown', (e) => { e.preventDefault(); pick(i); });
          list.appendChild(li);
        });
        ix = -1; list.classList.toggle('show', items.length > 0);
      } catch (e) { console.error(e); list.classList.remove('show'); }
    }, 200);

    function pick(i) {
      const r = items[i]; if (!r) return;
      if (typeof onPick === 'function') {
        // EXPLORE: show the name, store the id
        onPick(r, input);
      } else {
        // COMPARE (idA/idB): keep the id in the input
        input.value = r.id;
      }
      list.classList.remove('show');
      input.blur();  // dismiss focus/IME so the list stays closed
    }

    function highlight() {
      const lis = Array.from(list.querySelectorAll('li'));
      lis.forEach((li, j) => li.classList.toggle('active', j === ix));
      if (lis[ix]) lis[ix].scrollIntoView({ block: 'nearest' });
    }

    input.addEventListener('input', search);
    input.addEventListener('keydown', (e) => {
      if (!list.classList.contains('show')) return;
      if (e.key === 'ArrowDown') { ix = Math.min(items.length - 1, ix + 1); highlight(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { ix = Math.max(0, ix - 1); highlight(); e.preventDefault(); }
      else if (e.key === 'Enter') { if (ix >= 0) { pick(ix); e.preventDefault(); } }
      else if (e.key === 'Escape') { list.classList.remove('show'); }
    });
    input.addEventListener('blur', () => setTimeout(() => list.classList.remove('show'), 150));
  }

  // boot explore on load
  bootExploreOnce();
});
