export const timing = Object.freeze({
  blackout: 0.76,
  ignition: 0.95,
  reveal: 1.65,
  revealEnd: 3.15,
  gateStart: 3.25,
  gateOpen: 5.8,
  driveStart: 5.2,
  driveEnd: 12.4,
  ignitionOff: 12.65,
  doorsStart: 14,
  doorsOpen: 16,
  interface: 16.3,
});

const CAR_START = -11.2;
const TRAVEL_METERS = 12;

export function sampleShot(time) {
  const drive = fraction(time, timing.driveStart, timing.driveEnd);
  const distance = TRAVEL_METERS * drive ** 3 * (10 + drive * (6 * drive - 15));
  const speed = TRAVEL_METERS * 30 * drive ** 2 * (1 - drive) ** 2 / (timing.driveEnd - timing.driveStart);
  const settle = Math.max(0, time - timing.driveEnd);
  const suspension = 0.009 * (speed / 3) * Math.sin(distance * 5.6)
    - 0.013 * Math.sin(settle * 11) * Math.exp(-settle * 4.8);
  const lights = smooth(time, 3.48, 4.12) * (1 - smooth(time, 13.04, 13.72));
  const adaptation = lights * smooth(time, 3.85, 5.65) * (0.32 + 0.68 * drive);

  return {
    darkness: smooth(time, 0, timing.blackout) * (1 - smooth(time, timing.reveal, timing.revealEnd)),
    gate: smooth(time, timing.gateStart, timing.gateOpen),
    z: CAR_START + distance,
    distance,
    speed,
    suspension,
    lights,
    exposure: 1.06 - 0.22 * adaptation,
    doors: smooth(time, timing.doorsStart, timing.doorsOpen),
  };
}

function fraction(value, start, end) {
  return Math.max(0, Math.min(1, (value - start) / (end - start)));
}

function smooth(value, start, end) {
  const t = fraction(value, start, end);
  return t * t * (3 - 2 * t);
}
