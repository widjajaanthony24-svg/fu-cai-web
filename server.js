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
// Allowlist, jadi menambah asumsi baru tidak perlu menggeser nomor
// parameter satu per satu (sumber bug yang gampang kejadian).
const SETTING_FIELDS = [
  'harga_ayam_per_kg', 'berat_ayam_gram', 'nasi_per_porsi', 'sayur_per_porsi',
  'minyak_gas_per_porsi', 'kemasan_per_porsi', 'kemasan_dinein_per_porsi',
  'hari_buka_per_bulan', 'target_porsi_per_hari',
  'komisi_gofood', 'komisi_grabfood', 'komisi_shopeefood',
  'stok_ayam_minimum_kg', 'markup_delivery', 'pph_final_persen',
  'cadangan_kas_persen', 'target_waste_persen',
];

app.get('/api/settings', requireAuth, async (req, res) => {
  const { rows } = await query('SELECT * FROM settings WHERE id=1');
  res.json(rows[0]);
});
app.put('/api/settings', requireAuth, async (req, res) => {
  try {
    const keys = SETTING_FIELDS.filter((k) => {
      const v = req.body[k];
      return v !== undefined && v !== null && v !== '' && !isNaN(Number(v));
    });
    if (!keys.length) return res.status(400).json({ error: 'Tidak ada pengaturan yang dikirim.' });
    const assigns = keys.map((k, i) => `${k}=$${i + 1}`).join(', ');
    const { rows } = await query(
      `UPDATE settings SET ${assigns} WHERE id=1 RETURNING *`,
      keys.map((k) => Number(req.body[k]))
    );
    res.json(rows[0]);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Gagal menyimpan pengaturan.' });
  }
});

/* ---------------- helper harga & biaya per channel ----------------
   Dine-in dan delivery punya struktur biaya yang berbeda: delivery
   kena komisi platform 20-27% dan pakai kemasan sekali pakai, dine-in
   tidak. Menjual dengan satu harga untuk keduanya berarti margin
   delivery diam-diam separuh dine-in.                              */
function hargaUntuk(menu, channel, s) {
  if (channel === 'dinein') return Number(menu.harga);
  if (menu.harga_delivery !== null && menu.harga_delivery !== undefined) {
    return Number(menu.harga_delivery);
  }
  return Number(menu.harga) * (1 + Number(s.markup_delivery));
}
function baseCostUntuk(channel, s) {
  const kemasan = channel === 'dinein'
    ? Number(s.kemasan_dinein_per_porsi)
    : Number(s.kemasan_per_porsi);
  return (Number(s.berat_ayam_gram) / 1000) * Number(s.harga_ayam_per_kg)
    + Number(s.nasi_per_porsi) + Number(s.sayur_per_porsi)
    + Number(s.minyak_gas_per_porsi) + kemasan;
}
function komisiUntuk(channel, s) {
  if (channel === 'gofood') return Number(s.komisi_gofood);
  if (channel === 'grabfood') return Number(s.komisi_grabfood);
  if (channel === 'shopeefood') return Number(s.komisi_shopeefood);
  return 0;
}

/* ---------------- MENUS ---------------- */
app.get('/api/menus', requireAuth, async (req, res) => {
  const { rows } = await query('SELECT * FROM menus WHERE deleted_at IS NULL ORDER BY id');
  res.json(rows);
});
app.post('/api/menus', requireAuth, async (req, res) => {
  const { nama, bumbu, harga, harga_delivery } = req.body;
  const hd = harga_delivery === '' || harga_delivery === undefined || harga_delivery === null
    ? null : Number(harga_delivery);
  const { rows } = await query(
    'INSERT INTO menus (nama, bumbu, harga, harga_delivery, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [nama, bumbu, harga, hd, req.session.userId]
  );
  res.json(rows[0]);
});
app.put('/api/menus/:id', requireAuth, async (req, res) => {
  const { nama, bumbu, harga, harga_delivery } = req.body;
  const hd = harga_delivery === '' || harga_delivery === undefined || harga_delivery === null
    ? null : Number(harga_delivery);
  const { rows } = await query(
    'UPDATE menus SET nama=$1, bumbu=$2, harga=$3, harga_delivery=$4 WHERE id=$5 AND deleted_at IS NULL RETURNING *',
    [nama, bumbu, harga, hd, req.params.id]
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
  try {
    const { tanggal, menu_id, qty, channel } = req.body;
    // Bekukan harga jual, HPP, dan % komisi yang berlaku SAAT INI ke baris
    // penjualan. Tanpa ini, memperbarui harga ayam bulan depan akan
    // menulis ulang laba bulan-bulan yang bagi hasilnya sudah dibagi.
    const [menuRes, cfgRes] = await Promise.all([
      query('SELECT * FROM menus WHERE id=$1 AND deleted_at IS NULL', [menu_id]),
      query('SELECT * FROM settings WHERE id=1'),
    ]);
    if (!menuRes.rows.length) return res.status(404).json({ error: 'Menu tidak ditemukan.' });
    const menu = menuRes.rows[0];
    const s = cfgRes.rows[0];

    const harga = hargaUntuk(menu, channel, s);
    const hpp = baseCostUntuk(channel, s) + Number(menu.bumbu);
    const komisiPersen = komisiUntuk(channel, s);

    const { rows } = await query(
      `INSERT INTO sales (tanggal, menu_id, qty, channel, created_by,
                          harga_snapshot, hpp_snapshot, komisi_persen_snapshot)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [tanggal, menu_id, qty, channel, req.session.userId, harga, hpp, komisiPersen]
    );
    res.json(rows[0]);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Gagal menyimpan penjualan.' });
  }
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
  const { tanggal, kategori, jumlah, catatan, is_tetap } = req.body;
  const { rows } = await query(
    `INSERT INTO expenses (tanggal, kategori, jumlah, catatan, is_tetap, created_by)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [tanggal, kategori, jumlah, catatan || null, !!is_tetap, req.session.userId]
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

/* ---------------- helper: compute report for a month ----------------
   Angka penjualan dibaca dari snapshot yang dibekukan saat transaksi
   dicatat, dengan COALESCE ke asumsi berjalan hanya untuk baris lama
   yang belum sempat di-backfill. Efeknya: laporan bulan yang sudah
   ditutup tidak berubah lagi walau harga bahan diperbarui.          */
async function computeReport(month) {
  const settingsRes = await query('SELECT * FROM settings WHERE id=1');
  const s = settingsRes.rows[0];

  const salesRes = await query(
    `SELECT s.qty, s.channel, s.menu_id, m.nama,
            COALESCE(s.harga_snapshot, CASE
              WHEN s.channel='dinein' THEN m.harga
              ELSE COALESCE(m.harga_delivery, m.harga * (1 + $2::numeric))
            END) AS harga,
            COALESCE(s.hpp_snapshot, $3::numeric
              + CASE WHEN s.channel='dinein' THEN $4::numeric ELSE $5::numeric END
              + m.bumbu) AS hpp_porsi,
            COALESCE(s.komisi_persen_snapshot, CASE s.channel
              WHEN 'gofood' THEN $6::numeric
              WHEN 'grabfood' THEN $7::numeric
              WHEN 'shopeefood' THEN $8::numeric
              ELSE 0 END) AS komisi_persen
       FROM sales s JOIN menus m ON m.id = s.menu_id
      WHERE s.deleted_at IS NULL AND date_trunc('month', s.tanggal) = $1::date`,
    [
      month + '-01',
      Number(s.markup_delivery),
      // bagian base cost tanpa kemasan, supaya kemasan bisa dipilih per channel
      (Number(s.berat_ayam_gram) / 1000) * Number(s.harga_ayam_per_kg)
        + Number(s.nasi_per_porsi) + Number(s.sayur_per_porsi) + Number(s.minyak_gas_per_porsi),
      Number(s.kemasan_dinein_per_porsi),
      Number(s.kemasan_per_porsi),
      Number(s.komisi_gofood), Number(s.komisi_grabfood), Number(s.komisi_shopeefood),
    ]
  );
  const expRes = await query(
    `SELECT kategori, jumlah, is_tetap FROM expenses
      WHERE deleted_at IS NULL AND date_trunc('month', tanggal) = $1::date`,
    [month + '-01']
  );
  const stokRes = await query(
    `SELECT tipe, COALESCE(SUM(jumlah_kg),0)::float AS kg FROM stock_ayam
      WHERE deleted_at IS NULL AND date_trunc('month', tanggal) = $1::date
      GROUP BY tipe`,
    [month + '-01']
  );

  let pendapatanKotor = 0, komisi = 0, hpp = 0, totalPorsi = 0;
  const perMenu = {};      // ranking berdasarkan kontribusi margin, bukan cuma qty
  const perChannel = {};
  for (const row of salesRes.rows) {
    const harga = Number(row.harga), qty = Number(row.qty);
    const hppPorsi = Number(row.hpp_porsi);
    const kPersen = Number(row.komisi_persen);
    const omzet = harga * qty;
    const kom = omzet * kPersen;
    const cm = omzet - kom - hppPorsi * qty; // contribution margin

    pendapatanKotor += omzet;
    komisi += kom;
    hpp += hppPorsi * qty;
    totalPorsi += qty;

    const pm = perMenu[row.nama] || (perMenu[row.nama] = { porsi: 0, omzet: 0, cm: 0 });
    pm.porsi += qty; pm.omzet += omzet; pm.cm += cm;

    const pc = perChannel[row.channel] || (perChannel[row.channel] = { porsi: 0, omzet: 0, komisi: 0, cm: 0 });
    pc.porsi += qty; pc.omzet += omzet; pc.komisi += kom; pc.cm += cm;
  }
  Object.values(perMenu).forEach((m) => { m.cmPerPorsi = m.porsi ? m.cm / m.porsi : 0; });
  Object.values(perChannel).forEach((c) => {
    c.cmPerPorsi = c.porsi ? c.cm / c.porsi : 0;
    c.marginPersen = c.omzet ? c.cm / c.omzet : 0;
  });

  let totalPengeluaran = 0, biayaTetap = 0, biayaVariabel = 0;
  const byKategori = {};
  expRes.rows.forEach((r) => {
    const j = Number(r.jumlah);
    totalPengeluaran += j;
    if (r.is_tetap) biayaTetap += j; else biayaVariabel += j;
    byKategori[r.kategori] = (byKategori[r.kategori] || 0) + j;
  });

  const pendapatanBersih = pendapatanKotor - komisi;
  const labaKotor = pendapatanBersih - hpp;
  const labaBersih = labaKotor - totalPengeluaran;

  // Pajak & kas. PPh Final UMKM dihitung dari omzet bruto (0,5%), bukan
  // dari laba — itu memang cara hitungnya, jadi tetap kena walau rugi.
  const pphFinal = pendapatanKotor * Number(s.pph_final_persen);
  const labaSetelahPajak = labaBersih - pphFinal;
  const cadanganKas = Math.max(0, labaSetelahPajak) * Number(s.cadangan_kas_persen);
  const labaDibagikan = labaSetelahPajak - cadanganKas;

  // BEP: berapa porsi harus terjual supaya biaya tetap tertutup.
  const cmPerPorsi = totalPorsi ? (pendapatanBersih - hpp) / totalPorsi : 0;
  const hariBuka = Number(s.hari_buka_per_bulan) || 26;
  const bepPorsiBulan = cmPerPorsi > 0 ? biayaTetap / cmPerPorsi : null;
  const hargaNetRata = totalPorsi ? pendapatanBersih / totalPorsi : 0;
  const bep = {
    biayaTetap,
    cmPerPorsi,
    porsiPerBulan: bepPorsiBulan,
    porsiPerHari: bepPorsiBulan !== null ? bepPorsiBulan / hariBuka : null,
    omzetPerBulan: bepPorsiBulan !== null ? bepPorsiBulan * hargaNetRata : null,
    porsiAktual: totalPorsi,
    hariBuka,
    tercapai: bepPorsiBulan !== null ? totalPorsi >= bepPorsiBulan : null,
    progressPersen: bepPorsiBulan ? totalPorsi / bepPorsiBulan : null,
  };

  // Waste ayam bulan ini. KPI hidup-mati F&B; target wajar di bawah 3%.
  let kgMasuk = 0, kgWaste = 0, kgKoreksi = 0;
  stokRes.rows.forEach((r) => {
    if (r.tipe === 'masuk') kgMasuk = Number(r.kg);
    else if (r.tipe === 'waste') kgWaste = Number(r.kg);
    else kgKoreksi = Number(r.kg);
  });
  const waste = {
    kg: kgWaste,
    kgMasuk,
    kgKoreksi,
    persen: kgMasuk > 0 ? kgWaste / kgMasuk : 0,
    target: Number(s.target_waste_persen),
    rupiah: kgWaste * Number(s.harga_ayam_per_kg),
  };

  return {
    month, pendapatanKotor, komisi, pendapatanBersih, hpp, labaKotor,
    totalPengeluaran, biayaTetap, biayaVariabel, labaBersih,
    pphFinal, labaSetelahPajak, cadanganKas, labaDibagikan,
    marginPersen: pendapatanKotor ? labaBersih / pendapatanKotor : 0,
    byKategori, perMenu, perChannel, bep, waste, totalPorsi,
    targetPorsiPerHari: Number(s.target_porsi_per_hari),
    targetPorsiPerBulan: Number(s.target_porsi_per_hari) * hariBuka,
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
    `SELECT s.qty, COALESCE(s.harga_snapshot, m.harga) AS harga
       FROM sales s JOIN menus m ON m.id=s.menu_id
      WHERE s.deleted_at IS NULL AND s.tanggal = $1`,
    [today]
  );
  const pendapatanHariIni = todayRes.rows.reduce((a, r) => a + Number(r.harga) * Number(r.qty), 0);
  const porsiHariIni = todayRes.rows.reduce((a, r) => a + Number(r.qty), 0);
  const porsiBulanIni = report.totalPorsi;

  // stock — 'keluar' dan 'waste' dua-duanya mengurangi stok, jadi harus
  // diakumulasi. Menugaskan (bukan menambah) akan membuang salah satunya.
  const stockRes = await query(`SELECT tipe, SUM(jumlah_kg)::float AS total FROM stock_ayam WHERE deleted_at IS NULL GROUP BY tipe`);
  let stokMasuk = 0, stokKeluarManual = 0;
  stockRes.rows.forEach(r => {
    if (r.tipe === 'masuk') stokMasuk += Number(r.total);
    else stokKeluarManual += Number(r.total); // 'keluar' + 'waste'
  });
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
    marginPersen: report.marginPersen,
    targetPorsiPerHari: report.targetPorsiPerHari,
    bep: report.bep,
    waste: report.waste,
    perChannel: report.perChannel,
    stokAyamSaatIni, stokAyamMinimum: Number(s.stok_ayam_minimum_kg),
    activity: activityRes.rows,
  });
});

/* ---------------- AI INSIGHT (Groq, server-side) ---------------- */
app.post('/api/ai-insight', requireAuth, async (req, res) => {
  try {
    const month = req.body.month || new Date().toISOString().slice(0, 7);
    const report = await computeReport(month);
    const r0 = (n) => 'Rp' + Math.round(n).toLocaleString('id-ID');
    const p1 = (n) => (n * 100).toFixed(1) + '%';

    const menuLines = Object.entries(report.perMenu)
      .sort((a, b) => b[1].cm - a[1].cm)
      .map(([nama, m]) => `  - ${nama}: ${m.porsi} porsi, margin kontribusi ${r0(m.cm)} (${r0(m.cmPerPorsi)}/porsi)`)
      .join('\n') || '  (belum ada penjualan)';
    const channelLines = Object.entries(report.perChannel)
      .map(([c, v]) => `  - ${c}: ${v.porsi} porsi, omzet ${r0(v.omzet)}, komisi ${r0(v.komisi)}, margin ${p1(v.marginPersen)} (${r0(v.cmPerPorsi)}/porsi)`)
      .join('\n') || '  (belum ada penjualan)';
    const bepLine = report.bep.porsiPerBulan === null
      ? 'BEP belum bisa dihitung (margin kontribusi per porsi masih nol/negatif).'
      : `BEP ${Math.ceil(report.bep.porsiPerBulan)} porsi/bulan = ${Math.ceil(report.bep.porsiPerHari)} porsi/hari `
        + `(${report.bep.hariBuka} hari buka). Aktual ${report.bep.porsiAktual} porsi `
        + `(${p1(report.bep.progressPersen)} dari BEP) — ${report.bep.tercapai ? 'SUDAH balik modal operasional' : 'BELUM balik modal operasional'}.`;

    const prompt = `Data usaha Fú Cái (fried chicken rice bowl, UMKM di Bandung, 3 partner) bulan ${month}:

LABA RUGI
- Pendapatan kotor: ${r0(report.pendapatanKotor)}
- Komisi platform delivery: ${r0(report.komisi)}
- Pendapatan bersih: ${r0(report.pendapatanBersih)}
- HPP: ${r0(report.hpp)}
- Laba kotor: ${r0(report.labaKotor)}
- Biaya tetap: ${r0(report.biayaTetap)} | Biaya variabel: ${r0(report.biayaVariabel)}
- Laba bersih: ${r0(report.labaBersih)} (margin ${p1(report.marginPersen)})
- PPh Final UMKM 0,5%: ${r0(report.pphFinal)}
- Laba siap dibagi setelah cadangan kas: ${r0(report.labaDibagikan)}

BREAK-EVEN
- ${bepLine}
- Target internal: ${report.targetPorsiPerHari} porsi/hari (${report.targetPorsiPerBulan} porsi/bulan)

PROFITABILITAS PER MENU (urut margin kontribusi terbesar)
${menuLines}

PERFORMA PER CHANNEL
${channelLines}

WASTE AYAM
- Waste ${report.waste.kg.toFixed(1)} kg dari ${report.waste.kgMasuk.toFixed(1)} kg masuk = ${p1(report.waste.persen)} (target maks ${p1(report.waste.target)}), setara ${r0(report.waste.rupiah)}

PENGELUARAN PER KATEGORI
${Object.entries(report.byKategori).map(([k, v]) => `  - ${k}: ${r0(v)}`).join('\n') || '  (belum ada)'}

Kamu konsultan F&B UMKM Indonesia yang berpengalaman. Beri 4-6 saran yang KONKRET dan bisa dieksekusi minggu ini, dengan angka. Prioritaskan masalah terbesar dulu. Kalau ada menu atau channel yang margin per porsinya jauh lebih rendah dari yang lain, sebut eksplisit dan sarankan tindakannya (naikkan harga, ubah porsi, atau stop). Kalau BEP belum tercapai, hitung berapa tambahan porsi per hari yang dibutuhkan. Jangan memuji, langsung ke masalah.`;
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
