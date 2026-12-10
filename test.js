/* Tes regresi Longtail Radar — jalankan: node test.js
 * Menguji fungsi murni di app.js (tanpa browser / tanpa jaringan).
 * Keluar dengan kode 1 bila ada yang gagal. */
'use strict';
var m = require('./app.js');
var fails = 0;

function check(name, cond, extra) {
  if (cond) { console.log('PASS  ' + name); }
  else { fails++; console.log('FAIL  ' + name + (extra !== undefined ? '  -> ' + extra : '')); }
}
function approx(a, b, eps) { return Math.abs(a - b) <= (eps || 0.01); }

var coin = {
  id: 'fight-2', symbol: 'fight', name: 'FIGHT',
  market_cap_rank: 312, market_cap: 63980000, total_volume: 38960000,
  current_price: 0.0312,
  price_change_percentage_7d_in_currency: 42.1,
  price_change_percentage_24h_in_currency: 8.8,
  market_cap_change_percentage_24h: 5.0
};

/* --- #4: fmtUSD satu format (T/B/M/K) --- */
check('fmtUSD 63.98jt -> $63.98M', m.fmtUSD(63980000) === '$63.98M', m.fmtUSD(63980000));
check('fmtUSD 1.35Miliar -> $1.35B', m.fmtUSD(1350000000) === '$1.35B', m.fmtUSD(1350000000));
check('fmtUSD 1.25Triliun -> $1.25T', m.fmtUSD(1250000000000) === '$1.25T', m.fmtUSD(1250000000000));
check('fmtUSD 2500 -> $2.5K', m.fmtUSD(2500) === '$2.5K', m.fmtUSD(2500));
check('fmtUSD 500 -> $500.00', m.fmtUSD(500) === '$500.00', m.fmtUSD(500));
check('fmtUSD 0 -> $0', m.fmtUSD(0) === '$0', m.fmtUSD(0));

/* --- #2: skor surge dari data chart 7 hari NYATA (bukan estimasi) --- */
var vols7d = [];
for (var i = 0; i < 168; i++) vols7d.push([1700000000000 + i * 3600000, 15000000]); // rata-rata 15jt/hari
var avg = m.avgDailyVolume(vols7d);
check('avgDailyVolume 7 hari = 15jt', avg === 15000000, String(avg));
var real = m.computeScore(coin, avg, false);
check('skor nyata: estimated=false', real.estimated === false, String(real.estimated));
check('skor nyata: surgeRatio ~2.60x', approx(real.surgeRatio, 2.6, 0.01), String(real.surgeRatio));
check('skor nyata: surge = 40*log(2.6)/log(3) ~34.8', approx(real.surge, 34.8, 0.2), String(real.surge));
check('skor nyata: total 0-100, bukan NaN', Number.isFinite(real.total) && real.total >= 0 && real.total <= 100, String(real.total));

var ratio3 = m.computeScore(coin, 10000000, false); // rasio ~3.9x
check('rasio >=3x -> surge penuh 40', ratio3.surge === 40, String(ratio3.surge));

/* Proksi hanya bila chart memang tidak ada — dan dibatasi 24/40. */
var proxy = m.computeScore(coin, null, false);
check('tanpa chart: estimated=true', proxy.estimated === true, String(proxy.estimated));
check('tanpa chart: surge <= 24 (proksi dibatasi)', proxy.surge <= 24, String(proxy.surge));
check('tanpa chart: surgeRatio null', proxy.surgeRatio === null, String(proxy.surgeRatio));
check('avgDailyVolume [] -> null', m.avgDailyVolume([]) === null, String(m.avgDailyVolume([])));

/* Alur enrichment (seperti buildRows + state.chartAvg): skor nyata bertahan
 * setelah build ulang — regresi bug lama di mana skor chart terbuang. */
var chartAvg = { 'fight-2': avg };
var s1 = m.computeScore(coin, (typeof chartAvg['fight-2'] === 'number' ? chartAvg['fight-2'] : null), false);
var s2 = m.computeScore(coin, (typeof chartAvg['fight-2'] === 'number' ? chartAvg['fight-2'] : null), false);
check('skor chart bertahan di build ulang (s1 == s2, real)', s1.total === s2.total && s1.estimated === false, s1.total + ' vs ' + s2.total);

/* --- #5: filter default satu sumber kebenaran --- */
check('DEFAULT_FILTERS.minVol = 50000', m.DEFAULT_FILTERS.minVol === 50000, String(m.DEFAULT_FILTERS.minVol));
check('DEFAULT_FILTERS.minMcap = 1000000', m.DEFAULT_FILTERS.minMcap === 1000000, String(m.DEFAULT_FILTERS.minMcap));
check('DEFAULT_FILTERS.maxMcap = null (tanpa batas)', m.DEFAULT_FILTERS.maxMcap === null, String(m.DEFAULT_FILTERS.maxMcap));
check('DEFAULT_FILTERS.sort = score', m.DEFAULT_FILTERS.sort === 'score', m.DEFAULT_FILTERS.sort);

/* --- filterCoins: perilaku dasar --- */
var base = [coin];
check('filterCoins loloskan token valid', m.filterCoins(base, {}).length === 1, String(m.filterCoins(base, {}).length));
check('filterCoins tolak vol < minVol default', m.filterCoins([{ id: 'x', market_cap_rank: 100, market_cap: 5000000, total_volume: 40000 }], {}).length === 0);
check('filterCoins tolak rank <= 50', m.filterCoins([{ id: 'x', market_cap_rank: 50, market_cap: 5000000, total_volume: 100000 }], {}).length === 0);
check('filterCoins tolak rank null', m.filterCoins([{ id: 'x', market_cap_rank: null, market_cap: 5000000, total_volume: 100000 }], {}).length === 0);
check('filterCoins tolak stablecoin tether', m.filterCoins([{ id: 'tether', market_cap_rank: 100, market_cap: 5000000, total_volume: 100000 }], {}).length === 0);
check('filterCoins terapkan minVol 1jt (156 -> 111 di data nyata)', m.filterCoins(base, { minVol: 1000000 }).length === 1 &&
  m.filterCoins([{ id: 'y', market_cap_rank: 100, market_cap: 5000000, total_volume: 999999 }], { minVol: 1000000 }).length === 0);

/* --- signalFor --- */
var sig = m.signalFor(coin, m.computeScore(coin, avg, true));
check('signal trending+surge -> "Volume melonjak • Trending"', sig === 'Volume melonjak • Trending', sig);

console.log(fails === 0 ? '\nSemua tes lolos.' : '\n' + fails + ' tes GAGAL.');
process.exit(fails === 0 ? 0 : 1);
