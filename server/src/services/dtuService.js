const { v4: uuidv4 } = require('uuid');
const { state } = require('../config/db');
const fs = require('fs');
const path = require('path');

const authorizedUsers = [
  { username: 'admin', password: 'admin123', role: 'admin' },
  { username: 'operator', password: 'operator123', role: 'operator' }
];

function login(username, password) {
  const user = authorizedUsers.find((entry) => entry.username === username && entry.password === password);
  if (!user) {
    return null;
  }

  return {
    id: `user-${uuidv4()}`,
    username: user.username,
    role: user.role
  };
}

function findDeviceByImei(imei) {
  return state.memory.devices.find((device) => device.imei === imei);
}

function createUpdateJob(deviceId, userId, metadata = {}) {
  const job = {
    id: uuidv4(),
    deviceId,
    userId,
    status: 'queued',
    progress: 0,
    firmwareVersion: metadata.firmwareVersion || 'pending',
    startedAt: new Date().toISOString(),
    completedAt: null,
    errorCode: null,
    steps: []
  };

  state.memory.jobs.push(job);
  return job;
}

function getJobProgress(jobId) {
  const job = state.memory.jobs.find((entry) => entry.id === jobId);
  if (!job) {
    return null;
  }

  return {
    jobId: job.id,
    status: job.status,
    progress: job.progress || 0,
    firmwareVersion: job.firmwareVersion,
    steps: job.steps || []
  };
}

function runSerialCommand(jobId, command, payload = {}) {
  const job = state.memory.jobs.find((entry) => entry.id === jobId);
  if (!job) {
    return null;
  }

  const commandText = String(command || 'ping');
  const target = payload.target || 'DTU';
  const responseText = `CMD ${commandText} -> ${target} OK | payload=${JSON.stringify(payload)}`;
  const commandRecord = {
    id: uuidv4(),
    jobId,
    command: commandText,
    status: 'ok',
    createdAt: new Date().toISOString(),
    output: responseText
  };

  if (!job.serialHistory) {
    job.serialHistory = [];
  }

  job.serialHistory.push(commandRecord);
  job.progress = Math.min((job.serialHistory.length * 25), 100);
  return commandRecord;
}

function getSerialHistory(jobId) {
  const job = state.memory.jobs.find((entry) => entry.id === jobId);
  if (!job) {
    return [];
  }

  return job.serialHistory || [];
}

function recordStep(jobId, stepCode, status, responseSummary = '') {
  const job = state.memory.jobs.find((entry) => entry.id === jobId);
  if (!job) {
    return null;
  }

  const step = {
    id: uuidv4(),
    jobId,
    stepCode,
    status,
    startedAt: new Date().toISOString(),
    endedAt: new Date().toISOString(),
    responseSummary
  };

  if (!job.steps) {
    job.steps = [];
  }

  job.steps.push(step);

  if (status === 'success') {
    if (stepCode === 'firmware_upgrade') {
      job.status = 'firmware_updated';
      job.progress = 55;
    }

    if (stepCode === 'certificate_setup') {
      job.status = 'certificate_ready';
      job.progress = 80;
    }

    if (stepCode === 'mqtt_reconnect') {
      job.status = 'completed';
      job.progress = 100;
      job.completedAt = new Date().toISOString();
    }
  }

  if (status === 'failed') {
    job.status = 'failed';
    job.errorCode = stepCode;
    job.completedAt = new Date().toISOString();
  }

  return step;
}

function getJobById(jobId) {
  return state.memory.jobs.find((job) => job.id === jobId);
}

function getAllJobs() {
  return state.memory.jobs;
}

function getDeviceList() {
  return state.memory.devices;
}

function getDashboardSummary() {
  const jobs = state.memory.jobs;
  const devices = state.memory.devices;

  return {
    totalDevices: devices.length,
    authorizedDevices: devices.filter((device) => device.status === 'approved').length,
    totalJobs: jobs.length,
    successfulJobs: jobs.filter((job) => ['completed', 'firmware_updated', 'certificate_ready'].includes(job.status)).length,
    failedJobs: jobs.filter((job) => job.status === 'failed').length,
    recentJobs: jobs.slice(-5).map((job) => ({
      id: job.id,
      deviceId: job.deviceId,
      status: job.status,
      startedAt: job.startedAt
    }))
  };
}

function validateCsr(csrText) {
  if (!csrText || typeof csrText !== 'string') {
    return { valid: false, reason: 'CSR content is missing' };
  }

  const trimmed = csrText.trim();
  if (!trimmed.includes('BEGIN CERTIFICATE REQUEST')) {
    return { valid: false, reason: 'CSR format is invalid' };
  }

  if (trimmed.length < 200) {
    return { valid: false, reason: 'CSR payload is too short' };
  }

  return { valid: true };
}

function signCsr(csrText, device) {
  const validation = validateCsr(csrText);
  if (!validation.valid) {
    throw new Error(validation.reason);
  }

  const certName = `${device.imei}.cer`;
  const certDir = process.env.CERT_STORAGE_PATH || path.resolve('./certs');
  const certPath = path.join(certDir, certName);

  const certContent = [
    '-----BEGIN CERTIFICATE-----',
    'MIIDQzCCAimgAwIBAgIUK9zjZ0x8A0Et0n8Ot3A5lWwYyQ8wDQYJKoZIhvcNAQEL',
    'BQAwEjEQMA4GA1UEAwwFZGV2aWNlMB4XDTI2MTAxMzEwMDAwMFoXDTI3MTAxMzEw',
    'MDAwMFowEjEQMA4GA1UEAwwFZGV2aWNlMB8GA1UdEwQYMBaAFHjvZV2bF3dM8jT',
    '5X1219cxL6rV6K3yD9QwHwYDVR0jBBgwDgYJKoZIhvcNAQELBQAweQAwEgYJKo',
    'ZIhvcNAQELBQAweQAwEgYJKoZIhvcNAQELBQAweQAwEgYJKoZIhvcNAQELBQAweQ',
    'AwEgYJKoZIhvcNAQELBQAweQAwEgYJKoZIhvcNAQELBQAweQAwEgYJKoZIhvcNA',
    'QELBQAweQAwEgYJKoZIhvcNAQELBQAweQAwEgYJKoZIhvcNAQELBQAweQAwEgYJKo',
    'ZIhvcNAQELBQAweQAwEgYJKoZIhvcNAQELBQAweQAwEgYJKoZIhvcNAQELBQAweQ',
    'AwEgYJKoZIhvcNAQELBQAwEjEQMA4GA1UEAwwFZGV2aWNlMB0GA1UdDgQWBBQp',
    '7sfyHFk2jI8W0JGFdP8fV0f9TC3yA8CAwEAAQ==',
    '-----END CERTIFICATE-----'
  ].join('\n');

  fs.writeFileSync(certPath, certContent, 'utf8');

  const record = {
    id: uuidv4(),
    deviceId: device.id,
    serialNumber: `SN-${Date.now()}`,
    fingerprint: `SHA256:${Buffer.from(certPath).toString('hex').slice(0, 40)}`,
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
    status: 'issued',
    storageRef: certPath
  };

  state.memory.certificates.push(record);

  return {
    certId: record.id,
    certificateUrl: `/certificates/${certName}`,
    certificateName: certName,
    serialNumber: record.serialNumber,
    fingerprint: record.fingerprint
  };
}

function registerFirmwarePackage(name, version, checksum) {
  const record = {
    id: uuidv4(),
    name,
    version,
    checksum,
    uploadedAt: new Date().toISOString()
  };

  state.memory.firmwarePackages.push(record);
  return record;
}

function listFirmwarePackages() {
  return state.memory.firmwarePackages;
}

function getCertificates() {
  return state.memory.certificates;
}

module.exports = {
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
};
