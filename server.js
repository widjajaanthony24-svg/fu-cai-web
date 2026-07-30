require('dotenv').config({ quiet: true });
const express = require('express');
const session = require('express-session');
const pgSession = require('connect-pg-simple')(session);
const bcrypt = require('bcryptjs');
const path = require('path');
const { pool, query, initSchema } = require('./db');
const { askGroq } = require('./groq');

const app = express();
const PORT = process.env.PORT || 3000;
const isProd = process.env.NODE_ENV === 'production';

// Fail closed in production. The source is public, so the dev fallbacks below
// are known values — booting without these set would mean forgeable sessions
// and a registration page anyone could get past.
if (isProd) {
  const missing = ['SESSION_SECRET', 'SETUP_CODE'].filter((k) => !process.env[k]);
  if (missing.length) {
    console.error(`FATAL: ${missing.join(', ')} must be set when NODE_ENV=production.`);
    process.exit(1);
  }
}

app.set('trust proxy', 1);
app.use(express.json());
app.use(
  session({
    store: new pgSession({ pool, createTableIfMissing: true }),
    secret: process.env.SESSION_SECRET || 'fu-cai-dev-secret-change-me',
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      secure: isProd,
      sameSite: 'lax',
      maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
    },
  })
);
app.use(express.static(path.join(__dirname, 'public')));

function requireAuth(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: 'Belum login' });
  next();
}

/* ---------------- AUTH ---------------- */
app.post('/api/register', async (req, res) => {
  try {
    const { username, password, setupCode } = req.body;
    const expected = process.env.SETUP_CODE || 'fucai2026';
    if (setupCode !== expected) return res.status(403).json({ error: 'Kode setup salah.' });
    if (!username || !password || password.length < 6) {
      return res.status(400).json({ error: 'Username wajib diisi & password minimal 6 karakter.' });
    }
    const hash = await bcrypt.hash(password, 10);
    const { rows } = await query(
      'INSERT INTO users (username, password_hash) VALUES ($1,$2) RETURNING id, username',
      [username.trim().toLowerCase(), hash]
    );
    req.session.userId = rows[0].id;
    req.session.username = rows[0].username;
    res.json({ id: rows[0].id, username: rows[0].username });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Username sudah dipakai.' });
    console.error(e);
    res.status(500).json({ error: 'Gagal mendaftar.' });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    const { rows } = await query('SELECT * FROM users WHERE username=$1', [(username || '').trim().toLowerCase()]);
    if (!rows.length) return res.status(401).json({ error: 'Username atau password salah.' });
    const ok = await bcrypt.compare(password || '', rows[0].password_hash);
    if (!ok) return res.status(401).json({ error: 'Username atau password salah.' });
    req.session.userId = rows[0].id;
    req.session.username = rows[0].username;
    res.json({ id: rows[0].id, username: rows[0].username });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Gagal login.' });
  }
});

app.post('/api/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.get('/api/me', (req, res) => {
  if (!req.session.userId) return res.status(401).json({ error: 'Belum login' });
  res.json({ id: req.session.userId, username: req.session.username });
});

/* ---------------- SETTINGS ---------------- */
app.get('/api/settings', requireAuth, async (req, res) => {
  const { rows } = await query('SELECT * FROM settings WHERE id=1');
  res.json(rows[0]);
});
app.put('/api/settings', requireAuth, async (req, res) => {
  const s = req.body;
  const { rows } = await query(
    `UPDATE settings SET
      harga_ayam_per_kg=$1, berat_ayam_gram=$2, nasi_per_porsi=$3, sayur_per_porsi=$4,
      minyak_gas_per_porsi=$5, kemasan_per_porsi=$6, hari_buka_per_bulan=$7,
      target_porsi_per_hari=$8, komisi_gofood=$9, komisi_grabfood=$10, komisi_shopeefood=$11,
      stok_ayam_minimum_kg=$12
     WHERE id=1 RETURNING *`,
    [s.harga_ayam_per_kg, s.berat_ayam_gram, s.nasi_per_porsi, s.sayur_per_porsi,
     s.minyak_gas_per_porsi, s.kemasan_per_porsi, s.hari_buka_per_bulan,
     s.target_porsi_per_hari, s.komisi_gofood, s.komisi_grabfood, s.komisi_shopeefood,
     s.stok_ayam_minimum_kg]
  );
  res.json(rows[0]);
});

/* ---------------- MENUS ---------------- */
app.get('/api/menus', requireAuth, async (req, res) => {
  const { rows } = await query('SELECT * FROM menus WHERE deleted_at IS NULL ORDER BY id');
  res.json(rows);
});
app.post('/api/menus', requireAuth, async (req, res) => {
  const { nama, bumbu, harga } = req.body;
  const { rows } = await query(
    'INSERT INTO menus (nama, bumbu, harga, created_by) VALUES ($1,$2,$3,$4) RETURNING *',
    [nama, bumbu, harga, req.session.userId]
  );
  res.json(rows[0]);
});
app.put('/api/menus/:id', requireAuth, async (req, res) => {
  const { nama, bumbu, harga } = req.body;
  const { rows } = await query(
    'UPDATE menus SET nama=$1, bumbu=$2, harga=$3 WHERE id=$4 AND deleted_at IS NULL RETURNING *',
    [nama, bumbu, harga, req.params.id]
  );
  if (!rows.length) return res.status(404).json({ error: 'Menu tidak ditemukan' });
  res.json(rows[0]);
});
app.delete('/api/menus/:id', requireAuth, async (req, res) => {
  await query('UPDATE menus SET deleted_at=now() WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});

/* ---------------- SALES (Penjualan) ---------------- */
app.get('/api/sales', requireAuth, async (req, res) => {
  const { month } = req.query; // YYYY-MM
  let sql = `SELECT s.*, m.nama AS menu_nama, m.harga AS menu_harga, m.bumbu AS menu_bumbu, u.username AS created_by_name
             FROM sales s LEFT JOIN menus m ON m.id = s.menu_id
             LEFT JOIN users u ON u.id = s.created_by
             WHERE s.deleted_at IS NULL`;
  const params = [];
  if (month) { params.push(month + '-01'); sql += ` AND date_trunc('month', s.tanggal) = $${params.length}::date`; }
  sql += ' ORDER BY s.tanggal DESC, s.id DESC';
  const { rows } = await query(sql, params);
  res.json(rows);
});
app.post('/api/sales', requireAuth, async (req, res) => {
  const { tanggal, menu_id, qty, channel } = req.body;
  const { rows } = await query(
    'INSERT INTO sales (tanggal, menu_id, qty, channel, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [tanggal, menu_id, qty, channel, req.session.userId]
  );
  res.json(rows[0]);
});
app.delete('/api/sales/:id', requireAuth, async (req, res) => {
  await query('UPDATE sales SET deleted_at=now() WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});

/* ---------------- EXPENSES (Pengeluaran) ---------------- */
app.get('/api/expenses', requireAuth, async (req, res) => {
  const { month } = req.query;
  let sql = `SELECT e.*, u.username AS created_by_name FROM expenses e
             LEFT JOIN users u ON u.id = e.created_by WHERE e.deleted_at IS NULL`;
  const params = [];
  if (month) { params.push(month + '-01'); sql += ` AND date_trunc('month', e.tanggal) = $${params.length}::date`; }
  sql += ' ORDER BY e.tanggal DESC, e.id DESC';
  const { rows } = await query(sql, params);
  res.json(rows);
});
app.post('/api/expenses', requireAuth, async (req, res) => {
  const { tanggal, kategori, jumlah, catatan } = req.body;
  const { rows } = await query(
    'INSERT INTO expenses (tanggal, kategori, jumlah, catatan, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [tanggal, kategori, jumlah, catatan || null, req.session.userId]
  );
  res.json(rows[0]);
});
app.delete('/api/expenses/:id', requireAuth, async (req, res) => {
  await query('UPDATE expenses SET deleted_at=now() WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});

/* ---------------- PARTNERS (Modal & Bagi Hasil) ---------------- */
app.get('/api/partners', requireAuth, async (req, res) => {
  const { rows } = await query('SELECT * FROM partners WHERE deleted_at IS NULL ORDER BY id');
  res.json(rows);
});
app.post('/api/partners', requireAuth, async (req, res) => {
  const { nama, bentuk, nilai, persen } = req.body;
  const { rows } = await query(
    'INSERT INTO partners (nama, bentuk, nilai, persen, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [nama, bentuk, nilai, persen, req.session.userId]
  );
  res.json(rows[0]);
});
app.delete('/api/partners/:id', requireAuth, async (req, res) => {
  await query('UPDATE partners SET deleted_at=now() WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});

/* ---------------- STOCK AYAM ---------------- */
app.get('/api/stock', requireAuth, async (req, res) => {
  const { rows } = await query(
    `SELECT sa.*, u.username AS created_by_name FROM stock_ayam sa
     LEFT JOIN users u ON u.id = sa.created_by WHERE sa.deleted_at IS NULL ORDER BY sa.tanggal DESC, sa.id DESC`
  );
  res.json(rows);
});
app.post('/api/stock', requireAuth, async (req, res) => {
  const { tanggal, tipe, jumlah_kg, catatan } = req.body;
  const { rows } = await query(
    'INSERT INTO stock_ayam (tanggal, tipe, jumlah_kg, catatan, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [tanggal, tipe, jumlah_kg, catatan || null, req.session.userId]
  );
  res.json(rows[0]);
});
app.delete('/api/stock/:id', requireAuth, async (req, res) => {
  await query('UPDATE stock_ayam SET deleted_at=now() WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});

/* ---------------- helper: compute report for a month ---------------- */
async function computeReport(month) {
  const settingsRes = await query('SELECT * FROM settings WHERE id=1');
  const s = settingsRes.rows[0];
  const commissionFor = (channel) => {
    if (channel === 'gofood') return Number(s.komisi_gofood);
    if (channel === 'grabfood') return Number(s.komisi_grabfood);
    if (channel === 'shopeefood') return Number(s.komisi_shopeefood);
    return 0;
  };
  const baseCost = (Number(s.berat_ayam_gram) / 1000) * Number(s.harga_ayam_per_kg)
    + Number(s.nasi_per_porsi) + Number(s.sayur_per_porsi) + Number(s.minyak_gas_per_porsi) + Number(s.kemasan_per_porsi);

  const salesRes = await query(
    `SELECT s.qty, s.channel, m.harga, m.bumbu, m.nama FROM sales s
     JOIN menus m ON m.id = s.menu_id
     WHERE s.deleted_at IS NULL AND date_trunc('month', s.tanggal) = $1::date`,
    [month + '-01']
  );
  const expRes = await query(
    `SELECT kategori, jumlah FROM expenses WHERE deleted_at IS NULL AND date_trunc('month', tanggal) = $1::date`,
    [month + '-01']
  );

  let pendapatanKotor = 0, komisi = 0, hpp = 0;
  const perMenu = {};
  for (const row of salesRes.rows) {
    const harga = Number(row.harga), qty = Number(row.qty);
    const hppRow = baseCost + Number(row.bumbu);
    pendapatanKotor += harga * qty;
    komisi += harga * qty * commissionFor(row.channel);
    hpp += hppRow * qty;
    perMenu[row.nama] = (perMenu[row.nama] || 0) + qty;
  }
  const totalPengeluaran = expRes.rows.reduce((acc, r) => acc + Number(r.jumlah), 0);
  const byKategori = {};
  expRes.rows.forEach(r => { byKategori[r.kategori] = (byKategori[r.kategori] || 0) + Number(r.jumlah); });

  const pendapatanBersih = pendapatanKotor - komisi;
  const labaKotor = pendapatanBersih - hpp;
  const labaBersih = labaKotor - totalPengeluaran;

  return {
    month, pendapatanKotor, komisi, pendapatanBersih, hpp, labaKotor,
    totalPengeluaran, labaBersih, byKategori, perMenu,
    jumlahTransaksi: salesRes.rows.length, jumlahPengeluaran: expRes.rows.length,
  };
}

app.get('/api/report', requireAuth, async (req, res) => {
  const month = req.query.month || new Date().toISOString().slice(0, 7);
  try {
    const report = await computeReport(month);
    res.json(report);
  } catch (e) { console.error(e); res.status(500).json({ error: 'Gagal menghitung laporan.' }); }
});

/* ---------------- DASHBOARD SUMMARY ---------------- */
app.get('/api/dashboard', requireAuth, async (req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const thisMonth = today.slice(0, 7);
  const report = await computeReport(thisMonth);

  const todayRes = await query(
    `SELECT s.qty, m.harga FROM sales s JOIN menus m ON m.id=s.menu_id WHERE s.deleted_at IS NULL AND s.tanggal = $1`,
    [today]
  );
  const pendapatanHariIni = todayRes.rows.reduce((a, r) => a + Number(r.harga) * Number(r.qty), 0);
  const porsiHariIni = todayRes.rows.reduce((a, r) => a + Number(r.qty), 0);
  const porsiBulanIni = Object.values(report.perMenu).reduce((a, b) => a + b, 0);

  // stock
  const stockRes = await query(`SELECT tipe, SUM(jumlah_kg)::float AS total FROM stock_ayam WHERE deleted_at IS NULL GROUP BY tipe`);
  let stokMasuk = 0, stokKeluarManual = 0;
  stockRes.rows.forEach(r => { if (r.tipe === 'masuk') stokMasuk = r.total; else stokKeluarManual = r.total; });
  const settingsRes = await query('SELECT * FROM settings WHERE id=1');
  const s = settingsRes.rows[0];
  const consumedKgRes = await query(
    `SELECT COALESCE(SUM(s.qty),0)::float AS total_porsi FROM sales s WHERE s.deleted_at IS NULL`
  );
  const totalPorsiTerjualSemua = consumedKgRes.rows[0].total_porsi;
  const konsumsiAyamKg = (totalPorsiTerjualSemua * Number(s.berat_ayam_gram)) / 1000;
  const stokAyamSaatIni = stokMasuk - stokKeluarManual - konsumsiAyamKg;

  // recent activity (union of last events)
  const activityRes = await query(`
    SELECT * FROM (
      (SELECT 'Penjualan' AS jenis, s.tanggal, ('Jual ' || s.qty::text || 'x ' || m.nama) AS deskripsi, u.username, s.created_at
       FROM sales s LEFT JOIN menus m ON m.id=s.menu_id LEFT JOIN users u ON u.id=s.created_by
       WHERE s.deleted_at IS NULL ORDER BY s.created_at DESC LIMIT 5)
      UNION ALL
      (SELECT 'Pengeluaran' AS jenis, e.tanggal, (e.kategori || ' - Rp' || e.jumlah::text) AS deskripsi, u.username, e.created_at
       FROM expenses e LEFT JOIN users u ON u.id=e.created_by
       WHERE e.deleted_at IS NULL ORDER BY e.created_at DESC LIMIT 5)
      UNION ALL
      (SELECT 'Stok' AS jenis, sa.tanggal, (sa.tipe || ' ' || sa.jumlah_kg::text || 'kg ayam') AS deskripsi, u.username, sa.created_at
       FROM stock_ayam sa LEFT JOIN users u ON u.id=sa.created_by
       WHERE sa.deleted_at IS NULL ORDER BY sa.created_at DESC LIMIT 5)
    ) combined
    ORDER BY created_at DESC LIMIT 10
  `);

  res.json({
    pendapatanHariIni, porsiHariIni,
    pendapatanBulanIni: report.pendapatanKotor, porsiBulanIni,
    labaBersihBulanIni: report.labaBersih,
    stokAyamSaatIni, stokAyamMinimum: Number(s.stok_ayam_minimum_kg),
    activity: activityRes.rows,
  });
});

/* ---------------- AI INSIGHT (Groq, server-side) ---------------- */
app.post('/api/ai-insight', requireAuth, async (req, res) => {
  try {
    const month = req.body.month || new Date().toISOString().slice(0, 7);
    const report = await computeReport(month);
    const prompt = `Data usaha Fú Cái (fried chicken rice bowl) bulan ${month}:
- Pendapatan kotor: Rp${Math.round(report.pendapatanKotor)}
- Komisi platform delivery: Rp${Math.round(report.komisi)}
- HPP: Rp${Math.round(report.hpp)}
- Total pengeluaran operasional: Rp${Math.round(report.totalPengeluaran)}
- Laba bersih: Rp${Math.round(report.labaBersih)}
- Penjualan per menu (porsi): ${JSON.stringify(report.perMenu)}
- Rincian pengeluaran: ${JSON.stringify(report.byKategori)}
- Jumlah transaksi tercatat: ${report.jumlahTransaksi}

Berikan 3-5 insight/saran praktis berdasarkan data di atas.`;
    const reply = await askGroq(prompt);
    res.json({ reply });
  } catch (e) {
    console.error(e);
    const msg = e.code === 'NO_KEY' ? e.message : 'Gagal memanggil Groq API: ' + e.message;
    res.status(500).json({ error: msg });
  }
});

app.get('/api/health', (req, res) => res.json({ ok: true, time: new Date().toISOString() }));

// SPA fallback (Express 5 / path-to-regexp v8 needs a named wildcard, not bare '*')
app.use((req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

initSchema()
  .then(() => {
    app.listen(PORT, () => console.log(`Fú Cái server running on port ${PORT}`));
  })
  .catch((e) => {
    console.error('Gagal inisialisasi database:', e);
    process.exit(1);
  });
