# Fú Cái — Laporan Keuangan (Web App)

Website laporan keuangan bersama untuk 3 partner Fú Cái. Data tersimpan di satu
database (bukan di browser masing-masing), jadi semua partner melihat angka
yang sama secara real-time dari HP atau laptop mana pun.

## Yang sudah ada

- Login terpisah untuk tiap partner (bukan satu password bersama)
- Menu & HPP otomatis (ubah harga bahan di Pengaturan, HPP semua menu ikut update)
- Catat penjualan per channel (Dine-in, GoFood, GrabFood, ShopeeFood) — komisi otomatis kepotong sesuai channel
- Catat pengeluaran harian
- Stok ayam — catat pembelian, konsumsi dihitung otomatis dari penjualan, ada peringatan kalau stok mau habis
- Laporan laba rugi otomatis per bulan
- Modal & bagi hasil antar partner
- AI Insight — ringkasan & saran otomatis dari Groq (dipanggil dari server, API key aman, tidak pernah dikirim ke browser)
- Soft-delete — data yang dihapus tetap tersimpan di database (tidak benar-benar hilang), supaya ada jejak kalau ada yang perlu dicek ulang
- Tampilan responsif — nyaman dipakai di HP maupun laptop

## Deploy ke Railway (langkah demi langkah)

1. **Push folder ini ke GitHub** (repo baru, boleh private).
2. Buka [railway.app](https://railway.app) → **New Project** → **Deploy from GitHub repo** → pilih repo ini.
3. Di project yang sama, klik **+ New** → **Database** → **Add PostgreSQL**.
   Railway otomatis membuat variabel `DATABASE_URL` dan menyambungkannya ke service web kamu — kamu tidak perlu isi manual.
4. Klik service web-nya → tab **Variables** → tambahkan:
   - `SESSION_SECRET` — isi string acak panjang (boleh generate di https://generate-secret.vercel.app/32 atau ketik asal 32+ karakter)
   - `SETUP_CODE` — kode rahasia untuk pendaftaran akun (jangan pakai default `fucai2026`, ganti dengan kode kalian sendiri)
   - `GROQ_API_KEY` — API key Groq kalian
   - `GROQ_MODEL` — boleh dikosongkan (default `llama-3.3-70b-versatile`)
   - `NODE_ENV` — isi `production`
5. Railway otomatis build & deploy. Setelah selesai, klik **Settings** → **Generate Domain** untuk dapat URL publik (mis. `fu-cai.up.railway.app`).
6. Buka URL itu di browser → klik **Daftar Partner Baru** → masukkan `SETUP_CODE` yang kalian set tadi → buat akun untuk masing-masing dari 3 partner (username & password sendiri-sendiri, jangan sharing 1 akun).
7. Selesai — buka URL yang sama dari HP siapa pun, semua orang login dengan akunnya sendiri dan lihat data yang sama.

Setiap kali server pertama kali nyala, tabel database & 5 menu default otomatis
dibuat sendiri (lihat `schema.sql` / `db.js`) — tidak perlu migrasi manual.

## Menjalankan di komputer sendiri (opsional, untuk coba-coba dulu)

```bash
npm install
cp .env.example .env
# isi DATABASE_URL di .env dengan Postgres lokal atau Postgres gratis (mis. Neon/Supabase)
npm start
```

Buka `http://localhost:3000`.

## Catatan keamanan

- Ganti `SETUP_CODE` dan `SESSION_SECRET` dari nilai contoh sebelum dipakai sungguhan — siapa pun yang tahu `SETUP_CODE` bisa daftar akun.
- `GROQ_API_KEY` hanya hidup di server (environment variable Railway), tidak pernah dikirim ke browser — aman dari pencurian lewat inspect element.
- Data yang "dihapus" di aplikasi sebenarnya di-soft-delete (disembunyikan, bukan dihapus permanen dari database) supaya ada jejak audit antar partner.
- Railway Hobby plan sudah termasuk PostgreSQL — tidak perlu tambah biaya lain untuk database.

## Struktur file

- `server.js` — Express app, semua endpoint API, autentikasi
- `db.js` — koneksi Postgres & inisialisasi skema otomatis
- `schema.sql` — struktur tabel database
- `groq.js` — pemanggilan Groq API dari server (server-side, aman)
- `public/index.html` — seluruh frontend (satu file, HTML+CSS+JS, tanpa build step)
