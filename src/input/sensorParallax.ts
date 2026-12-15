export interface TiltSample {
  beta: number;
  gamma: number;
  screenAngle: number;
}

export interface ParallaxVec {
  x: number;
  y: number;
}

/**
 * Maps raw DeviceOrientation (beta, gamma) into screen-aligned tilt degrees
 * so tilting left/right and up/down always matches the current display orientation.
 */
export function mapOrientationToScreenTilt(
  beta: number,
  gamma: number,
  screenAngle: number
): ParallaxVec {
  const normAngle = ((screenAngle % 360) + 360) % 360;
  if (normAngle === 90) {
    return { x: beta, y: -gamma };
  }
  if (normAngle === 270) {
    return { x: -beta, y: gamma };
  }
  if (normAngle === 180) {
    return { x: -gamma, y: -beta };
  }
  return { x: gamma, y: beta };
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function getScreenAngle(): number {
  if (typeof window === 'undefined') return 0;
  if (window.screen?.orientation && typeof window.screen.orientation.angle === 'number') {
    return window.screen.orientation.angle;
  }
  const legacy = (window as unknown as { orientation?: number }).orientation;
  return typeof legacy === 'number' ? legacy : 0;
}

interface DeviceOrientationEventWithPerm {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

/**
 * Drives subtle camera parallax from mobile gyroscope / orientation sensors,
 * calibrating automatically to the player's resting holding angle.
 */
export class SensorParallax {
  private active = false;
  private listening = false;
  private permissionRequested = false;
  private baseTilt: ParallaxVec | null = null;
  private current: ParallaxVec = { x: 0, y: 0 };
  private readonly maxTiltDeg: number;

  constructor(maxTiltDeg = 22) {
    this.maxTiltDeg = maxTiltDeg;
  }

  public isActive(): boolean {
    return this.active;
  }

  public getParallax(): ParallaxVec {
    return this.current;
  }

  public resetBaseline(): void {
    this.baseTilt = null;
  }

  /**
   * Checks whether the current browser requires an explicit user-gesture
   * permission prompt (iOS 13+ Safari).
   */
  public static needsPermissionPrompt(): boolean {
    if (typeof window === 'undefined' || typeof DeviceOrientationEvent === 'undefined') {
      return false;
    }
    const ctor = DeviceOrientationEvent as unknown as DeviceOrientationEventWithPerm;
    return typeof ctor.requestPermission === 'function';
  }

  /**
   * Starts listening to deviceorientation if no permission prompt is required.
   */
  public tryAutoStart(): void {
    if (this.listening || typeof window === 'undefined') return;
    if (typeof DeviceOrientationEvent === 'undefined') return;
    if (!SensorParallax.needsPermissionPrompt()) {
      this.attachListeners();
    }
  }

  /**
   * Requests sensor permission (on iOS 13+ inside a user gesture) and attaches listeners.
   */
  public async requestAndEnable(): Promise<boolean> {
    if (this.listening) return true;
    if (typeof window === 'undefined' || typeof DeviceOrientationEvent === 'undefined') {
      return false;
    }

    const ctor = DeviceOrientationEvent as unknown as DeviceOrientationEventWithPerm;
    if (typeof ctor.requestPermission === 'function') {
      if (this.permissionRequested && !this.listening) {
        return false;
      }
      this.permissionRequested = true;
      try {
        const result = await ctor.requestPermission();
        if (result !== 'granted') {
          return false;
        }
      } catch {
        return false;
      }
    }

    this.attachListeners();
    return true;
  }

  /**
   * Processes a single orientation sample (exposed for deterministic unit testing).
   */
  public updateFromSample(sample: TiltSample): ParallaxVec {
    const raw = mapOrientationToScreenTilt(sample.beta, sample.gamma, sample.screenAngle);
    if (!this.baseTilt) {
      this.baseTilt = { x: raw.x, y: raw.y };
    }

    const dx = raw.x - this.baseTilt.x;
    const dy = raw.y - this.baseTilt.y;

    // Gentle drift recentering only when tilt is very large (user changed posture)
    if (Math.abs(dx) > this.maxTiltDeg * 1.4) {
      this.baseTilt.x += (raw.x - this.baseTilt.x) * 0.08;
    }
    if (Math.abs(dy) > this.maxTiltDeg * 1.4) {
      this.baseTilt.y += (raw.y - this.baseTilt.y) * 0.08;
    }

    this.current = {
      x: clamp((raw.x - this.baseTilt.x) / this.maxTiltDeg, -1, 1),
      y: clamp((raw.y - this.baseTilt.y) / this.maxTiltDeg, -1, 1),
    };
    this.active = true;
    return this.current;
  }

  private handleOrientation = (e: DeviceOrientationEvent): void => {
    if (e.beta === null || e.gamma === null) return;
    if (!Number.isFinite(e.beta) || !Number.isFinite(e.gamma)) return;
    this.updateFromSample({
      beta: e.beta,
      gamma: e.gamma,
      screenAngle: getScreenAngle(),
    });
  };

  private handleOrientationChange = (): void => {
    this.resetBaseline();
  };

  private attachListeners(): void {
    if (this.listening) return;
    this.listening = true;
    window.addEventListener('deviceorientation', this.handleOrientation, { passive: true });
    window.addEventListener('orientationchange', this.handleOrientationChange, { passive: true });
    window.screen?.orientation?.addEventListener?.('change', this.handleOrientationChange);
  }

  public dispose(): void {
    if (!this.listening || typeof window === 'undefined') return;
    this.listening = false;
    this.active = false;
    window.removeEventListener('deviceorientation', this.handleOrientation);
    window.removeEventListener('orientationchange', this.handleOrientationChange);
    window.screen?.orientation?.removeEventListener?.('change', this.handleOrientationChange);
  }
}
