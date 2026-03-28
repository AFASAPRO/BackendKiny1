/**
 * KinyaBot Admin Setup Script
 * Run ONCE after setting up the database:
 *   node setup-admin.js
 */
require('dotenv').config();
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');

const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@kinyabot.ai';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'KinyaBot@Admin2024';
const ADMIN_USERNAME = 'admin';

async function setup() {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'kinyabot',
  });

  try {
    const hash = await bcrypt.hash(ADMIN_PASSWORD, 12);
    await conn.query(
      `INSERT INTO admins (username, email, password_hash, role) VALUES (?,?,?,'super_admin')
       ON DUPLICATE KEY UPDATE password_hash=VALUES(password_hash)`,
      [ADMIN_USERNAME, ADMIN_EMAIL, hash]
    );
    console.log('✅ Admin created successfully!');
    console.log(`   Email:    ${ADMIN_EMAIL}`);
    console.log(`   Password: ${ADMIN_PASSWORD}`);
    console.log('\n⚠️  Change these credentials in .env before deploying to production!');
  } catch (err) {
    console.error('❌ Setup failed:', err.message);
  } finally {
    await conn.end();
  }
}

setup();
