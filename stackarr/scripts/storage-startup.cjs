'use strict';

// Startup-only tolerance for unavailable probes. Never retry a positive denial,
// malformed policy, identity mismatch, permission failure, or read-only volume.
async function waitForStorageProof({
  host,
  guest,
  timeout = 180000,
  interval = 1000,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
}) {
  const deadline = now() + timeout;
  for (;;) {
    try {
      host();
      await guest();
      return;
    } catch (error) {
      if (!['ENOENT', 'ETIMEDOUT', 'EIO', 'ENXIO', 'STORAGE_PROOF_ABSENT'].includes(error.code)) throw error;
      if (now() >= deadline) throw error;
      await sleep(Math.min(interval, deadline - now()));
    }
  }
}

function failureCategory(error) {
  if (['ENOENT', 'ETIMEDOUT', 'EIO', 'ENXIO', 'EACCES', 'EPERM', 'STORAGE_PROOF_ABSENT'].includes(error?.code)) {
    return error.code.toLowerCase();
  }
  return 'denied-or-invalid';
}

module.exports = { waitForStorageProof, failureCategory };
