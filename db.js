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
}

module.exports = { pool, query, initSchema };
