const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const { config } = require('../services/shared/config');

async function backup() {
  const conn = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
  });

  const backupDir = path.resolve(__dirname, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outFile = path.join(backupDir, `backup_${stamp}.json`);

  const dump = { createdAt: new Date().toISOString(), databases: {} };

  for (const dbName of [config.db.authDb, config.db.storeDb, config.db.aiDb]) {
    const [dbs] = await conn.query('SHOW DATABASES LIKE ?', [dbName]);
    if (dbs.length === 0) continue;

    await conn.query(`USE \`${dbName}\``);
    const [tables] = await conn.query('SHOW TABLES');
    dump.databases[dbName] = {};

    for (const row of tables) {
      const tableName = Object.values(row)[0];
      const [rows] = await conn.query(`SELECT * FROM \`${tableName}\``);
      dump.databases[dbName][tableName] = rows;
    }
  }

  fs.writeFileSync(outFile, JSON.stringify(dump, null, 2));
  await conn.end();
  console.log(`Backup written to ${outFile}`);
  return outFile;
}

if (require.main === module) {
  backup().catch((err) => {
    console.error('Backup failed:', err);
    process.exit(1);
  });
}

module.exports = { backup };
