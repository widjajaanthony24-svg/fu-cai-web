const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && process.env.DATABASE_URL.includes('railway') ? { rejectUnauthorized: false } : false,
});

async function query(text, params) {
  return pool.query(text, params);
}

async function initSchema() {
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  await pool.query(schema);

  // seed settings row
  await pool.query(`INSERT INTO settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);

  // seed default menus if empty
  const { rows } = await pool.query('SELECT COUNT(*)::int AS c FROM menus');
  if (rows[0].c === 0) {
    const defaults = [
      ['Honey Garlic / Sesame Chicken', 1800, 27000],
      ['Black Pepper Chicken', 1600, 27000],
      ['Lemon Chicken', 1700, 27000],
      ['Soy Garlic Chicken', 1400, 27000],
      ['Chilli Oil Chicken', 1900, 27000],
    ];
    for (const [nama, bumbu, harga] of defaults) {
      await pool.query('INSERT INTO menus (nama, bumbu, harga) VALUES ($1,$2,$3)', [nama, bumbu, harga]);
    }
  }

  await runOnce('v2-backfill-biaya-tetap', async () => {
    // Tandai kategori yang lazimnya biaya tetap bulanan. Sekali saja —
    // sesudah ini user bebas mengubahnya tanpa ditimpa ulang saat restart.
    await pool.query(
      `UPDATE expenses SET is_tetap = true
        WHERE kategori IN ('Gaji','Sewa','Perizinan','Listrik & Air')`
    );
  });

  await runOnce('v2-backfill-snapshot-penjualan', async () => {
    // Bekukan harga/HPP/komisi untuk penjualan yang tercatat sebelum
    // kolom snapshot ada. Pakai asumsi yang berlaku sekarang — itu satu-
    // satunya angka yang tersedia untuk baris lama, dan setelah dibekukan
    // laporan bulan-bulan itu tidak akan bergeser lagi.
    await pool.query(`
      UPDATE sales s SET
        harga_snapshot = COALESCE(s.harga_snapshot, CASE
          WHEN s.channel = 'dinein' THEN m.harga
          ELSE COALESCE(m.harga_delivery, m.harga * (1 + cfg.markup_delivery))
        END),
        hpp_snapshot = COALESCE(s.hpp_snapshot,
          (cfg.berat_ayam_gram / 1000.0) * cfg.harga_ayam_per_kg
          + cfg.nasi_per_porsi + cfg.sayur_per_porsi + cfg.minyak_gas_per_porsi
          + CASE WHEN s.channel = 'dinein' THEN cfg.kemasan_dinein_per_porsi
                 ELSE cfg.kemasan_per_porsi END
          + m.bumbu),
        komisi_persen_snapshot = COALESCE(s.komisi_persen_snapshot, CASE s.channel
          WHEN 'gofood' THEN cfg.komisi_gofood
          WHEN 'grabfood' THEN cfg.komisi_grabfood
          WHEN 'shopeefood' THEN cfg.komisi_shopeefood
          ELSE 0 END)
      FROM menus m, settings cfg
      WHERE m.id = s.menu_id AND cfg.id = 1
        AND (s.harga_snapshot IS NULL OR s.hpp_snapshot IS NULL OR s.komisi_persen_snapshot IS NULL)
    `);
  });
}

// Menjalankan migrasi data tepat satu kali, dicatat di tabel migrations.
async function runOnce(name, fn) {
  const { rowCount } = await pool.query(
    'INSERT INTO migrations (name) VALUES ($1) ON CONFLICT (name) DO NOTHING',
    [name]
  );
  if (rowCount === 0) return; // sudah pernah dijalankan
  await fn();
}

module.exports = { pool, query, initSchema };
