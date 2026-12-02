const test = require('node:test');
const assert = require('node:assert/strict');
const dtuService = require('../src/services/dtuService');

test('createUpdateJob and serial command flow update job state', () => {
  const initialJobs = dtuService.getAllJobs().length;
  const job = dtuService.createUpdateJob(1, 'user-demo');

  assert.equal(job.status, 'queued');

  const serial = dtuService.runSerialCommand(job.id, 'ping', { target: 'DTU-01' });
  assert.equal(serial.status, 'ok');
  assert.ok(serial.output.includes('DTU-01'));

  const firmwareStep = dtuService.recordStep(job.id, 'firmware_upgrade', 'success', 'Firmware updated');
  assert.equal(firmwareStep.status, 'success');

  const updatedJob = dtuService.getJobById(job.id);
  assert.equal(updatedJob.status, 'firmware_updated');
  assert.equal(dtuService.getAllJobs().length, initialJobs + 1);
});
