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
/* Enrichment chart 7 hari — HANYA token teratas, sequential + jeda, supaya
 * tidak kena rate-limit CoinGecko (API publik tanpa key).
 * Pass 1: 15 teratas berdasarkan skor proksi. Pass 2: setelah skor nyata
 * dihitung dan peringkat berubah, ambil chart untuk token yang kini masuk
 * 10 besar tapi belum punya chart — targetnya KE-10 TERATAS semuanya
 * memakai data chart nyata. Total percobaan dibatasi per siklus refresh. */
var MAX_CHART_TOKENS = 15;
var MAX_CHART_ATTEMPTS = 25;
var CHART_DELAY_MS = 5000;             // jeda antar request chart (sequential)
var CHART_429_BACKOFF_MS = 15 * 1000;  // jeda setelah 429 sebelum retry token yang sama
var REFRESH_COOLDOWN_429_MS = 60 * 1000;  // jeda paksa setelah rate-limit 429
var REFRESH_COOLDOWN_ERR_MS = 30 * 1000;  // jeda paksa setelah error lain

/* Satu-satunya sumber kebenaran untuk filter default. Nilai-nilai ini
 * ditulis ke input saat first load (syncFilterInputs) agar yang tampil
 * di layar SELALU sama dengan yang diterapkan. */
var DEFAULT_FILTERS = { minMcap: 1000000, maxMcap: null, minVol: 50000, sort: 'score' };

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
  /* Bulatkan komponen DULU, baru jumlahkan — supaya total yang tampil
   * SAMA PERSIS dengan jumlah komponen yang tampil di breakdown modal.
   * Sebelumnya total dihitung dari komponen mentah lalu dibulatkan, jadi
   * 18,9+22,2+18,4+0 = 59,5 tapi total tampil 60 (kasus WOO di QA
   * 10 Des 23:26 WIB). */
  var surgeR = Math.round(surge * 10) / 10;
  var momentumR = Math.round(momentum * 10) / 10;
  var turnoverR = Math.round(turnoverScore * 10) / 10;
  total = clamp(surgeR + momentumR + turnoverR + trendingScore, 0, 100);
  total = Math.round(total * 10) / 10;
  return {
    total: total,
    surge: surgeR,
    momentum: momentumR,
    turnover: turnoverR,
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

/* Satu format untuk semua nilai USD besar (standar kripto, sama seperti
 * tampilan CoinGecko sendiri): T = triliun, B = miliar (billion),
 * M = juta (million), K = ribu. Satu sistem, tanpa "jt" vs "M" yang ambigu. */
function fmtUSD(v) {
  v = num(v);
  if (v === 0) return '$0';
  if (v >= 1e12) return '$' + (v / 1e12).toFixed(2) + 'T';
  if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return '$' + (v / 1e6).toFixed(2) + 'M';
  if (v >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'K';
  if (v >= 1) return '$' + v.toFixed(2);
  if (v > 0) return '$' + v.toFixed(6);
  return '$' + v.toFixed(2);
}
function fmtPrice(v) {
  v = num(v);
  if (v >= 1000) return '$' + v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (v >= 1) return '$' + v.toFixed(2);
  if (v >= 0.01) return '$' + v.toFixed(4);
  if (v > 0) {
    /* Harga sangat kecil: desimal biasa dengan ~3 digit signifikan, TANPA
     * notasi ilmiah — toPrecision(3) menghasilkan "$2.11e-10" yang tidak
     * terbaca (ditemukan di QA: BABYDOGE $2.11e-10, Rekt $5.28e-8). */
    var digits = Math.max(3, Math.ceil(-Math.log10(v)) + 2);
    digits = Math.min(digits, 15);
    return '$' + v.toFixed(digits);
  }
  return '$0';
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

/* Cache localStorage dengan stempel waktu. Mengembalikan { data, ts }
 * atau null bila tidak ada / kedaluwarsa. Stempel waktu dipakai agar
 * "Terakhir diperbarui" dan pesan error selalu menunjukkan umur data
 * yang sebenarnya — bukan waktu halaman dimuat. */
function cacheGet(key, ttlMs) {
  try {
    var raw = localStorage.getItem(key);
    if (!raw) return null;
    var item = JSON.parse(raw);
    if (!item || typeof item.ts !== 'number') return null;
    if (Date.now() - item.ts > ttlMs) return null;
    return { data: item.data, ts: item.ts };
  } catch (e) { return null; }
}
function cacheSet(key, data) {
  try { localStorage.setItem(key, JSON.stringify({ ts: Date.now(), data: data })); } catch (e) {}
}

async function fetchJSON(url) {
  var res = await fetch(url, { headers: { 'Accept': 'application/json' } });
  if (res.status === 429) {
    var err = new Error('CoinGecko rate limit (429). Coba lagi sebentar lagi.');
    err.status = 429;
    /* Hormati Retry-After bila CoinGecko mengirimnya (detik). */
    var ra = res.headers && res.headers.get && res.headers.get('Retry-After');
    if (ra) {
      var secs = parseFloat(ra);
      if (Number.isFinite(secs) && secs > 0) err.retryAfterMs = secs * 1000;
    }
    throw err;
  }
  if (!res.ok) {
    var err2 = new Error('CoinGecko mengembalikan HTTP ' + res.status);
    err2.status = res.status; throw err2;
  }
  return res.json();
}

/* useCache=false = paksa fetch segar (tombol Refresh). Cache LAMA TIDAK
 * PERNAH dihapus sebelum fetch berhasil — bila fetch baru gagal, data
 * lama tetap bisa ditampilkan sebagai fallback yang akurat. */
async function loadMarkets(useCache) {
  if (useCache !== false) {
    var cached = cacheGet(CACHE_KEY, CACHE_TTL_MS);
    if (cached) return { data: cached.data, fromCache: true, ts: cached.ts };
  }
  var url = API_BASE + '/coins/markets?vs_currency=usd&category=solana-ecosystem' +
    '&order=market_cap_desc&per_page=250&page=1&sparkline=true' +
    '&price_change_percentage=24h,7d';
  var data = await fetchJSON(url);
  if (!Array.isArray(data)) throw new Error('Respons CoinGecko tidak terduga (bukan array).');
  cacheSet(CACHE_KEY, data);
  return { data: data, fromCache: false, ts: Date.now() };
}

async function loadTrending() {
  var cached = cacheGet(TREND_KEY, CACHE_TTL_MS);
  if (cached) return cached.data;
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
  if (cached) {
    if (cached.data && cached.data.failed) {
      throw new Error('Chart ' + id + ' gagal sebelumnya (rate-limit), dicoba lagi setelah cache 10 menit habis.');
    }
    return cached.data;
  }
  /* 429 = rate-limit, bukan kegagalan permanen token itu: tunggu (backoff,
   * hormati Retry-After) lalu coba SEKALI lagi sebelum menandai gagal.
   * Tanpa retry ini, satu burst 429 membuat token kehilangan chart selama
   * 10 menit penuh (cache gagal) — itulah yang membuat cakupan chart
   * pasca-QA hanya 6 token. Error lain langsung ditandai gagal. */
  var tried429 = false;
  while (true) {
    try {
      var data = await fetchJSON(API_BASE + '/coins/' + encodeURIComponent(id) +
        '/market_chart?vs_currency=usd&days=7');
      cacheSet(key, data);
      return data;
    } catch (e) {
      if (e && e.status === 429 && !tried429) {
        tried429 = true;
        var wait = Math.max(CHART_429_BACKOFF_MS, (e.retryAfterMs || 0));
        await new Promise(function (r) { setTimeout(r, wait); });
        continue;
      }
      /* Jangan tembak ulang endpoint yang sama tiap refresh — simpan penanda
       * gagal selama TTL chart, supaya skor jatuh ke proksi + label estimasi
       * tanpa memborbardir CoinGecko. */
      cacheSet(key, { failed: true });
      throw e;
    }
  }
}

/* Token 10 besar (rows sudah terurut by skor) yang masih tanpa chart nyata.
 * Fungsi murni — dipakai pass 2 enrichment dan dites di Node. */
function missingTopIds(rows, chartAvg, n) {
  var out = [];
  var top = (rows || []).slice(0, n == null ? 10 : n);
  for (var i = 0; i < top.length; i++) {
    var id = top[i] && top[i].coin && top[i].coin.id;
    if (id && typeof chartAvg[id] !== 'number') out.push(id);
  }
  return out;
}

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

/* ---------------- Browser-only: state + render ---------------- */

if (isBrowser) {
  var state = {
    coins: [], trending: new Set(), rows: [],
    filters: { minMcap: DEFAULT_FILTERS.minMcap, maxMcap: DEFAULT_FILTERS.maxMcap,
               minVol: DEFAULT_FILTERS.minVol, sort: DEFAULT_FILTERS.sort },
    /* chartAvg: id -> rata-rata volume harian 7 hari (angka) dari market_chart
     * nyata. Disimpan terpisah dari rows agar tidak hilang saat buildRows()
     * membuat ulang baris. Token yang tidak ada di sini memakai proksi. */
    chartAvg: {},
    /* dataTs: stempel waktu data yang sedang ditampilkan (bukan waktu muat
     * halaman) — dipakai "Terakhir diperbarui" dan pesan error. */
    dataTs: null, usedCache: false, loading: false,
    cooldownUntil: 0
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
      minMcap: Number.isFinite(minMcap) ? minMcap : DEFAULT_FILTERS.minMcap,
      maxMcap: Number.isFinite(maxMcap) ? maxMcap : DEFAULT_FILTERS.maxMcap,
      minVol: Number.isFinite(minVol) ? minVol : DEFAULT_FILTERS.minVol,
      sort: $('f-sort').value || DEFAULT_FILTERS.sort
    };
  }

  /* Tulis state.filters ke input — dipanggil saat first load agar nilai
   * yang TAMPIL selalu sama dengan nilai yang DITERAPKAN, sekalipun
   * browser mengembalikan nilai input lama (autofill/restore). */
  function syncFilterInputs() {
    $('f-min-mcap').value = state.filters.minMcap;
    $('f-max-mcap').value = state.filters.maxMcap == null ? '' : state.filters.maxMcap;
    $('f-min-vol').value = state.filters.minVol;
    $('f-sort').value = state.filters.sort;
  }

  function buildRows() {
    var filtered = filterCoins(state.coins, state.filters);
    var rows = filtered.map(function (c) {
      /* Skor nyata bila chart 7 hari token ini sudah diambil; bila belum
       * (di luar 15 teratas atau chart gagal) -> proksi + label estimasi. */
      var avg = state.chartAvg[c.id];
      return {
        coin: c,
        isTrending: state.trending.has(c.id),
        score: computeScore(c, (typeof avg === 'number' ? avg : null), state.trending.has(c.id)),
        chartFailed: false
      };
    });
    rows = sortCoins(rows, state.filters.sort);
    state.rows = rows;
    return rows;
  }

  /* Ambil chart bertahap untuk token teratas, SEQUENTIAL + jeda (bukan
   * paralel) — 250 request sekaligus / 2 worker paralel adalah yang memicu
   * rate-limit CoinGecko di QA sebelumnya. Hasil disimpan di state.chartAvg
   * agar buildRows() bisa menghitung skor nyata — dan TIDAK hilang saat
   * buildRows() dipanggil ulang. onProgress dipanggil tiap chart selesai
   * (berhasil/gagal) agar tabel di-render ulang secara progresif.
   *
   * FUNGSI INI HARUS DI DALAM blok if (isBrowser): pass 2 memanggil
   * buildRows(), dan di 'use strict' deklarasi fungsi di dalam blok hanya
   * berlaku di dalam blok (block-scoped). Saat fungsi ini didefinisikan di
   * luar blok (commit 7a0beff), pass 2 melempar
   * "ReferenceError: buildRows is not defined" di browser sungguhan,
   * menggagalkan seluruh refresh dan menampilkan banner "Gagal memuat
   * data baru" padahal data pasar sudah berhasil dimuat. Tes Node tidak
   * menangkapnya karena blok isBrowser tidak pernah dieksekusi di Node
   * dan test-live.js hanya mencerminkan logika ini dengan buildRows
   * lokal sendiri. Lihat test-page-load.js (tes regresi load-halaman). */
  async function enrichWithCharts(rows, onProgress) {
    var attempted = {};
    var attempts = 0;
    async function fetchOne(id) {
      if (attempted[id] || attempts >= MAX_CHART_ATTEMPTS) return;
      attempted[id] = true;
      attempts++;
      try {
        var chart = await loadChart(id);
        var avg = avgDailyVolume(chart.total_volumes);
        if (avg) state.chartAvg[id] = avg;
      } catch (e) {
        /* Chart gagal/rate-limit: tidak ada data chart -> skor tetap
         * proksi turnover + label estimasi. Penanda gagal sudah di-cache
         * di loadChart, jadi tidak ditembak ulang dalam 10 menit. */
      }
      if (onProgress) onProgress();
    }
    /* Pass 1: 15 teratas berdasarkan skor proksi, sequential + jeda. */
    var top = rows.slice(0, MAX_CHART_TOKENS);
    for (var i = 0; i < top.length; i++) {
      if (attempts >= MAX_CHART_ATTEMPTS) break;
      await fetchOne(top[i].coin.id);
      if (i < top.length - 1) await sleep(CHART_DELAY_MS);
    }
    /* Pass 2 (LOOP): skor nyata bisa mengubah peringkat — token yang tadinya
     * di luar 15 besar bisa masuk 10 besar, dan sebaliknya. Satu ronde tidak
     * cukup: di smoke test live, dogwifcoin + official-trump diambil di pass 2
     * lalu skor nyata mereka turun keluar dari 10 besar, sehingga
     * societe-generale-forge-eurcv naik ke #9 tanpa chart (9/10). Maka:
     * selama masih ada token 10 besar tanpa chart DAN masih ada budget,
     * ambil chart untuk yang pertama, lalu peringkatkan ulang — sampai 10
     * besar lengkap ber-chart atau budget habis. Token yang sudah dicoba
     * dan gagal tidak diulang (filter attempted) supaya loop tidak berputar
     * di tempat. */
    while (attempts < MAX_CHART_ATTEMPTS) {
      buildRows();
      var missing = missingTopIds(state.rows, state.chartAvg, 10).filter(function (id) {
        return !attempted[id];
      });
      if (!missing.length) break;
      await sleep(CHART_DELAY_MS);
      await fetchOne(missing[0]);
    }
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
        '<span><span class="name" title="' + esc(c.name) + '">' + esc(c.name) + '</span><br><span class="sym">' + esc(c.symbol) + ' · #' + c.market_cap_rank + '</span></span></div></td>' +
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
      (s.estimated ? ' · Skor surge = estimasi (proksi turnover — data volume 7 hari tidak tersedia)' : ' · Skor surge dari data chart 7 hari');
    /* Sparkline harga 7 hari berasal dari payload /coins/markets (selalu
     * ada bila API mengembalikannya), SEMENTARA rasio surge butuh data
     * volume dari /market_chart yang terpisah — keduanya bisa berbeda
     * ketersediaannya. Sebelumnya teks modal menulis "chart 7 hari tidak
     * tersedia" padahal sparkline tergambar jelas (kasus BABYDOGE di QA
     * 10 Des 23:26 WIB). Kini dibedakan secara eksplisit. */
    $('spark-note').textContent = s.estimated
      ? 'Sparkline harga di atas tersedia dari data pasar; yang tidak tersedia adalah data volume 7 hari untuk menghitung rasio surge.'
      : '';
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
    $('last-updated').textContent = state.dataTs
      ? fmtWIB(new Date(state.dataTs)) + (state.usedCache ? ' (dari cache)' : '')
      : '—';
  }

  var refreshCooldownTimer = null;

  /* Nonaktifkan tombol Refresh selama jeda paksa setelah fetch gagal,
   * dengan hitung mundur — supaya pengguna tidak menembak CoinGecko
   * berulang kali saat sedang rate-limit. */
  function setRefreshCooldown(ms) {
    var btn = $('btn-refresh');
    state.cooldownUntil = Date.now() + ms;
    btn.disabled = true;
    var update = function () {
      var left = Math.ceil((state.cooldownUntil - Date.now()) / 1000);
      if (left <= 0) {
        if (refreshCooldownTimer) { clearInterval(refreshCooldownTimer); refreshCooldownTimer = null; }
        btn.disabled = false;
        btn.textContent = 'Refresh';
      } else {
        btn.textContent = 'Tunggu ' + left + ' dtk';
      }
    };
    update();
    if (refreshCooldownTimer) clearInterval(refreshCooldownTimer);
    refreshCooldownTimer = setInterval(update, 1000);
  }

  async function refresh(force) {
    if (state.loading) return;
    if (Date.now() < state.cooldownUntil) return; // masih dalam jeda paksa
    state.loading = true;
    var btn = $('btn-refresh');
    btn.disabled = true;
    btn.textContent = 'Memuat…';
    hideBanner();
    $('loading').style.display = 'block';
    /* Fase 1 — load markets + trending + render awal. HANYA fase ini yang
     * boleh menampilkan "Gagal memuat data baru" dan memicu jeda paksa. */
    var loaded = false;
    try {
      /* force=true: lewati cache markets (fetch segar). Cache lama TIDAK
       * dihapus — bila fetch gagal, data lama tetap jadi fallback. */
      var mk = await loadMarkets(!force);
      state.coins = mk.data;
      state.usedCache = mk.fromCache;
      state.dataTs = mk.ts;
      state.trending = new Set(await loadTrending());
      readFilters();
      buildRows();
      renderTable();
      updateMeta();
      $('loading').style.display = 'none';
      if (mk.fromCache) {
        showBanner('info', 'Menampilkan data cache dari ' + fmtWIB(new Date(mk.ts)) + '. Tekan Refresh untuk data terbaru.');
      }
      loaded = true;
    } catch (e) {
      $('loading').style.display = 'none';
      /* Tabel TIDAK dikosongkan: data terakhir tetap tampil, dan pesan
       * harus akurat tentang umur data itu. */
      var stale = cacheGet(CACHE_KEY, 24 * 60 * 60 * 1000); // cache lama, darurat
      if (stale && stale.data && stale.data.length) {
        if (!state.coins.length) {
          state.coins = stale.data;
          readFilters();
          buildRows();
          renderTable();
        }
        state.usedCache = true;
        state.dataTs = stale.ts;
        updateMeta();
        showBanner('warn', 'Gagal memuat data baru dari CoinGecko (' + esc(e.message) +
          '). Menampilkan data terakhir dari ' + fmtWIB(new Date(stale.ts)) + '. ' +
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
      /* Jeda paksa supaya refresh berurutan tidak memicu rate-limit lagi. */
      setRefreshCooldown(e && e.status === 429 ? REFRESH_COOLDOWN_429_MS : REFRESH_COOLDOWN_ERR_MS);
    }
    /* Fase 2 — enrichment chart 7 hari (pass 1 + pass 2 loop, render
     * progresif). SENGAJA di try/catch sendiri: gagalnya chart (atau bug
     * di dalamnya) TIDAK BOLEH dilaporkan sebagai "gagal memuat data baru"
     * — data pasar di fase 1 sudah segar — dan tidak boleh memicu jeda
     * paksa atau mengunci tombol Refresh. Regresi 10 Des 23:26 WIB:
     * ReferenceError dari pass 2 lolos ke catch fase 1, menampilkan
     * banner gagal-muat + cooldown 30 dtk padahal markets sudah termuat. */
    if (loaded) {
      btn.textContent = 'Memuat chart…';
      try {
        await enrichWithCharts(state.rows, function () { buildRows(); renderTable(); });
        buildRows();
        renderTable();
        updateMeta();
      } catch (e) {
        showBanner('warn', 'Data terbaru berhasil dimuat, tapi chart 7 hari gagal diperbarui (' +
          esc(e.message) + '). Skor yang terdampak memakai estimasi.');
      }
    }
    state.loading = false;
    if (Date.now() >= state.cooldownUntil) {
      btn.disabled = false;
      btn.textContent = 'Refresh';
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    /* Tulis default ke input DULU — nilai yang tampil di first load harus
     * sama persis dengan nilai yang diterapkan. */
    state.filters = { minMcap: DEFAULT_FILTERS.minMcap, maxMcap: DEFAULT_FILTERS.maxMcap,
                      minVol: DEFAULT_FILTERS.minVol, sort: DEFAULT_FILTERS.sort };
    syncFilterInputs();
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
    /* Auto-refresh tiap 5 menit, HORMATI cache (refresh(false)): bila cache
     * masih segar tidak ada fetch baru — tidak menembak CoinGecko sia-sia. */
    setInterval(function () { refresh(false); }, 5 * 60 * 1000);
  });
}

/* Node test hook: node test.js (atau node -e "const m=require('./app.js'); ...") */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { computeScore: computeScore, filterCoins: filterCoins, sortCoins: sortCoins,
    avgDailyVolume: avgDailyVolume, signalFor: signalFor, fmtUSD: fmtUSD, fmtPrice: fmtPrice,
    missingTopIds: missingTopIds,
    MAX_CHART_TOKENS: MAX_CHART_TOKENS, MAX_CHART_ATTEMPTS: MAX_CHART_ATTEMPTS,
    CHART_DELAY_MS: CHART_DELAY_MS, CHART_429_BACKOFF_MS: CHART_429_BACKOFF_MS,
    DEFAULT_FILTERS: DEFAULT_FILTERS, EXCLUDED_IDS: EXCLUDED_IDS };
}
