const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const routes = require('./routes');
const { createDbConnection } = require('./config/db');
const { getNextAvailablePort } = require('./config/portResolver');

dotenv.config();

const app = express();
const preferredPort = Number(process.env.PORT) || 5000;
const occupiedPorts = new Set();

app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));

app.use('/', routes);

createDbConnection().then(() => {
  console.log('Database initialized');
});

function startServer(portToUse) {
  const server = app.listen(portToUse, () => {
    console.log(`DTU Update Portal API running on http://localhost:${portToUse}`);
  });

  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      occupiedPorts.add(portToUse);
      const nextPort = getNextAvailablePort(portToUse + 1, occupiedPorts);
      console.warn(`Port ${portToUse} is already in use. Retrying on ${nextPort}.`);
      startServer(nextPort);
      return;
    }

    console.error('Unable to start DTU Update Portal:', error.message);
    process.exit(1);
  });
}

if (require.main === module) {
  startServer(preferredPort);
}

module.exports = { app, getNextAvailablePort, startServer };
