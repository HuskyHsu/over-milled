import { describe, expect, it } from 'vitest';
import { mapOrientationToScreenTilt, SensorParallax } from './sensorParallax';

describe('mapOrientationToScreenTilt', () => {
  it('maps portrait (0 deg) gamma->x and beta->y', () => {
    expect(mapOrientationToScreenTilt(30, -15, 0)).toEqual({ x: -15, y: 30 });
  });

  it('maps landscape-primary (90 deg) beta->x and -gamma->y', () => {
    expect(mapOrientationToScreenTilt(12, -40, 90)).toEqual({ x: 12, y: 40 });
  });

  it('maps landscape-secondary (270 / -90 deg) -beta->x and gamma->y', () => {
    expect(mapOrientationToScreenTilt(12, 40, 270)).toEqual({ x: -12, y: 40 });
    expect(mapOrientationToScreenTilt(12, 40, -90)).toEqual({ x: -12, y: 40 });
  });
});

describe('SensorParallax', () => {
  it('calibrates baseline to zero on first sample and clamps tilt to [-1, 1]', () => {
    const sensor = new SensorParallax(20);
    expect(sensor.isActive()).toBe(false);

    const first = sensor.updateFromSample({ beta: 10, gamma: -45, screenAngle: 90 });
    expect(first).toEqual({ x: 0, y: 0 });
    expect(sensor.isActive()).toBe(true);

    const tilted = sensor.updateFromSample({ beta: 20, gamma: -55, screenAngle: 90 });
    expect(tilted.x).toBeCloseTo(0.5, 5);
    expect(tilted.y).toBeCloseTo(0.5, 5);

    const extreme = sensor.updateFromSample({ beta: 80, gamma: 20, screenAngle: 90 });
    expect(extreme.x).toBe(1);
    expect(extreme.y).toBe(-1);
  });

  it('re-calibrates when resetBaseline is called', () => {
    const sensor = new SensorParallax(20);
    sensor.updateFromSample({ beta: 0, gamma: -40, screenAngle: 90 });
    sensor.resetBaseline();
    const afterReset = sensor.updateFromSample({ beta: 15, gamma: -30, screenAngle: 90 });
    expect(afterReset).toEqual({ x: 0, y: 0 });
  });
});
