CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS settings (
  id INT PRIMARY KEY DEFAULT 1,
  harga_ayam_per_kg NUMERIC NOT NULL DEFAULT 38000,
  berat_ayam_gram NUMERIC NOT NULL DEFAULT 150,
  nasi_per_porsi NUMERIC NOT NULL DEFAULT 1000,
  sayur_per_porsi NUMERIC NOT NULL DEFAULT 500,
  minyak_gas_per_porsi NUMERIC NOT NULL DEFAULT 500,
  kemasan_per_porsi NUMERIC NOT NULL DEFAULT 2000,
  hari_buka_per_bulan NUMERIC NOT NULL DEFAULT 26,
  target_porsi_per_hari NUMERIC NOT NULL DEFAULT 40,
  komisi_gofood NUMERIC NOT NULL DEFAULT 0.20,
  komisi_grabfood NUMERIC NOT NULL DEFAULT 0.27,
  komisi_shopeefood NUMERIC NOT NULL DEFAULT 0.20,
  stok_ayam_minimum_kg NUMERIC NOT NULL DEFAULT 5,
  CONSTRAINT single_row CHECK (id = 1)
);

CREATE TABLE IF NOT EXISTS menus (
  id SERIAL PRIMARY KEY,
  nama TEXT NOT NULL,
  bumbu NUMERIC NOT NULL DEFAULT 0,
  harga NUMERIC NOT NULL DEFAULT 0,
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ DEFAULT now(),
  deleted_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS sales (
  id SERIAL PRIMARY KEY,
  tanggal DATE NOT NULL,
  menu_id INT REFERENCES menus(id),
  qty INT NOT NULL CHECK (qty > 0),
  channel TEXT NOT NULL CHECK (channel IN ('dinein','gofood','grabfood','shopeefood')),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ DEFAULT now(),
  deleted_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS expenses (
  id SERIAL PRIMARY KEY,
  tanggal DATE NOT NULL,
  kategori TEXT NOT NULL,
  jumlah NUMERIC NOT NULL CHECK (jumlah >= 0),
  catatan TEXT,
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ DEFAULT now(),
  deleted_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS partners (
  id SERIAL PRIMARY KEY,
  nama TEXT NOT NULL,
  bentuk TEXT,
  nilai NUMERIC NOT NULL DEFAULT 0,
  persen NUMERIC NOT NULL DEFAULT 0,
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ DEFAULT now(),
  deleted_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS stock_ayam (
  id SERIAL PRIMARY KEY,
  tanggal DATE NOT NULL,
  tipe TEXT NOT NULL CHECK (tipe IN ('masuk','keluar')),
  jumlah_kg NUMERIC NOT NULL CHECK (jumlah_kg > 0),
  catatan TEXT,
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ DEFAULT now(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_sales_tanggal ON sales(tanggal);
CREATE INDEX IF NOT EXISTS idx_expenses_tanggal ON expenses(tanggal);
CREATE INDEX IF NOT EXISTS idx_stock_tanggal ON stock_ayam(tanggal);

/* =====================================================================
   MIGRASI v2 — semua idempotent, aman dijalankan ulang setiap boot.
   ===================================================================== */

/* --- Kemasan dipisah per channel -------------------------------------
   Dine-in makan di piring, bukan box sekali pakai. Sebelumnya semua
   channel kena kemasan_per_porsi, jadi HPP dine-in ketinggian.
   kemasan_per_porsi sekarang khusus delivery.                        */
ALTER TABLE settings ADD COLUMN IF NOT EXISTS kemasan_dinein_per_porsi NUMERIC NOT NULL DEFAULT 500;

/* --- Markup harga delivery ------------------------------------------
   Dipakai kalau sebuah menu belum punya harga_delivery sendiri.
   0.25 = harga delivery 25% di atas harga dine-in, untuk menutup
   komisi platform 20-27%.                                            */
ALTER TABLE settings ADD COLUMN IF NOT EXISTS markup_delivery NUMERIC NOT NULL DEFAULT 0.25;

/* --- Pajak & kas ----------------------------------------------------- */
ALTER TABLE settings ADD COLUMN IF NOT EXISTS pph_final_persen NUMERIC NOT NULL DEFAULT 0.005;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS cadangan_kas_persen NUMERIC NOT NULL DEFAULT 0.20;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS target_waste_persen NUMERIC NOT NULL DEFAULT 0.03;

/* --- Harga khusus delivery per menu (NULL = pakai markup global) ----- */
ALTER TABLE menus ADD COLUMN IF NOT EXISTS harga_delivery NUMERIC;

/* --- SNAPSHOT BIAYA: perbaikan akuntansi paling penting --------------
   Sebelumnya laporan bulan lalu dihitung ulang pakai asumsi harga
   HARI INI, jadi laba bulan lalu bisa berubah sendiri saat harga ayam
   diperbarui — padahal bagi hasilnya sudah dibagi. Sekarang harga jual,
   HPP, dan % komisi dibekukan di baris penjualan saat dicatat.        */
ALTER TABLE sales ADD COLUMN IF NOT EXISTS harga_snapshot NUMERIC;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS hpp_snapshot NUMERIC;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS komisi_persen_snapshot NUMERIC;

/* --- Biaya tetap vs variabel (wajib untuk hitung BEP) ---------------- */
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS is_tetap BOOLEAN NOT NULL DEFAULT false;

/* --- Waste jadi tipe tersendiri, dipisah dari koreksi stok ----------- */
ALTER TABLE stock_ayam DROP CONSTRAINT IF EXISTS stock_ayam_tipe_check;
ALTER TABLE stock_ayam ADD CONSTRAINT stock_ayam_tipe_check
  CHECK (tipe IN ('masuk','keluar','waste'));

/* Penanda migrasi sekali-jalan. Dipakai db.js supaya backfill data lama
   tidak menimpa keputusan user setiap kali server restart.            */
CREATE TABLE IF NOT EXISTS migrations (
  name TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ DEFAULT now()
);
