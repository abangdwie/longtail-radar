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
  tampil pesan jelas + pakai data cache (localStorage, TTL 5 menit; cache
  darurat sampai 24 jam bila tidak ada data segar). Bila tidak ada data sama
  sekali, tampil state error. **Tidak pernah menampilkan angka palsu/fabrikasi.**
- **Responsif mobile** — tabel scroll horizontal di layar kecil.
- **Cache 5 menit** — markets + trending di-cache di localStorage; chart per
  token di-cache 10 menit; auto-refresh tiap 5 menit.

## Bagaimana CoinGecko API dipakai

Tanpa API key — semua endpoint publik, fetch langsung dari browser.

| Endpoint | Dipakai untuk |
| --- | --- |
| `GET /coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=250&page=1&sparkline=true&price_change_percentage=24h,7d` | Daftar 250 token Solana + harga, market cap, volume, perubahan 7d/24j, sparkline 7 hari |
| `GET /search/trending` | Komponen Trending pada skor (15 poin bila token sedang trending) |
| `GET /coins/{id}/market_chart?vs_currency=usd&days=7` | Rata-rata volume harian 7 hari (array `total_volumes`) untuk komponen Volume surge — hanya untuk 10 token teratas, diambil bertahap (concurrency 2, jeda 1,2 dtk), dengan cache localStorage |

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

**Bila `market_chart` gagal / rate-limit:** komponen surge memakai proksi
turnover (dibatasi 24 dari 40 poin) dan skor ditandai **"estimasi"** di tabel
dan di modal detail — tidak berpura-pura presisi.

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
- **Belum terverifikasi:** render di browser sungguhan (browser lokal VM tidak
  bisa membuka situs live) — akan dites lewat demo live di browser setelah deploy.

## Screenshots

Akan ditambahkan setelah deploy. (Belum ada screenshot — tidak ada yang difabrikasi.)

## Struktur repo

```
index.html      — struktur halaman + legenda rumus
app.js          — fetch CoinGecko, logika skor (fungsi murni, bisa dites di Node), render, filter, modal
styles.css      — tema gelap, responsif
README.md       — dokumen ini
submit-draft.md — draf submisi hackathon
```

## Catatan

Skor bukan saran investasi — ini radar, bukan rekomendasi beli. Data oleh
[CoinGecko](https://www.coingecko.com/).
