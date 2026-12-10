/* Longtail Radar — Quiet Movers on Solana.
 * Data: CoinGecko public API, no key. All scoring logic is pure functions
 * (computeScore / filterCoins / sortCoins) so it can be unit-tested in Node.
 */
'use strict';

var API_BASE = 'https://api.coingecko.com/api/v3';
var CACHE_KEY = 'ltr_markets_v1';
var TREND_KEY = 'ltr_trending_v1';
var CHART_PREFIX = 'ltr_chart_v1_';
var CACHE_TTL_MS = 5 * 60 * 1000;      // markets + trending: 5 menit
var CHART_TTL_MS = 10 * 60 * 1000;     // market_chart per token: 10 menit
var MAX_CHART_TOKENS = 10;             // hanya 10 token teratas yang diambil chart-nya
var CHART_CONCURRENCY = 2;

/* Stablecoin & wrapped yang dikecualikan dari daftar Quiet Movers. */
var EXCLUDED_IDS = new Set([
  'tether', 'usd-coin', 'dai', 'frax', 'usdd', 'first-digital-usd',
  'paypal-usd', 'true-usd', 'binance-usd',
  'wrapped-bitcoin', 'wrapped-solana', 'weth',
  'susde', 'usdgo', 'sofiusd'
]);

/* ---------------- Pure helpers ---------------- */

function clamp(x, lo, hi) { return Math.min(hi, Math.max(lo, x)); }
function num(x, fallback) {
  var v = Number(x);
  return Number.isFinite(v) ? v : (fallback === undefined ? 0 : fallback);
}

/* Rata-rata volume harian 7 hari dari array total_volumes market_chart.
 * Tiap titik CoinGecko adalah volume 24j bergulir pada jam itu, jadi
 * rata-rata semua titik ~= rata-rata volume harian. */
function avgDailyVolume(totalVolumes) {
  if (!Array.isArray(totalVolumes) || totalVolumes.length === 0) return null;
  var sum = 0, n = 0;
  for (var i = 0; i < totalVolumes.length; i++) {
    var v = num(totalVolumes[i] && totalVolumes[i][1], NaN);
    if (Number.isFinite(v) && v > 0) { sum += v; n++; }
  }
  if (n === 0) return null;
  return sum / n;
}

/* Skor Quiet Momentum (0-100). Lihat README / legenda di UI untuk rumus persis.
 * coin: satu entri /coins/markets. avgVol7d: angka dari market_chart, atau
 * null bila chart tidak tersedia -> komponen surge memakai proksi turnover
 * dan skor ditandai estimated (jangan berpura-pura presisi). */
function computeScore(coin, avgVol7d, isTrending) {
  var vol = num(coin.total_volume);
  var mcap = num(coin.market_cap);
  var pct7 = num(coin.price_change_percentage_7d_in_currency);
  var mcap24 = num(coin.market_cap_change_percentage_24h);
  var turnover = mcap > 0 ? vol / mcap : 0;

  /* 1) Volume surge — maks 40. Rasio >= 3x = penuh; di bawah itu skala log. */
  var surge = 0, surgeRatio = null, estimated = false;
  if (avgVol7d && avgVol7d > 0 && vol > 0) {
    surgeRatio = vol / avgVol7d;
    if (surgeRatio >= 3) surge = 40;
    else if (surgeRatio > 1) surge = 40 * Math.log(surgeRatio) / Math.log(3);
    else surge = 0;
  } else {
    /* Proksi: turnover tinggi ~ volume sedang melonjak. Dibatasi 24/40. */
    estimated = true;
    surge = 24 * Math.sqrt(clamp(turnover / 0.5, 0, 1));
  }

  /* 2) Momentum — maks 25 (7d: 15, perubahan mcap 24j: 10). */
  var s7 = 15 * (clamp(pct7, -20, 50) + 20) / 70;
  var s24 = 10 * (clamp(mcap24, -10, 20) + 10) / 30;
  var momentum = s7 + s24;

  /* 3) Turnover / likuiditas — maks 20, skala akar (cap di turnover 0.5). */
  var turnoverScore = 20 * Math.sqrt(clamp(turnover / 0.5, 0, 1));

  /* 4) Trending — maks 15. */
  var trendingScore = isTrending ? 15 : 0;

  var total = surge + momentum + turnoverScore + trendingScore;
  total = clamp(total, 0, 100);
  return {
    total: Math.round(total * 10) / 10,
    surge: Math.round(surge * 10) / 10,
    momentum: Math.round(momentum * 10) / 10,
    turnover: Math.round(turnoverScore * 10) / 10,
    trending: trendingScore,
    surgeRatio: surgeRatio === null ? null : Math.round(surgeRatio * 100) / 100,
    turnoverRatio: Math.round(turnover * 1000) / 1000,
    estimated: estimated
  };
}

function signalFor(coin, score) {
  var pct7 = num(coin.price_change_percentage_7d_in_currency);
  if (score.trending > 0 && score.surgeRatio !== null && score.surgeRatio >= 2)
    return 'Volume melonjak • Trending';
  if (score.surgeRatio !== null && score.surgeRatio >= 2) return 'Volume melonjak';
  if (score.trending > 0) return 'Trending';
  if (pct7 >= 10) return 'Menguat 7 hari';
  if (score.turnoverRatio >= 0.3) return 'Likuiditas tinggi';
  if (score.total >= 60) return 'Momentum kuat';
  if (pct7 >= 0) return 'Diam-diam menguat';
  return 'Stabil';
}

/* Filter dasar Quiet Movers + filter user. rank harus angka > 50
 * (rank null = belum berperingkat, tidak bisa dibuktikan di luar top-50). */
function filterCoins(coins, opts) {
  opts = opts || {};
  var minMcap = opts.minMcap != null ? opts.minMcap : 1000000;
  var maxMcap = opts.maxMcap != null ? opts.maxMcap : Infinity;
  var minVol = opts.minVol != null ? opts.minVol : 50000;
  return coins.filter(function (c) {
    if (!c || EXCLUDED_IDS.has(c.id)) return false;
    if (!Number.isFinite(c.market_cap_rank) || c.market_cap_rank <= 50) return false;
    if (num(c.market_cap) < minMcap || num(c.market_cap) > maxMcap) return false;
    if (num(c.total_volume) < minVol) return false;
    return true;
  });
}

function sortCoins(rows, key) {
  var arr = rows.slice();
  var by = {
    score: function (a, b) { return b.score.total - a.score.total; },
    volume: function (a, b) { return num(b.coin.total_volume) - num(a.coin.total_volume); },
    mcap: function (a, b) { return num(b.coin.market_cap) - num(a.coin.market_cap); },
    change7d: function (a, b) {
      return num(b.coin.price_change_percentage_7d_in_currency) -
             num(a.coin.price_change_percentage_7d_in_currency);
    }
  };
  arr.sort(by[key] || by.score);
  return arr;
}

/* ---------------- Formatting ---------------- */

function fmtUSD(v) {
  v = num(v);
  if (v === 0) return '$0';
  if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + ' M';
  if (v >= 1e6) return '$' + (v / 1e6).toFixed(2) + ' jt';
  if (v >= 1e3) return '$' + (v / 1e3).toFixed(1) + ' rb';
  if (v >= 1) return '$' + v.toFixed(2);
  if (v > 0) return '$' + v.toFixed(6);
  return '$' + v.toFixed(2);
}
function fmtPrice(v) {
  v = num(v);
  if (v >= 1000) return '$' + v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (v >= 1) return '$' + v.toFixed(2);
  if (v >= 0.01) return '$' + v.toFixed(4);
  return '$' + v.toPrecision(3);
}
function fmtPct(v) {
  v = num(v);
  return (v >= 0 ? '+' : '') + v.toFixed(1) + '%';
}
function fmtWIB(date) {
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).format(date) + ' WIB';
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

/* ---------------- Browser-only: cache + fetch ---------------- */

var isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';

function cacheGet(key, ttlMs) {
  try {
    var raw = localStorage.getItem(key);
    if (!raw) return null;
    var item = JSON.parse(raw);
    if (!item || Date.now() - item.ts > ttlMs) return null;
    return item.data;
  } catch (e) { return null; }
}
function cacheSet(key, data) {
  try { localStorage.setItem(key, JSON.stringify({ ts: Date.now(), data: data })); } catch (e) {}
}

async function fetchJSON(url) {
  var res = await fetch(url, { headers: { 'Accept': 'application/json' } });
  if (res.status === 429) {
    var err = new Error('CoinGecko rate limit (429). Coba lagi sebentar lagi.');
    err.status = 429; throw err;
  }
  if (!res.ok) {
    var err2 = new Error('CoinGecko mengembalikan HTTP ' + res.status);
    err2.status = res.status; throw err2;
  }
  return res.json();
}

async function loadMarkets() {
  var cached = cacheGet(CACHE_KEY, CACHE_TTL_MS);
  if (cached) return { data: cached, fromCache: true };
  var url = API_BASE + '/coins/markets?vs_currency=usd&category=solana-ecosystem' +
    '&order=market_cap_desc&per_page=250&page=1&sparkline=true' +
    '&price_change_percentage=24h,7d';
  var data = await fetchJSON(url);
  if (!Array.isArray(data)) throw new Error('Respons CoinGecko tidak terduga (bukan array).');
  cacheSet(CACHE_KEY, data);
  return { data: data, fromCache: false };
}

async function loadTrending() {
  var cached = cacheGet(TREND_KEY, CACHE_TTL_MS);
  if (cached) return cached;
  try {
    var data = await fetchJSON(API_BASE + '/search/trending');
    var ids = (data.coins || []).map(function (c) { return c.item && c.item.id; }).filter(Boolean);
    cacheSet(TREND_KEY, ids);
    return ids;
  } catch (e) {
    /* Trending gagal -> bukan fatal, skor trending jadi 0 untuk semua. */
    return [];
  }
}

async function loadChart(id) {
  var key = CHART_PREFIX + id;
  var cached = cacheGet(key, CHART_TTL_MS);
  if (cached) return cached;
  var data = await fetchJSON(API_BASE + '/coins/' + encodeURIComponent(id) +
    '/market_chart?vs_currency=usd&days=7');
  cacheSet(key, data);
  return data;
}

/* Ambil chart bertahap untuk N token teratas, concurrency kecil + jeda. */
async function enrichWithCharts(rows, onProgress) {
  var top = rows.slice(0, MAX_CHART_TOKENS);
  var queue = top.slice();
  var workers = [];
  for (var w = 0; w < CHART_CONCURRENCY; w++) {
    workers.push((async function () {
      while (queue.length) {
        var row = queue.shift();
        try {
          var chart = await loadChart(row.coin.id);
          row.score = computeScore(row.coin, avgDailyVolume(chart.total_volumes), row.isTrending);
        } catch (e) {
          /* Chart gagal/rate-limit: skor tetap proksi turnover + label estimasi. */
          row.score = computeScore(row.coin, null, row.isTrending);
          row.chartFailed = true;
        }
        if (onProgress) onProgress();
        await new Promise(function (r) { setTimeout(r, 1200); });
      }
    })());
  }
  await Promise.all(workers);
}

/* ---------------- Browser-only: state + render ---------------- */

if (isBrowser) {
  var state = {
    coins: [], trending: new Set(), rows: [],
    filters: { minMcap: 1000000, maxMcap: null, minVol: 50000, sort: 'score' },
    lastUpdated: null, usedCache: false, loading: false
  };

  var $ = function (id) { return document.getElementById(id); };

  function showBanner(kind, html) {
    var el = $('banner');
    el.className = 'banner show ' + kind;
    el.innerHTML = html;
  }
  function hideBanner() { var el = $('banner'); el.className = 'banner'; el.innerHTML = ''; }

  function readFilters() {
    var minMcap = parseFloat($('f-min-mcap').value);
    var maxMcap = parseFloat($('f-max-mcap').value);
    var minVol = parseFloat($('f-min-vol').value);
    state.filters = {
      minMcap: Number.isFinite(minMcap) ? minMcap : 1000000,
      maxMcap: Number.isFinite(maxMcap) ? maxMcap : null,
      minVol: Number.isFinite(minVol) ? minVol : 50000,
      sort: $('f-sort').value || 'score'
    };
  }

  function buildRows() {
    var filtered = filterCoins(state.coins, state.filters);
    var rows = filtered.map(function (c) {
      return {
        coin: c,
        isTrending: state.trending.has(c.id),
        score: computeScore(c, null, state.trending.has(c.id)), // proksi dulu
        chartFailed: false
      };
    });
    rows = sortCoins(rows, state.filters.sort);
    state.rows = rows;
    return rows;
  }

  function renderTable() {
    var tbody = $('tbody');
    var rows = state.rows;
    $('count-line').textContent = rows.length + ' token memenuhi filter ' +
      '(dari ' + state.coins.length + ' token ekosistem Solana yang dimuat).';
    if (!rows.length) {
      tbody.innerHTML = '';
      $('empty').style.display = 'block';
      return;
    }
    $('empty').style.display = 'none';
    tbody.innerHTML = rows.map(function (row, i) {
      var c = row.coin, s = row.score;
      var pct7 = num(c.price_change_percentage_7d_in_currency);
      var cls = pct7 >= 0 ? 'pos' : 'neg';
      var sig = signalFor(c, s);
      var badge = s.estimated
        ? ' <span class="badge est" title="Skor surge dihitung dari proksi turnover karena data chart 7 hari tidak tersedia">estimasi</span>'
        : '';
      return '<tr data-id="' + esc(c.id) + '">' +
        '<td>' + (i + 1) + '</td>' +
        '<td><div class="token-cell"><img src="' + esc(c.image) + '" alt="" loading="lazy" onerror="this.style.visibility=\'hidden\'">' +
        '<span><span class="name">' + esc(c.name) + '</span><br><span class="sym">' + esc(c.symbol) + ' · #' + c.market_cap_rank + '</span></span></div></td>' +
        '<td>' + fmtPrice(c.current_price) + '</td>' +
        '<td>' + fmtUSD(c.market_cap) + '</td>' +
        '<td>' + fmtUSD(c.total_volume) + '</td>' +
        '<td class="' + cls + '">' + fmtPct(pct7) + '</td>' +
        '<td><div class="score-cell"><div class="score-bar"><i style="width:' + s.total + '%"></i></div>' +
        '<span class="score-num">' + s.total + '</span>' + badge + '</div></td>' +
        '<td><span class="badge">' + esc(sig) + '</span></td>' +
        '</tr>';
    }).join('');
    tbody.querySelectorAll('tr').forEach(function (tr) {
      tr.addEventListener('click', function () { openDetail(tr.getAttribute('data-id')); });
    });
  }

  function drawSparkline(canvas, prices) {
    if (!canvas || !Array.isArray(prices) || prices.length < 2) return;
    var ctx = canvas.getContext('2d');
    var w = canvas.width = canvas.offsetWidth * 2 || 1000;
    var h = canvas.height = 180;
    var min = Math.min.apply(null, prices), max = Math.max.apply(null, prices);
    var range = (max - min) || 1;
    ctx.clearRect(0, 0, w, h);
    ctx.beginPath();
    prices.forEach(function (p, i) {
      var x = (i / (prices.length - 1)) * (w - 16) + 8;
      var y = h - 12 - ((p - min) / range) * (h - 24);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    var up = prices[prices.length - 1] >= prices[0];
    ctx.strokeStyle = up ? '#22c55e' : '#ef4444';
    ctx.lineWidth = 3;
    ctx.stroke();
  }

  function openDetail(id) {
    var row = state.rows.find(function (r) { return r.coin.id === id; });
    if (!row) return;
    var c = row.coin, s = row.score;
    $('modal-title').innerHTML = '<img src="' + esc(c.image) + '" alt="" onerror="this.style.visibility=\'hidden\'">' + esc(c.name) + ' (' + esc(c.symbol.toUpperCase()) + ')';
    $('modal-sub').textContent = 'Rank #' + c.market_cap_rank + ' · CoinGecko ID: ' + c.id +
      (s.estimated ? ' · Skor surge = estimasi (proksi turnover, chart 7 hari tidak tersedia)' : ' · Skor surge dari data chart 7 hari');
    $('modal-kv').innerHTML =
      '<div><span>Harga</span><strong>' + fmtPrice(c.current_price) + '</strong></div>' +
      '<div><span>Perubahan 24j</span><strong class="' + (num(c.price_change_percentage_24h_in_currency) >= 0 ? 'pos' : 'neg') + '">' + fmtPct(c.price_change_percentage_24h_in_currency) + '</strong></div>' +
      '<div><span>Market Cap</span><strong>' + fmtUSD(c.market_cap) + '</strong></div>' +
      '<div><span>Volume 24j</span><strong>' + fmtUSD(c.total_volume) + '</strong></div>' +
      '<div><span>Perubahan 7d</span><strong class="' + (num(c.price_change_percentage_7d_in_currency) >= 0 ? 'pos' : 'neg') + '">' + fmtPct(c.price_change_percentage_7d_in_currency) + '</strong></div>' +
      '<div><span>Turnover (vol/mcap)</span><strong>' + (s.turnoverRatio * 100).toFixed(1) + '%</strong></div>' +
      '<div><span>Rasio surge volume</span><strong>' + (s.surgeRatio === null ? 'n/a (estimasi)' : s.surgeRatio + 'x') + '</strong></div>' +
      '<div><span>Sinyal</span><strong>' + esc(signalFor(c, s)) + '</strong></div>';
    var comp = [
      ['Volume surge', s.surge, 40],
      ['Momentum', s.momentum, 25],
      ['Turnover', s.turnover, 20],
      ['Trending', s.trending, 15]
    ];
    $('modal-breakdown').innerHTML = '<h3 style="margin:0 0 4px">Breakdown Skor Quiet Momentum: ' + s.total + ' / 100</h3>' +
      comp.map(function (r) {
        return '<div class="row"><span>' + r[0] + ' (maks ' + r[2] + ')</span>' +
          '<span class="bar"><i style="width:' + (r[1] / r[2] * 100) + '%"></i></span>' +
          '<span class="pts">' + r[1] + '</span></div>';
      }).join('');
    $('modal-link').href = 'https://www.coingecko.com/en/coins/' + encodeURIComponent(c.id);
    $('modal').classList.add('open');
    requestAnimationFrame(function () {
      drawSparkline($('spark'), (c.sparkline_in_7d && c.sparkline_in_7d.price) || []);
    });
  }
  function closeDetail() { $('modal').classList.remove('open'); }

  function updateMeta() {
    $('last-updated').textContent = state.lastUpdated
      ? fmtWIB(state.lastUpdated) + (state.usedCache ? ' (dari cache)' : '')
      : '—';
  }

  async function refresh(force) {
    if (state.loading) return;
    state.loading = true;
    $('btn-refresh').disabled = true;
    $('btn-refresh').textContent = 'Memuat…';
    hideBanner();
    $('loading').style.display = 'block';
    try {
      if (force) {
        try { localStorage.removeItem(CACHE_KEY); } catch (e) {}
      }
      var mk = await loadMarkets();
      state.coins = mk.data;
      state.usedCache = mk.fromCache;
      state.lastUpdated = new Date();
      state.trending = new Set(await loadTrending());
      readFilters();
      buildRows();
      renderTable();
      updateMeta();
      $('loading').style.display = 'none';
      if (mk.fromCache) {
        showBanner('info', 'Menampilkan data cache (≤ 5 menit). Tekan Refresh untuk data terbaru.');
      }
      /* Perkaya 10 teratas dengan chart 7 hari, lalu render ulang. */
      await enrichWithCharts(state.rows, null);
      buildRows();
      renderTable();
      updateMeta();
    } catch (e) {
      $('loading').style.display = 'none';
      var cached = cacheGet(CACHE_KEY, 24 * 60 * 60 * 1000); // cache lama, darurat
      if (cached && cached.length) {
        state.coins = cached;
        state.usedCache = true;
        state.lastUpdated = new Date();
        readFilters();
        buildRows();
        renderTable();
        updateMeta();
        showBanner('warn', 'CoinGecko gagal dihubungi (' + esc(e.message) +
          '). Menampilkan data cache terakhir — angka mungkin sudah tidak segar. ' +
          '<button id="btn-retry">Coba lagi</button>');
        var rb = $('btn-retry');
        if (rb) rb.addEventListener('click', function () { refresh(true); });
      } else {
        showBanner('error', 'Tidak bisa memuat data CoinGecko: ' + esc(e.message) +
          '. Tidak ada data cache, jadi tidak ada angka yang ditampilkan. ' +
          '<button id="btn-retry">Coba lagi</button>');
        var rb2 = $('btn-retry');
        if (rb2) rb2.addEventListener('click', function () { refresh(true); });
      }
    } finally {
      state.loading = false;
      $('btn-refresh').disabled = false;
      $('btn-refresh').textContent = 'Refresh';
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    $('btn-refresh').addEventListener('click', function () { refresh(true); });
    $('btn-apply').addEventListener('click', function () {
      readFilters(); buildRows(); renderTable();
    });
    ['f-min-mcap', 'f-max-mcap', 'f-min-vol', 'f-sort'].forEach(function (id) {
      $(id).addEventListener('change', function () { readFilters(); buildRows(); renderTable(); });
    });
    $('modal-close').addEventListener('click', closeDetail);
    $('modal').addEventListener('click', function (e) { if (e.target === $('modal')) closeDetail(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeDetail(); });
    refresh(false);
    /* Auto-refresh tiap 5 menit, sesuai TTL cache. */
    setInterval(function () { refresh(true); }, 5 * 60 * 1000);
  });
}

/* Node test hook: node -e "const m=require('./app.js'); ..." */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { computeScore: computeScore, filterCoins: filterCoins, sortCoins: sortCoins,
    avgDailyVolume: avgDailyVolume, signalFor: signalFor, EXCLUDED_IDS: EXCLUDED_IDS };
}
