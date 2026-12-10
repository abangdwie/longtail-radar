/* Smoke test LIVE — jalankan: node test-live.js
 * Meniru alur browser persis (markets + trending + enrichment chart pass 1
 * + pass 2, dengan konstanta pacing yang sama dari app.js) terhadap API
 * CoinGecko nyata, lalu melaporkan berapa dari 10 TERATAS yang punya chart
 * 7 hari nyata (tanpa label "estimasi").
 *
 * Kode keluar:
 *   0 = 10/10 top-10 ber-chart nyata (target tercapai)
 *   1 = API sehat tapi cakupan < 10/10 (strategi gagal — perbaiki pacing)
 *   2 = markets/trending sendiri gagal (429/lingkungan) — hasil tak dapat
 *       disimpulkan, bukan bukti strategi gagal.
 * Durasi: ~1-2 menit (request chart sequential + jeda 2,5 dtk).
 * Tanpa API key, tanpa akun, tanpa tulis apa pun. */
'use strict';
var m = require('./app.js');

var API_BASE = 'https://api.coingecko.com/api/v3';
var CHART_TTL_NOTE = '(tidak ada cache di Node — cold run, kasus terberat)';

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

async function fetchJSON(url) {
  var res = await fetch(url, { headers: { 'Accept': 'application/json' } });
  if (res.status === 429) {
    var err = new Error('429 rate limit');
    err.status = 429;
    var ra = res.headers && res.headers.get && res.headers.get('Retry-After');
    if (ra) { var s = parseFloat(ra); if (Number.isFinite(s) && s > 0) err.retryAfterMs = s * 1000; }
    throw err;
  }
  if (!res.ok) { var e2 = new Error('HTTP ' + res.status); e2.status = res.status; throw e2; }
  return res.json();
}

/* Cerminan loadChart() di app.js: retry SEKALI setelah 429 + backoff. */
async function loadChartLive(id, stats) {
  var tried429 = false;
  while (true) {
    try {
      stats.tried++;
      var data = await fetchJSON(API_BASE + '/coins/' + encodeURIComponent(id) +
        '/market_chart?vs_currency=usd&days=7');
      stats.ok++;
      return data;
    } catch (e) {
      if (e && e.status === 429) {
        stats.rateLimited++;
        if (!tried429) {
          tried429 = true;
          var wait = Math.max(m.CHART_429_BACKOFF_MS, (e.retryAfterMs || 0));
          console.log('  [429] ' + id + ' — backoff ' + Math.round(wait / 1000) + ' dtk lalu retry sekali');
          await sleep(wait);
          continue;
        }
      }
      stats.failed++;
      throw e;
    }
  }
}

(async function main() {
  console.log('Longtail Radar — smoke test LIVE (cold run ' + CHART_TTL_NOTE + ')');
  console.log('Konstanta: MAX_CHART_TOKENS=' + m.MAX_CHART_TOKENS +
    ' MAX_CHART_ATTEMPTS=' + m.MAX_CHART_ATTEMPTS +
    ' CHART_DELAY_MS=' + m.CHART_DELAY_MS +
    ' CHART_429_BACKOFF_MS=' + m.CHART_429_BACKOFF_MS);
  var t0 = Date.now();
  var stats = { tried: 0, ok: 0, failed: 0, rateLimited: 0 };

  /* 1) markets + trending (sama seperti browser). */
  var markets, trendingIds = [];
  try {
    markets = await fetchJSON(API_BASE + '/coins/markets?vs_currency=usd&category=solana-ecosystem' +
      '&order=market_cap_desc&per_page=250&page=1&sparkline=true&price_change_percentage=24h,7d');
    console.log('markets: ' + markets.length + ' token');
  } catch (e) {
    console.log('GAGAL total: markets tidak bisa diambil (' + e.message + ') — hasil tak dapat disimpulkan.');
    process.exit(2);
  }
  try {
    var tr = await fetchJSON(API_BASE + '/search/trending');
    trendingIds = (tr.coins || []).map(function (c) { return c.item && c.item.id; }).filter(Boolean);
    console.log('trending: ' + trendingIds.length + ' id');
  } catch (e) {
    console.log('trending gagal (' + e.message + ') — lanjut tanpa komponen trending.');
  }
  var trending = new Set(trendingIds);

  function buildRows(chartAvg) {
    var filtered = m.filterCoins(markets, m.DEFAULT_FILTERS);
    var rows = filtered.map(function (c) {
      var avg = chartAvg[c.id];
      return { coin: c, score: m.computeScore(c, (typeof avg === 'number' ? avg : null), trending.has(c.id)) };
    });
    return m.sortCoins(rows, 'score');
  }

  var chartAvg = {};
  var rows = buildRows(chartAvg);
  console.log('filter dasar: ' + rows.length + ' token lolos (dari ' + markets.length + ')');

  /* 2) Pass 1: 15 teratas by skor proksi, sequential + jeda. */
  console.log('\nPass 1 — 15 teratas by skor proksi, sequential + jeda ' + m.CHART_DELAY_MS + ' ms:');
  var top = rows.slice(0, m.MAX_CHART_TOKENS);
  var attempts = 0;
  for (var i = 0; i < top.length; i++) {
    if (attempts >= m.MAX_CHART_ATTEMPTS) break;
    attempts++;
    var id = top[i].coin.id;
    try {
      var chart = await loadChartLive(id, stats);
      var avg = m.avgDailyVolume(chart.total_volumes);
      if (avg) { chartAvg[id] = avg; console.log('  ok  ' + id + ' (avgVol7d $' + Math.round(avg).toLocaleString('en-US') + ')'); }
      else console.log('  ok-tanpa-volume ' + id);
    } catch (e) {
      console.log('  GAGAL ' + id + ' (' + e.message + ')');
    }
    if (i < top.length - 1) await sleep(m.CHART_DELAY_MS);
  }

  /* 3) Pass 2 (LOOP, cerminan app.js): peringkatkan ulang dengan skor nyata,
   * ambil chart untuk token 10 besar yang masih tanpa chart (satu per
   * iterasi, lalu peringkatkan ulang), sampai 10 besar lengkap ber-chart
   * atau budget percobaan habis. Satu ronde tidak cukup — smoke test
   * pertama berhenti di 9/10 karena token yang masuk 10 besar setelah
   * pass 2 justru belum ber-chart. */
  console.log('\nPass 2 (loop) — tutup kekurangan di 10 besar setelah re-ranking:');
  var attempted = {};
  top.forEach(function (r) { attempted[r.coin.id] = true; });
  while (attempts < m.MAX_CHART_ATTEMPTS) {
    rows = buildRows(chartAvg);
    var missing = m.missingTopIds(rows, chartAvg, 10).filter(function (id) { return !attempted[id]; });
    if (!missing.length) { console.log('  (10 besar sudah lengkap ber-chart)'); break; }
    console.log('  masih tanpa chart: ' + missing.join(', '));
    attempts++;
    await sleep(m.CHART_DELAY_MS);
    try {
      var chart2 = await loadChartLive(missing[0], stats);
      attempted[missing[0]] = true;
      var avg2 = m.avgDailyVolume(chart2.total_volumes);
      if (avg2) { chartAvg[missing[0]] = avg2; console.log('  ok  ' + missing[0] + ' (avgVol7d $' + Math.round(avg2).toLocaleString('en-US') + ')'); }
      else console.log('  ok-tanpa-volume ' + missing[0]);
    } catch (e) {
      attempted[missing[0]] = true;
      console.log('  GAGAL ' + missing[0] + ' (' + e.message + ')');
    }
  }
  if (attempts >= m.MAX_CHART_ATTEMPTS) console.log('  (batas MAX_CHART_ATTEMPTS tercapai)');

  /* 4) Verdict: 10 teratas final. */
  rows = buildRows(chartAvg);
  var top10 = rows.slice(0, 10);
  var realCount = top10.filter(function (r) { return !r.score.estimated; }).length;
  console.log('\n10 TERATAS FINAL (setelah load + enrichment):');
  top10.forEach(function (r, i) {
    console.log('  ' + (i + 1) + '. ' + r.coin.id + ' skor ' + r.score.total +
      (r.score.estimated ? ' [estimasi]' : ' [chart nyata]') +
      ' surge ' + r.score.surge + '/40' +
      (r.score.surgeRatio === null ? '' : ' rasio ' + r.score.surgeRatio + 'x'));
  });
  var fight = rows.find(function (r) { return r.coin.id === 'fight-2'; });
  if (fight) {
    console.log('FIGHT: skor ' + fight.score.total + (fight.score.estimated ? ' [estimasi]' : ' [chart nyata]') +
      ', surge ' + fight.score.surge + '/40' +
      (fight.score.surgeRatio === null ? '' : ', rasio ' + fight.score.surgeRatio + 'x'));
  } else {
    console.log('FIGHT: tidak ada di daftar (di luar filter / tidak lolos).');
  }
  console.log('\nStatistik chart: dicoba ' + stats.tried + ', berhasil ' + stats.ok +
    ', gagal ' + stats.failed + ', kena 429 ' + stats.rateLimited + 'x. Durasi ' +
    Math.round((Date.now() - t0) / 1000) + ' dtk.');
  console.log('HASIL: ' + realCount + '/10 top-10 ber-chart nyata.');
  if (realCount === 10) { console.log('TARGET TERCAPAI.'); process.exit(0); }
  console.log('TARGET BELUM TERCAPAI (butuh 10/10).');
  process.exit(1);
})().catch(function (e) {
  console.log('ERROR tak terduga: ' + (e && e.stack || e));
  process.exit(2);
});
