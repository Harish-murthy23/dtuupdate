const express = require('express');
const {
  login,
  findDeviceByImei,
  createUpdateJob,
  recordStep,
  getJobById,
  getAllJobs,
  getDeviceList,
  getDashboardSummary,
  getJobProgress,
  runSerialCommand,
  getSerialHistory,
  registerFirmwarePackage,
  listFirmwarePackages,
  signCsr,
  getCertificates
} = require('../services/dtuService');
const router = express.Router();

router.get('/api/health', (req, res) => {
  res.json({ status: 'ok', service: 'dtu-update-server' });
});

router.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  const user = login(username, password);

  if (!user) {
    return res.status(401).json({ message: 'Invalid username or password' });
  }

  return res.json({ message: 'Login successful', user });
});

router.get('/api/devices', (req, res) => {
  return res.json(getDeviceList());
});

router.get('/api/devices/:imei', (req, res) => {
  const device = findDeviceByImei(req.params.imei);

  if (!device) {
    return res.status(404).json({ message: 'Device not found or not authorized' });
  }

  return res.json(device);
});

router.get('/api/dashboard', (req, res) => {
  return res.json(getDashboardSummary());
});

router.post('/api/update-jobs', (req, res) => {
  const { deviceId, userId } = req.body || {};

  if (!deviceId || !userId) {
    return res.status(400).json({ message: 'deviceId and userId are required' });
  }

  const job = createUpdateJob(deviceId, userId);
  return res.status(201).json(job);
});

router.get('/api/update-jobs/:id', (req, res) => {
  const job = getJobById(req.params.id);

  if (!job) {
    return res.status(404).json({ message: 'Job not found' });
  }

  return res.json(job);
});

router.get('/api/update-jobs/:id/progress', (req, res) => {
  const progress = getJobProgress(req.params.id);

  if (!progress) {
    return res.status(404).json({ message: 'Job not found' });
  }

  return res.json(progress);
});

router.get('/api/update-jobs/:id/serial', (req, res) => {
  return res.json(getSerialHistory(req.params.id));
});

router.get('/api/update-jobs', (req, res) => {
  return res.json(getAllJobs());
});

router.post('/api/update-jobs/:id/steps', (req, res) => {
  const { stepCode, status, responseSummary } = req.body || {};
  const step = recordStep(req.params.id, stepCode, status, responseSummary || '');

  if (!step) {
    return res.status(404).json({ message: 'Job not found' });
  }

  return res.status(201).json(step);
});

router.post('/api/update-jobs/:id/serial', (req, res) => {
  const { command, payload = {} } = req.body || {};

  if (!command) {
    return res.status(400).json({ message: 'command is required' });
  }

  const commandRecord = runSerialCommand(req.params.id, command, payload);
  if (!commandRecord) {
    return res.status(404).json({ message: 'Job not found' });
  }

  return res.status(201).json(commandRecord);
});

router.get('/api/firmware', (req, res) => {
  return res.json(listFirmwarePackages());
});

router.post('/api/firmware', (req, res) => {
  const { name, version, checksum } = req.body || {};

  if (!name || !version || !checksum) {
    return res.status(400).json({ message: 'name, version and checksum are required' });
  }

  const record = registerFirmwarePackage(name, version, checksum);
  return res.status(201).json(record);
});

router.post('/api/certificates/sign', (req, res) => {
  const { imei, csrText, jobId } = req.body || {};

  if (!imei || !csrText || !jobId) {
    return res.status(400).json({ message: 'imei, csrText and jobId are required' });
  }

  const device = findDeviceByImei(imei);
  if (!device) {
    return res.status(404).json({ message: 'Device is not authorized for certificate signing' });
  }

  try {
    const result = signCsr(csrText, device);
    return res.json({ ok: true, ...result });
  } catch (error) {
    return res.status(400).json({ ok: false, message: error.message });
  }
});

router.get('/api/certificates', (req, res) => {
  return res.json(getCertificates());
});

router.get('/api/certificates/:id/status', (req, res) => {
  const cert = getCertificates().find((entry) => entry.id === req.params.id);

  if (!cert) {
    return res.status(404).json({ message: 'Certificate not found' });
  }

  return res.json({ id: cert.id, status: cert.status, serialNumber: cert.serialNumber, fingerprint: cert.fingerprint });
});

module.exports = router;
