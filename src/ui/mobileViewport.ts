export interface MobileViewportOptions {
  btnFullscreen: HTMLElement;
  overlay: HTMLElement;
  btnStart: HTMLElement;
  btnDismiss: HTMLElement;
  onUnlockAudio: () => void;
  onEnableSensors: () => Promise<boolean>;
}

interface FullscreenDoc extends Document {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}

interface FullscreenEl extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

interface LockableOrientation extends ScreenOrientation {
  lock?: (orientation: string) => Promise<void>;
}

export function isMobileTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(window.matchMedia?.('(pointer: coarse)').matches || navigator.maxTouchPoints > 0);
}

export function isFullscreenActive(): boolean {
  const doc = document as FullscreenDoc;
  return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
}

export async function enterLandscapeFullscreen(): Promise<void> {
  const root = document.documentElement as FullscreenEl;
  try {
    if (!isFullscreenActive()) {
      if (typeof root.requestFullscreen === 'function') {
        await root.requestFullscreen({ navigationUI: 'hide' } as FullscreenOptions);
      } else if (typeof root.webkitRequestFullscreen === 'function') {
        await root.webkitRequestFullscreen();
      }
    }
  } catch {
    // Fullscreen may be unsupported (e.g. iOS Safari non-PWA) or blocked
  }

  try {
    const orient = window.screen?.orientation as LockableOrientation | undefined;
    if (orient && typeof orient.lock === 'function') {
      await orient.lock('landscape');
    }
  } catch {
    // Orientation lock is only supported in fullscreen on Android/Chrome
  }
}

export async function exitFullscreen(): Promise<void> {
  const doc = document as FullscreenDoc;
  try {
    if (doc.fullscreenElement && typeof doc.exitFullscreen === 'function') {
      await doc.exitFullscreen();
    } else if (doc.webkitFullscreenElement && typeof doc.webkitExitFullscreen === 'function') {
      await doc.webkitExitFullscreen();
    }
  } catch {
    // Ignore exit errors
  }

  try {
    const orient = window.screen?.orientation as LockableOrientation | undefined;
    if (orient && typeof orient.unlock === 'function') {
      orient.unlock();
    }
  } catch {
    // Ignore unlock errors
  }
}

export function initMobileViewport(opts: MobileViewportOptions): void {
  const { btnFullscreen, overlay, btnStart, btnDismiss, onUnlockAudio, onEnableSensors } = opts;
  const isMobile = isMobileTouchDevice();
  let dismissed = false;

  const docEl = document.documentElement;
  if (isMobile) {
    docEl.classList.add('is-mobile-touch');
  }

  const syncFullscreenUI = () => {
    const active = isFullscreenActive();
    btnFullscreen.classList.toggle('active', active);
    btnFullscreen.setAttribute('aria-pressed', String(active));
  };

  const syncOverlayVisibility = () => {
    if (!isMobile || dismissed) {
      overlay.classList.add('hidden');
      return;
    }
    const isPortrait = window.innerHeight > window.innerWidth;
    if (isPortrait) {
      overlay.classList.remove('hidden');
    } else {
      overlay.classList.add('hidden');
    }
  };

  const activateMobileExperience = async () => {
    onUnlockAudio();
    await onEnableSensors();
    await enterLandscapeFullscreen();
    dismissed = true;
    overlay.classList.add('hidden');
    syncFullscreenUI();
  };

  btnStart.addEventListener('click', () => {
    void activateMobileExperience();
  });

  btnDismiss.addEventListener('click', () => {
    onUnlockAudio();
    void onEnableSensors();
    dismissed = true;
    overlay.classList.add('hidden');
  });

  btnFullscreen.addEventListener('click', () => {
    onUnlockAudio();
    void onEnableSensors();
    if (isFullscreenActive()) {
      void exitFullscreen();
    } else {
      void enterLandscapeFullscreen();
    }
  });

  // Fallback: ensure iOS sensor permission is requested on first tap anywhere
  const enableSensorsOnce = () => {
    onUnlockAudio();
    void onEnableSensors();
  };
  window.addEventListener('pointerdown', enableSensorsOnce, { once: true });

  document.addEventListener('fullscreenchange', syncFullscreenUI);
  document.addEventListener('webkitfullscreenchange', syncFullscreenUI);
  window.addEventListener('resize', syncOverlayVisibility);
  window.addEventListener('orientationchange', syncOverlayVisibility);

  syncFullscreenUI();
  syncOverlayVisibility();
}
