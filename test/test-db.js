/**
 * Test helper: creates empty throw-away databases on a local MariaDB server, using the real table script.
 * Set TEST_DB_HOST / TEST_DB_PORT / TEST_DB_USER / TEST_DB_PASSWORD. The user needs permission to create
 * databases, so never point this at your hosting account.
 */
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

const server = {
  host: process.env.TEST_DB_HOST || '127.0.0.1',
  port: Number(process.env.TEST_DB_PORT || 3306),
  user: process.env.TEST_DB_USER || 'qrlink_test',
  password: process.env.TEST_DB_PASSWORD || 'qrlink_test',
};
const sqlDir = path.join(__dirname, '..', 'sql');
const script = ['qrlink_tables.sql', '002_upgrade.sql', '003_events.sql'].map((f) => fs.readFileSync(path.join(sqlDir, f), 'utf8')).join('\n');
const made = [];

async function freshDb({ tables = true } = {}) {
  const name = `qrlink_test_${process.pid}_${made.length}`;
  made.push(name);
  const conn = await mysql.createConnection({ ...server, multipleStatements: true });
  await conn.query(`CREATE DATABASE ${name}; USE ${name};`);
  if (tables) await conn.query(script);
  await conn.end();
  return { DB_HOST: server.host, DB_PORT: String(server.port), DB_USER: server.user, DB_PASSWORD: server.password, DB_NAME: name, DB_SSL: 'false' };
}

async function dropAll() {
  const conn = await mysql.createConnection(server);
  for (const name of made) await conn.query(`DROP DATABASE IF EXISTS ${name}`);
  await conn.end();
}

module.exports = { freshDb, dropAll };
