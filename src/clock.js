let frozen = null;

export function now() {
  return frozen == null ? Date.now() : frozen;
}

export function setNow(ms) {
  frozen = ms;
}

export function resetClock() {
  frozen = null;
}
