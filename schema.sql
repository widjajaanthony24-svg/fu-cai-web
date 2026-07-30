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
