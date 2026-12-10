/* Tes regresi LOAD-HALAMAN Longtail Radar — jalankan: node test-page-load.js
 *
 * MENGAPA TES INI ADA (10 Des 2026, commit 7a0beff): koordinator sebelumnya
 * mengklaim test.js 46/46 lolos + smoke test Node 10/10 top-10 ber-chart
 * nyata, tapi di browser sungguhan halaman menampilkan banner
 * "Gagal memuat data baru dari CoinGecko (buildRows is not defined)" dan
 * semua data yang tampil adalah cache. Penyebab: `enrichWithCharts()` yang
 * didefinisikan di luar blok `if (isBrowser)` memanggil `buildRows()` yang
 * dideklarasikan DI DALAM blok itu — di 'use strict', deklarasi fungsi
 * dalam blok hanya berlaku di dalam blok (block-scoped), jadi di luar blok
 * namanya tidak terdefinisi. test.js hanya memanggil fungsi murni yang
 * diekspor (blok isBrowser tidak pernah dieksekusi di Node), dan
 * test-live.js hanya MENCERMINKAN logika enrichment dengan buildRows lokal
 * sendiri — keduanya tidak pernah mengeksekusi jalur init halaman yang
 * sebenarnya, sehingga ReferenceError ini lolos.
 *
 * Tes ini mengeksekusi jalur init yang SEBENARNYA: memuat index.html +
 * app.js yang sesungguhnya ke dalam jsdom, memasang mock fetch CoinGecko,
 * membiarkan DOMContentLoaded -> refresh(false) -> enrichment berjalan,
 * lalu menegaskan: tidak ada ReferenceError, banner tidak mengklaim gagal
 * muat, tombol Refresh kembali normal, dan 10 besar selesai ber-chart nyata.
 *
 * Prasyarat: jsdom (devDependency tes saja, BUKAN bagian produk):
 *   npm install --prefix .test-harness jsdom
 * Satu-satunya penyimpangan dari kode produksi: CHART_DELAY_MS dipangkas
 * dari 5000 ms menjadi 5 ms lewat penggantian string pada sumber app.js
 * yang dimuat (supaya tes selesai dalam hitungan detik, bukan menit).
 * Tidak ada logika lain yang diubah.
 *
 * Keluar dengan kode 1 bila ada yang gagal. */
'use strict';
var fs = require('fs');
var path = require('path');

var JSDOM;
try {
  JSDOM = require('jsdom').JSDOM;
} catch (e) {
  JSDOM = require('./.test-harness/node_modules/jsdom').JSDOM;
}

var fails = 0;
function check(name, cond, extra) {
  if (cond) { console.log('PASS  ' + name); }
  else { fails++; console.log('FAIL  ' + name + (extra !== undefined ? '  -> ' + extra : '')); }
}
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

/* ---------- Data mock CoinGecko ---------- */
function makeCoin(i) {
  var prices = [];
  for (var p = 0; p < 168; p++) prices.push(0.01 + p * 0.0001);
  return {
    id: 't' + (i < 10 ? '0' + i : i),
    symbol: 't' + i,
    name: 'Test Token ' + i,
    image: 'https://example.com/img.png',
    market_cap_rank: 51 + i,
    market_cap: 5000000 + i * 1000000,
    total_volume: 500000 + i * 200000,
    current_price: i === 3 ? 2.11e-10 : 0.01 + i * 0.005,
    price_change_percentage_24h_in_currency: 1 + i,
    price_change_percentage_7d_in_currency: 5 + i * 2,
    market_cap_change_percentage_24h: 2 + i,
    sparkline_in_7d: { price: prices }
  };
}
var COINS = [];
for (var i = 0; i < 20; i++) COINS.push(makeCoin(i));

function chartFor(id) {
  var vols = [];
  for (var p = 0; p < 168; p++) vols.push([1700000000000 + p * 3600000, 250000]);
  return { prices: [], total_volumes: vols };
}

function mockFetch(url) {
  if (url.indexOf('/coins/markets') !== -1) {
    return Promise.resolve({ status: 200, ok: true, headers: { get: function () { return null; } }, json: function () { return Promise.resolve(COINS); } });
  }
  if (url.indexOf('/search/trending') !== -1) {
    return Promise.resolve({ status: 200, ok: true, headers: { get: function () { return null; } }, json: function () { return Promise.resolve({ coins: [{ item: { id: 't01' } }, { item: { id: 't02' } }] }); } });
  }
  var m = url.match(/\/coins\/([^/]+)\/market_chart/);
  if (m) {
    /* t03 sengaja dibuat GAGAL (500) supaya ada token yang tetap memakai
     * skor estimasi — dipakai untuk menguji teks modal kasus estimasi
     * (sparkline harga tersedia, data volume tidak). */
    if (m[1] === 't03') {
      return Promise.resolve({ status: 500, ok: false, headers: { get: function () { return null; } }, json: function () { return Promise.resolve({}); } });
    }
    return Promise.resolve({ status: 200, ok: true, headers: { get: function () { return null; } }, json: function () { return Promise.resolve(chartFor(m[1])); } });
  }
  return Promise.resolve({ status: 404, ok: false, headers: { get: function () { return null; } }, json: function () { return Promise.resolve({}); } });
}

(async function main() {
  var dir = __dirname;
  var html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  var appSrc = fs.readFileSync(path.join(dir, 'app.js'), 'utf8');

  /* Percepatan khusus tes (lihat header): jeda antar request chart 5 dtk
   * -> 5 ms. Bila pola ini tidak ditemukan, tes GAGAL eksplisit daripada
   * berjalan dengan pacing produksi (15 token x 5 dtk = >1 menit). */
  if (appSrc.indexOf('var CHART_DELAY_MS = 5000;') === -1) {
    console.log('FAIL  pola CHART_DELAY_MS produksi tidak ditemukan di app.js — harness kedaluwarsa');
    process.exit(1);
  }
  appSrc = appSrc.replace('var CHART_DELAY_MS = 5000;', 'var CHART_DELAY_MS = 5;');

  if (html.indexOf('<script src="app.js"></script>') === -1) {
    console.log('FAIL  tag <script src="app.js"> tidak ditemukan di index.html');
    process.exit(1);
  }
  /* PENTING: pakai fungsi replacer — String.replace menafsirkan pola $'
   * di dalam string pengganti, dan app.js penuh dengan '$' (fmtUSD /
   * fmtPrice), yang akan merusak skrip yang disuntikkan. */
  html = html.replace('<script src="app.js"></script>', function () {
    return '<script>\n' + appSrc + '\n</script>';
  });

  var pageErrors = [];
  var dom = new JSDOM(html, {
    url: 'https://abangdwie.github.io/longtail-radar/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    beforeParse: function (window) {
      window.fetch = mockFetch;
      /* jsdom tanpa paket `canvas` mengembalikan null dari getContext —
       * stub konteks 2d no-op supaya drawSparkline di modal tidak throw. */
      window.HTMLCanvasElement.prototype.getContext = function () {
        return { clearRect: function () {}, beginPath: function () {}, moveTo: function () {},
          lineTo: function () {}, stroke: function () {}, strokeStyle: '', lineWidth: 0 };
      };
      window.addEventListener('error', function (ev) {
        pageErrors.push(ev.message || String(ev.error || 'error'));
      });
    }
  });
  var window = dom.window;
  var document = window.document;

  /* Tunggu init selesai: indikator loading hilang DAN tombol sudah keluar
   * dari keadaan kerja ('Memuat…' saat load markets, 'Memuat chart…'
   * saat enrichment). Keadaan akhir yang sah: 'Refresh' (sukses) atau
   * 'Tunggu N dtk' (jalur gagal + cooldown). Batas 20 detik — pacing tes
   * 5 ms/token, jadi ini longgar. */
  var settled = false;
  for (var t = 0; t < 400; t++) {
    await sleep(50);
    var loadingEl = document.getElementById('loading');
    var btn = document.getElementById('btn-refresh');
    if (loadingEl && loadingEl.style.display === 'none' &&
        btn && (btn.textContent === 'Refresh' || btn.textContent.indexOf('Tunggu') === 0)) { settled = true; break; }
  }
  check('init halaman selesai dalam batas waktu', settled, settled ? '' : 'timeout 20 dtk');

  var banner = document.getElementById('banner');
  var bannerText = banner ? banner.textContent : '';
  var tbody = document.getElementById('tbody');
  var rows = tbody ? tbody.querySelectorAll('tr') : [];
  var btnText = document.getElementById('btn-refresh').textContent;
  var lastUpdated = document.getElementById('last-updated').textContent;

  check('tidak ada ReferenceError buildRows (banner)', bannerText.indexOf('buildRows is not defined') === -1, bannerText);
  check('tidak ada page error yang tertangkap', pageErrors.length === 0, pageErrors.join(' | '));
  check('banner TIDAK mengklaim gagal muat data baru', bannerText.indexOf('Gagal memuat data baru') === -1, bannerText);
  check('tombol Refresh kembali ke keadaan normal', btnText === 'Refresh', JSON.stringify(btnText));
  check('tabel ter-render (>= 10 baris)', rows.length >= 10, String(rows.length));
  check('stempel "Terakhir diperbarui" terisi', lastUpdated !== '—' && lastUpdated.length > 0, JSON.stringify(lastUpdated));

  /* 10 besar harus selesai ber-chart nyata (mock mengembalikan chart untuk
   * semua token): tidak ada badge 'estimasi' di 10 baris pertama. */
  var estCount = 0;
  for (var r = 0; r < Math.min(10, rows.length); r++) {
    if (rows[r].querySelector('.badge.est')) estCount++;
  }
  check('10 besar selesai ber-chart nyata (0 label estimasi)', estCount === 0,
    estCount + ' dari 10 besar masih berlabel estimasi');

  /* Harga sangat kecil (token t03 = BABYDOGE-like) ter-render tanpa
   * notasi ilmiah. */
  var bodyText = tbody ? tbody.textContent : '';
  check('harga kecil tanpa notasi ilmiah di tabel', bodyText.indexOf('e-10') === -1 && bodyText.indexOf('$0.000000000211') !== -1,
    'sel harga t03 tidak ditemukan / masih ilmiah');

  /* Modal — total breakdown harus sama dengan jumlah komponennya, dan
   * teks harus membedakan sparkline harga (tersedia) vs data volume
   * (tidak tersedia). */
  function breakdownSumsUp() {
    var h3 = document.querySelector('#modal-breakdown h3');
    var pts = document.querySelectorAll('#modal-breakdown .pts');
    if (!h3 || pts.length !== 4) return false;
    var total = parseFloat((h3.textContent.match(/:\s*([\d.]+)\s*\//) || [])[1]);
    var sum = 0;
    for (var q = 0; q < pts.length; q++) sum += parseFloat(pts[q].textContent) || 0;
    return Math.abs(total - Math.round(sum * 10) / 10) < 0.051;
  }
  var rowT03 = tbody ? tbody.querySelector('tr[data-id="t03"]') : null;
  check('baris t03 (estimasi) ada di tabel', !!rowT03);
  if (rowT03) {
    rowT03.click();
    await sleep(100);
    var subT03 = document.getElementById('modal-sub').textContent;
    var noteElT03 = document.getElementById('spark-note');
    var noteT03 = noteElT03 ? noteElT03.textContent : null;
    check('modal estimasi: teks menyebut data VOLUME tidak tersedia (bukan "chart tidak tersedia")',
      subT03.indexOf('data volume 7 hari tidak tersedia') !== -1 && subT03.indexOf('chart 7 hari tidak tersedia') === -1, subT03);
    check('modal estimasi: catatan menjelaskan sparkline harga tetap tersedia',
      noteT03 !== null && noteT03.indexOf('Sparkline harga') !== -1 && noteT03.indexOf('data volume 7 hari') !== -1,
      noteT03 === null ? 'elemen #spark-note tidak ada' : noteT03);
    check('modal estimasi: total breakdown = jumlah komponen', breakdownSumsUp());
    document.getElementById('modal-close').click();
  }
  var rowTop = tbody ? tbody.querySelector('tr') : null;
  if (rowTop) {
    rowTop.click();
    await sleep(100);
    var subTop = document.getElementById('modal-sub').textContent;
    var noteElTop = document.getElementById('spark-note');
    check('modal chart nyata: teks menyebut skor dari data chart 7 hari',
      subTop.indexOf('Skor surge dari data chart 7 hari') !== -1, subTop);
    check('modal chart nyata: catatan sparkline kosong',
      noteElTop !== null && noteElTop.textContent === '',
      noteElTop === null ? 'elemen #spark-note tidak ada' : JSON.stringify(noteElTop.textContent));
    check('modal chart nyata: total breakdown = jumlah komponen', breakdownSumsUp());
    document.getElementById('modal-close').click();
  }

  window.close();
  console.log(fails === 0 ? '\nSemua tes load-halaman lolos.' : '\n' + fails + ' tes load-halaman GAGAL.');
  process.exit(fails === 0 ? 0 : 1);
})().catch(function (e) {
  console.log('ERROR tak terduga: ' + (e && e.stack || e));
  process.exit(1);
});
