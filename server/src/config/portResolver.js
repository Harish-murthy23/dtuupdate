function getNextAvailablePort(preferredPort, occupiedPorts = new Set()) {
  let candidate = preferredPort;

  while (candidate < preferredPort + 50) {
    if (!occupiedPorts.has(candidate)) {
      return candidate;
    }
    candidate += 1;
  }

  throw new Error(`No free port found starting from ${preferredPort}`);
}

module.exports = {
  getNextAvailablePort
};
