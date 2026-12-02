const mysql = require('mysql2/promise');
const fs = require('fs');
const path = require('path');

const state = {
  memory: {
    devices: [
      {
        id: 1,
        imei: '864618073222261',
        model: 'HY-D541',
        approvedFirmware: 'D541-N/MWG_V3.1.4.02.pac',
        currentFirmware: 'V3.1.3.01',
        certificateIdentity: '864618073222261',
        status: 'approved'
      },
      {
        id: 2,
        imei: '864618073325049',
        model: 'HY-D541',
        approvedFirmware: 'D541-N/MWG_V3.1.4.02.pac',
        currentFirmware: 'V3.1.3.01',
        certificateIdentity: '864618073325049',
        status: 'approved'
      }
    ],
    jobs: [],
    certificates: [],
    firmwarePackages: [
      {
        id: 'firmware-1',
        name: 'D541-N/MWG_V3.1.4.02.pac',
        version: '3.1.4.02',
        checksum: 'sha256:7c6b1a92cdf0c99a2dd2b05af4f0af8f62d4a8ae',
        uploadedAt: new Date().toISOString()
      }
    ]
  }
};

function ensureStorageDirectories() {
  const dirs = [process.env.CERT_STORAGE_PATH || './certs', process.env.FIRMWARE_STORAGE_PATH || './firmware'];
  for (const directory of dirs) {
    const absolutePath = path.resolve(directory);
    fs.mkdirSync(absolutePath, { recursive: true });
  }
}

async function createDbConnection() {
  if (!process.env.DB_HOST || !process.env.DB_NAME) {
    ensureStorageDirectories();
    return null;
  }

  const pool = mysql.createPool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
  });

  try {
    await pool.query('SELECT 1');
    return pool;
  } catch (error) {
    console.warn('MySQL connection unavailable, continuing in memory mode:', error.message);
    return null;
  }
}

module.exports = {
  state,
  createDbConnection
};
