const mysql = require('mysql2/promise');
const { config } = require('./config');

function createDbPool(database) {
  return mysql.createPool({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    database,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    namedPlaceholders: false,
  });
}

async function withTransaction(pool, work) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (err) {
    try {
      await connection.rollback();
    } catch (_rollbackErr) {
      // ignore rollback errors when connection is already closed
    }
    throw err;
  } finally {
    connection.release();
  }
}

async function pingDb(pool) {
  await pool.query('SELECT 1');
  return true;
}

module.exports = { createDbPool, withTransaction, pingDb };
