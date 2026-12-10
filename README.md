# Longtail Radar — Quiet Movers on Solana

Radar token kecil ekosistem Solana yang diam-diam menguat — di luar top-50,
diperingkat dengan **Skor Quiet Momentum (0–100)** dari data nyata CoinGecko.

Proyek hackathon **Long Tail (Superteam Earn × CoinGecko API)**, track **Analytics**.
Solo: Dwi Prasetyo (calmlet).

## Cara setup

Tidak ada build step, tidak ada dependensi, tidak ada API key.

```bash
# Opsi 1 — serve statis (disarankan)
python3 -m http.server 8000
# buka http://localhost:8000

# Opsi 2 — buka langsung
# double-click index.html (fetch ke CoinGecko tetap jalan karena endpoint publik mendukung CORS)
```

## Apa yang dibangun

Aplikasi web satu halaman (vanilla HTML/CSS/JS) yang menampilkan **Quiet Movers**:
token ekosistem Solana di luar top-50 (`market_cap_rank > 50`), market cap
≥ $1.000.000, volume 24j ≥ $50.000, tanpa stablecoin & wrapped.

- **Tabel Quiet Movers** — Token (ikon + nama + simbol), Harga, Market Cap,
  Volume 24j, 7d %, Skor Quiet Momentum (0–100 + bar), Sinyal
  ("Volume melonjak", "Trending", "Menguat 7 hari", "Likuiditas tinggi", dll).
- **Skor Quiet Momentum** — nilai jual produk, dijelaskan di UI (legenda
  "Bagaimana Skor Quiet Momentum dihitung?") dan di bawah ini.
- **Detail per token** — klik baris: sparkline harga 7 hari, harga, volume,
  market cap, rank, breakdown skor per komponen, dan link "Lihat di CoinGecko".
- **Filter yang benar-benar bekerja** — rentang market cap (min–maks),
  volume 24j minimum, urutan (Skor / Volume / Market Cap / Perubahan 7d).
- **Penanganan error yang jujur** — bila CoinGecko rate-limit (429) atau gagal,
  tabel TIDAK dikosongkan: tampil data terakhir beserta jamnya yang akurat
  ("Gagal memuat data baru — menampilkan data terakhir dari HH:MM WIB"),
  dan tombol Refresh terkunci 30–60 detik supaya tidak menembak ulang saat
  rate-limit. Cache darurat sampai 24 jam. Bila tidak ada data sama sekali,
  tampil state error. **Tidak pernah menampilkan angka palsu/fabrikasi.**
  Format angka: `$63.98M` / `$1.35B` (M = juta, B = miliar) di semua tempat.
- **Responsif mobile** — tabel scroll horizontal di layar kecil.
- **Cache 5 menit** — markets + trending di-cache di localStorage; chart per
  token di-cache 10 menit; auto-refresh tiap 5 menit.

## Bagaimana CoinGecko API dipakai

Tanpa API key — semua endpoint publik, fetch langsung dari browser.

| Endpoint | Dipakai untuk |
| --- | --- |
| `GET /coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=250&page=1&sparkline=true&price_change_percentage=24h,7d` | Daftar 250 token Solana + harga, market cap, volume, perubahan 7d/24j, sparkline 7 hari |
| `GET /search/trending` | Komponen Trending pada skor (15 poin bila token sedang trending) |
| `GET /coins/{id}/market_chart?vs_currency=usd&days=7` | Rata-rata volume harian 7 hari (array `total_volumes`) untuk komponen Volume surge — HANYA token teratas: pass 1 = 15 teratas by skor proksi, diambil SEQUENTIAL dengan jeda 5 dtk; pass 2 = LOOP sampai 10 besar lengkap ber-chart atau budget 25 percobaan habis (satu token per iterasi, lalu re-ranking). 429 di-retry sekali setelah backoff 15 dtk (hormati `Retry-After`); kegagalan di-cache 10 menit. Cache localStorage |

Daftar pengecualian stablecoin & wrapped:
`tether, usd-coin, dai, frax, usdd, first-digital-usd, paypal-usd, true-usd,
binance-usd, wrapped-bitcoin, wrapped-solana, weth, susde, usdgo, sofiusd`.
Token dengan `market_cap_rank` null (belum berperingkat) ikut dikecualikan,
karena tidak bisa dibuktikan berada di luar top-50.

### Rumus Skor Quiet Momentum (0–100)

- **Volume surge — maks 40.** Rasio = volume 24j / rata-rata volume harian
  7 hari (rata-rata semua titik `total_volumes`; tiap titik adalah volume 24j
  bergulir pada jam itu). Rasio ≥ 3x = 40 poin penuh; di bawah itu skala log:
  `40 × log(rasio) / log(3)`; rasio ≤ 1x = 0.
- **Momentum — maks 25.** Perubahan harga 7d (maks 15, dipetakan linear dari
  −20% s.d. +50%) + perubahan market cap 24j (maks 10, dipetakan dari −10%
  s.d. +20%).
- **Turnover / likuiditas — maks 20.** `total_volume / market_cap`, skala akar
  kuadrat, penuh pada turnover ≥ 0,5.
- **Trending — maks 15.** 15 poin bila token ada di `/search/trending`, 0 bila tidak.

**Total = jumlah komponen yang ditampilkan.** Tiap komponen dibulatkan ke
1 desimal dulu, baru dijumlahkan — supaya total di breakdown modal selalu
sama persis dengan jumlah komponennya (regresi QA 10 Des 23:26 WIB: WOO
tampil 18,9+22,2+18,4+0 = 59,5 tapi total 60).

**Bila `market_chart` gagal / rate-limit:** komponen surge memakai proksi
turnover (dibatasi 24 dari 40 poin) dan skor ditandai **"estimasi"** di tabel
dan di modal detail — tidak berpura-pura presisi.

**Data nyata diutamakan:** 15 token teratas (berdasarkan skor proksi awal)
diambil `market_chart` 7 hari-nya secara sequential dengan jeda 5 detik
(bukan paralel — request chart paralel/serentak adalah yang memicu
rate-limit CoinGecko di QA 10 Des 2026 malam, sehingga hanya ~6 token yang
kebagian chart dan 8 dari 10 besar tetap "estimasi"). Setelah skor nyata
dihitung dan peringkat berubah, pass 2 (LOOP) mengambil chart untuk token
yang kini masuk 10 besar tapi belum punya chart — satu per iterasi, lalu
peringkatkan ulang — sampai KE-10 TERATAS semuanya memakai rasio volume
dari `market_chart` nyata (bukan proksi), bila API mengizinkan. Satu ronde
pass 2 TIDAK cukup (dibuktikan smoke test live pertama: 9/10), karena
token yang masuk 10 besar lewat pass 2 bisa keluar lagi setelah skor
nyatanya dihitung. Hasil chart disimpan di `state.chartAvg` agar tidak
hilang saat tabel di-render ulang — ini perbaikan dari bug 10 Des 2026 di
mana skor chart sempat terbuang oleh `buildRows()` sehingga semua skor
tampil "estimasi". Bila sebagian chart tetap gagal (429 berulang), label
"estimasi" tetap jujur seperti sebelumnya.

**Tanpa API key (keputusan sadar):** situs ini statis (GitHub Pages, tanpa
backend/build step) — Demo API key yang ditaruh di `app.js` akan menjadi
publik di repo. Sebagai gantinya: cache 5–10 menit, chart hanya untuk token
teratas (pass 1: 15, pass 2 loop: tutup 10 besar, maks 25 percobaan, sequential
+ jeda 5 dtk, retry 429 sekali setelah backoff 15 dtk), kegagalan chart
di-cache 10 menit, dan tombol Refresh punya jeda paksa 30–60 detik setelah
gagal, supaya tidak memborbardir CoinGecko.

### Verifikasi dengan data nyata (10 Des 2026, dari VM build)

- `GET /coins/markets` (kategori `solana-ecosystem`, 250 token) → 200,
  setelah filter dasar tersisa **157 token**.
- Logika skor dijalankan di Node terhadap JSON nyata itu: **0 skor NaN/Infinity**,
  semua skor dalam 0–100.
- Contoh terhitung (skor proksi, sebelum chart): `fight-2` (#320) **77,7**
  (surge 24 + momentum 18,7 + turnover 20 + trending 15, sinyal "Trending");
  `woo-network` (#664) **63,9**; `ethena` (#54) **50,6**.
- Contoh dengan chart 7 hari nyata: `aave` rasio surge **0,89x** → skor **34,2**;
  `ethena` rasio **0,73x** → **34,8**; `coinbase-wrapped-btc` rasio **0,58x** → **12,3**.
  (Minggu ini tidak ada lonjakan volume pada token-token besar itu — skor rendah adalah hasil yang benar, bukan bug.)
- `node --check app.js` bersih; halaman tersaji 200 via `python3 -m http.server`.
- **Pemeriksaan browser sungguhan (10 Des 2026, 22:57–23:00 WIB)** — tabel
  tampil 156 token, modal detail + sparkline + breakdown skor konsisten,
  filter bekerja (volume min $10jt → 35 token). Ditemukan 5 masalah, semua
  diperbaiki 10 Des 2026 malam (commit "Perbaikan QA browser"):
  1. Refresh gagal + pesan error salah → refresh tidak lagi menghapus cache
     sebelum fetch; gagal fetch menampilkan data terakhir beserta jamnya yang
     akurat; jeda paksa 60 dtk (429) / 30 dtk (error lain); auto-refresh
     menghormati cache.
  2. Semua skor "estimasi" → akar masalah: skor chart terbuang oleh
     `buildRows()`; diperbaiki dengan `state.chartAvg`, 10 teratas kini
     memakai rasio volume dari `market_chart` nyata.
  3. Tabel meluber horizontal di 1920px → `table-layout: fixed` +
     `<colgroup>` lebar tetap + nama token ellipsis + wrap 1180px.
  4. Format market cap tidak konsisten ("jt" vs "M") → satu format
     standar kripto: `$63.98M` / `$1.35B` (M = juta, B = miliar).
  5. Nilai default filter tidak cocok dengan yang diterapkan → satu sumber
     kebenaran `DEFAULT_FILTERS`, input ditulis ulang dari state saat first load.
- **Verifikasi pasca-perbaikan (10 Des 2026, ~23:08 WIB):** `node test.js`
  **28/28 tes lolos** (rumus skor nyata/proksi, `fmtUSD`, filter default,
  `filterCoins`, sinyal). Smoke test API nyata via curl: 155 token lolos
  filter; `fight-2` chart 7 hari nyata (169 titik `total_volumes`,
  avgVol7d $42,4jt) → rasio surge **0,93x**, surge **0/40**, total **56,5**,
  `estimated=false` (dengan proksi lama skornya 78,6 — data nyata ternyata
  menunjukkan volumenya tidak melonjak; skor yang lebih rendah adalah hasil
  yang jujur). `fmtUSD`: $65.25M / $39.35M.
- **Belum terverifikasi:** render pasca-perbaikan di browser sungguhan
  (browser lokal VM tidak bisa membuka situs live) — akan dicek lagi lewat
  demo live di browser setelah redeploy.
- **REGRESI KRITIS — `buildRows is not defined` (10 Des 2026, ~23:32 WIB,
  commit 7a0beff):** QA browser menemukan banner kuning sejak load awal —
  "Gagal memuat data baru dari CoinGecko (buildRows is not defined)" —
  semua data yang tampil adalah cache, tombol Refresh macet di cooldown,
  enrichment 10 besar berhenti di 2/10. **Akar masalah:** `enrichWithCharts()`
  didefinisikan di luar blok `if (isBrowser)` tapi pass 2-nya memanggil
  `buildRows()` yang dideklarasikan DI DALAM blok itu — di `'use strict'`,
  deklarasi fungsi dalam blok hanya berlaku di dalam blok (block-scoped),
  jadi di halaman nyata namanya tidak terdefinisi. Tes Node tidak
  menangkapnya: `test.js` hanya memanggil fungsi murni yang diekspor (blok
  `isBrowser` tidak pernah dieksekusi di Node) dan `test-live.js` hanya
  MENCERMINKAN logika enrichment dengan `buildRows` lokal sendiri — keduanya
  tidak pernah mengeksekusi jalur init halaman yang sebenarnya.
  **Perbaikan:** (1) `enrichWithCharts()` dipindah ke DALAM blok
  `if (isBrowser)`; (2) `refresh()` dipecah jadi dua fase — gagalnya
  enrichment kini ditangani sendiri (banner "Data terbaru berhasil dimuat,
  tapi chart 7 hari gagal diperbarui…", tanpa jeda paksa) dan tidak bisa
  lagi menyamar sebagai "gagal memuat data baru"; tombol menunjukkan
  "Memuat chart…" selama enrichment; (3) teks modal dibedakan — sparkline
  harga 7 hari (dari payload markets) vs data volume 7 hari (dari
  `/market_chart`) — kasus BABYDOGE yang sparkline-nya tergambar tapi
  teksnya "chart 7 hari tidak tersedia"; (4) kolom Harga dilebarkan
  96px → 150px supaya `$0.000000000211` tidak terpotong jadi
  "$0.00000…"; (5) total skor = jumlah komponen yang dibulatkan (WOO
  59,5 vs 60). **Tes regresi baru `test-page-load.js`** (jsdom): memuat
  `index.html` + `app.js` yang sesungguhnya, mock fetch CoinGecko, dan
  menegaskan jalur init selesai tanpa ReferenceError, banner tidak
  mengklaim gagal muat, tombol Refresh kembali normal, 10 besar selesai
  ber-chart nyata, dan teks modal konsisten. Tes ini **GAGAL di kode
  7a0beff** (banner `buildRows is not defined` + tombol macet di cooldown)
  dan **16/16 LOLOS** setelah perbaikan. `node test.js` **50/50** (termasuk
  invarian total = jumlah komponen, sweep 30 token sintetis).
- **Perbaikan cakupan chart 7 hari (10 Des 2026, ~23:24 WIB):** QA browser
  23:11–23:14 WIB menemukan hanya 2 dari 10 besar ber-chart nyata (WOO,
  Sushi); 8 lainnya "estimasi". Akar masalah: request chart paralel +
  jeda 1,2 dtk memicu rate-limit CoinGecko (API publik tanpa key), dan
  kegagalan 429 langsung di-cache 10 menit tanpa retry. Perbaikan: pass 1
  = 15 teratas sequential + jeda 5 dtk; 429 di-retry sekali setelah backoff
  (hormati `Retry-After` dari CoinGecko — 60 dtk saat dites); pass 2 =
  LOOP sampai 10 besar lengkap ber-chart atau budget 25 percobaan habis;
  harga sangat kecil diformat desimal biasa (`$0.000000000211`, bukan
  `$2.11e-10`). Smoke test live 1 (jeda 2,5 dtk, pass 2 satu ronde, cold
  run): **9/10** — dogwifcoin + official-trump masuk 10 besar lewat pass 2
  lalu keluar lagi setelah skor nyatanya dihitung, dan
  `societe-generale-forge-eurcv` naik ke #9 tanpa chart; inilah bukti pass
  2 harus loop (3× 429, semua pulih setelah backoff; 237 dtk). Smoke test
  live 2 (jeda 5 dtk, pass 2 loop, cold run tanpa cache): **10/10 top-10
  ber-chart nyata, 18/18 request chart berhasil, 0× 429, 110 dtk** — 10
  besar final: metaplex 68,8; woo-network 58; sushi 57,9; apecoin 57,7;
  bio-protocol 52,9; chip-2 50,6; starknet 42,2; fight-2 41,6 (surge 0/40,
  rasio 0,93x); bless-2 40,3; portal-2 40,1. `node test.js` **46/46 tes
  lolos** (termasuk regresi `fmtPrice` tanpa notasi ilmiah dan
  `missingTopIds` untuk pass 2). Screenshot README diganti dengan bukti
  pasca-perbaikan (`demo-main-fixed-01.png`, `demo-modal-fixed-01.png`).

## Screenshots

- `qa-screenshots/demo-main-fixed-01.png` dan `qa-screenshots/demo-modal-fixed-01.png`:
  tangkapan QA browser 10 Des 2026 **pasca-perbaikan** (tabel muat penuh di
  1920px, format `$63.98M` konsisten, filter default benar) — bukti perbaikan
  5 masalah QA pertama.
- `qa-screenshots/demo-main-01.png` dan `qa-screenshots/demo-modal-01.png`:
  tangkapan QA browser 10 Des 2026 **sebelum perbaikan** (bukti masalah #3 —
  tabel terpotong di "MARKET CAP" — dan tampilan modal).
- `qa-screenshots/demo-error-buildrows-01.png`: tangkapan QA browser 10 Des
  2026 23:26 WIB — bukti regresi `buildRows is not defined` (banner kuning,
  semua data cache, enrichment macet di 2/10).
  Tidak ada screenshot yang difabrikasi.

## Struktur repo

```
index.html      — struktur halaman + legenda rumus
app.js          — fetch CoinGecko, logika skor (fungsi murni, bisa dites di Node), render, filter, modal
styles.css      — tema gelap, responsif, layout tabel tetap
test.js         — tes regresi Node (node test.js), 50 cek: rumus skor, fmtUSD, fmtPrice, filter, sinyal, cakupan chart, invarian total = jumlah komponen
test-live.js    — smoke test LIVE terhadap API CoinGecko nyata (node test-live.js, ~1-2 menit): berapa dari 10 teratas yang ber-chart nyata; keluar 0 bila 10/10
test-page-load.js — tes regresi LOAD-HALAMAN (node test-page-load.js): memuat index.html + app.js asli ke jsdom dengan mock fetch, menegaskan jalur init selesai tanpa ReferenceError + 10 besar ber-chart nyata; butuh jsdom: npm install --prefix .test-harness jsdom
.test-harness/  — package.json + lock jsdom (devDependency tes saja, bukan bagian produk); node_modules/ tidak ikut commit
README.md       — dokumen ini
submit-draft.md — draf submisi hackathon
qa-screenshots/ — tangkapan QA browser (pra-perbaikan, bukti)
```

## Catatan

Skor bukan saran investasi — ini radar, bukan rekomendasi beli. Data oleh
[CoinGecko](https://www.coingecko.com/).
