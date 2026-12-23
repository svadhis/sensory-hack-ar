import { WebGLPipeline } from './webgl-pipeline.js';
import { CameraManager } from './camera.js';
import { WakeLockController } from './wakelock.js';
import { DemoVideoSource } from './demo-source.js';
import { HandTracker } from './hand-tracker.js';

const DEFAULT_FILTER_STATE = () => ({
  delay: { enabled: true, ms: 200 },
  mirror: { horizontal: false, vertical: false, rotate180: false },
  offset: { zoom: 1.0, x: 0, y: 0 },
  echo: { enabled: false, intensity: 65 },
  strobe: { enabled: false, fps: 8 },
  hand: { enabled: false, style: 'glove', offsetCm: 0 },
  cloak: { enabled: false, motionMode: true, sensitivity: 55 },
});

const HAND_STYLE_LABELS = {
  glove: 'Gant',
  cyber: 'Cyber',
  blur: 'Flou',
};

const appState = {
  screen: 'onboarding', // 'onboarding' | 'session'
  sourceMode: 'camera', // 'camera' | 'demo'
  facingMode: 'environment',
  selectedEffect: 'delay',
  dockCollapsed: false,
  immersive: false,
  hasBackground: false,
  aiStatus: 'idle', // 'idle' | 'loading' | 'ready' | 'error'
  ...DEFAULT_FILTER_STATE(),
};

// DOM References
const dom = {
  app: document.getElementById('app'),
  onboardingScreen: document.getElementById('onboarding-screen'),
  sessionScreen: document.getElementById('session-screen'),
  camSelectBack: document.getElementById('camera-select-back'),
  camSelectFront: document.getElementById('camera-select-front'),
  btnStartCamera: document.getElementById('btn-start-camera'),
  btnStartDemo: document.getElementById('btn-start-demo'),
  errorBanner: document.getElementById('camera-error-banner'),

  viewportStage: document.getElementById('viewport-stage'),
  canvas: document.getElementById('gl-canvas'),
  video: document.getElementById('camera-video'),

  statusDot: document.getElementById('status-dot'),
  fpsReadout: document.getElementById('fps-readout'),
  activeCountBadge: document.getElementById('active-count-badge'),
  btnResetAll: document.getElementById('btn-reset-all'),
  btnCaptureBgHud: document.getElementById('btn-capture-bg-hud'),
  bgCapturedDot: document.getElementById('bg-captured-dot'),
  btnSwitchCamera: document.getElementById('btn-switch-camera'),
  btnImmersive: document.getElementById('btn-immersive'),
  btnExitImmersive: document.getElementById('btn-exit-immersive'),
  countdownOverlay: document.getElementById('countdown-overlay'),
  countdownNumber: document.getElementById('countdown-number'),
  captureFlash: document.getElementById('capture-flash'),
  toast: document.getElementById('session-toast'),

  controlDock: document.getElementById('control-dock'),
  btnToggleDock: document.getElementById('btn-toggle-dock'),
  effectPills: Array.from(document.querySelectorAll('.effect-pill')),
  effectPanels: Array.from(document.querySelectorAll('.effect-panel')),

  // Level 1 & 2 controls
  toggleDelay: document.getElementById('toggle-delay'),
  sliderDelay: document.getElementById('slider-delay'),
  outputDelay: document.getElementById('output-delay'),

  toggleMirrorH: document.getElementById('toggle-mirror-h'),
  toggleMirrorV: document.getElementById('toggle-mirror-v'),
  toggleRotate180: document.getElementById('toggle-rotate-180'),

  btnCenterOffset: document.getElementById('btn-center-offset'),
  sliderZoom: document.getElementById('slider-zoom'),
  outputZoom: document.getElementById('output-zoom'),
  sliderOffsetX: document.getElementById('slider-offset-x'),
  outputOffsetX: document.getElementById('output-offset-x'),
  sliderOffsetY: document.getElementById('slider-offset-y'),
  outputOffsetY: document.getElementById('output-offset-y'),

  toggleEcho: document.getElementById('toggle-echo'),
  sliderEcho: document.getElementById('slider-echo'),
  outputEcho: document.getElementById('output-echo'),

  toggleStrobe: document.getElementById('toggle-strobe'),
  sliderStrobe: document.getElementById('slider-strobe'),
  outputStrobe: document.getElementById('output-strobe'),

  // Level 3.1 Virtual Hand controls
  toggleHand: document.getElementById('toggle-hand'),
  handAiStatus: document.getElementById('hand-ai-status'),
  handPanelHint: document.getElementById('hand-panel-hint'),
  handStyleButtons: Array.from(document.querySelectorAll('.style-chip')),
  sliderHandOffset: document.getElementById('slider-hand-offset'),
  outputHandOffset: document.getElementById('output-hand-offset'),

  // Level 3.2 Invisibility Cloak controls
  toggleCloak: document.getElementById('toggle-cloak'),
  cloakBgStatus: document.getElementById('cloak-bg-status'),
  btnCaptureBg: document.getElementById('btn-capture-bg'),
  btnCaptureBgTimer: document.getElementById('btn-capture-bg-timer'),
  toggleCloakMotion: document.getElementById('toggle-cloak-motion'),
  sliderCloakSensitivity: document.getElementById('slider-cloak-sensitivity'),
  outputCloakSensitivity: document.getElementById('output-cloak-sensitivity'),
};

const badges = {
  delay: document.querySelector('[data-badge="delay"]'),
  mirror: document.querySelector('[data-badge="mirror"]'),
  offset: document.querySelector('[data-badge="offset"]'),
  echo: document.querySelector('[data-badge="echo"]'),
  strobe: document.querySelector('[data-badge="strobe"]'),
  hand: document.querySelector('[data-badge="hand"]'),
  cloak: document.querySelector('[data-badge="cloak"]'),
};

const cameraManager = new CameraManager(dom.video);
const wakeLock = new WakeLockController();
const demoSource = new DemoVideoSource(640, 480);

const handTracker = new HandTracker((status, detail) => {
  appState.aiStatus = status;
  syncUI();
  if (status === 'ready') {
    showToast('Suivi IA des mains prêt');
  } else if (status === 'error' && detail) {
    showToast(detail, 3200);
  }
});

let pipeline = null;
let rafId = 0;
let fpsFrames = 0;
let fpsLastSample = 0;
let toastTimer = 0;
let exitPillTimer = 0;
let countdownTimer = 0;

/* ==========================================================================
   Toast & Feedback Helpers
   ========================================================================== */

function showToast(message, durationMs = 2000) {
  window.clearTimeout(toastTimer);
  dom.toast.textContent = message;
  dom.toast.hidden = false;
  toastTimer = window.setTimeout(() => {
    dom.toast.hidden = true;
  }, durationMs);
}

function showOnboardingError(message) {
  dom.errorBanner.textContent = message;
  dom.errorBanner.hidden = false;
}

function clearOnboardingError() {
  dom.errorBanner.hidden = true;
  dom.errorBanner.textContent = '';
}

function triggerCaptureFlash() {
  dom.captureFlash.classList.add('is-flashing');
  window.setTimeout(() => {
    dom.captureFlash.classList.remove('is-flashing');
  }, 90);
}

/* ==========================================================================
   Level 3 Helpers: Lazy Hand Tracker & Background Capture
   ========================================================================== */

function needsHandTracking() {
  return (
    appState.hand.enabled ||
    (appState.cloak.enabled && !appState.cloak.motionMode)
  );
}

function maybeInitHandTracker() {
  if (appState.sourceMode === 'camera' && needsHandTracking()) {
    handTracker.ensureInitialized();
  }
}

function captureBackgroundNow() {
  if (!pipeline) return;
  const now = performance.now();
  let ok = false;

  if (appState.sourceMode === 'camera') {
    if (dom.video.readyState >= 2 && dom.video.videoWidth > 0) {
      ok = pipeline.captureBackground(
        dom.video,
        dom.video.videoWidth,
        dom.video.videoHeight
      );
    }
  } else {
    // In simulation mode, capture the clean forearm-only background without the stroking hand
    const bgCanvas = demoSource.renderCleanBackground(now);
    ok = pipeline.captureBackground(bgCanvas, demoSource.width, demoSource.height);
  }

  if (ok) {
    appState.hasBackground = true;
    triggerCaptureFlash();
    syncUI();
    showToast('Fond capturé');
  } else {
    showToast('Flux vidéo non prêt pour la capture');
  }
}

function startBackgroundCountdown() {
  window.clearInterval(countdownTimer);
  let remaining = 3;
  dom.countdownNumber.textContent = String(remaining);
  dom.countdownOverlay.hidden = false;

  countdownTimer = window.setInterval(() => {
    remaining -= 1;
    if (remaining > 0) {
      dom.countdownNumber.textContent = String(remaining);
    } else {
      window.clearInterval(countdownTimer);
      dom.countdownOverlay.hidden = true;
      captureBackgroundNow();
    }
  }, 1000);
}

/* ==========================================================================
   UI State Synchronization
   ========================================================================== */

function isEffectActive(effectKey) {
  switch (effectKey) {
    case 'delay':
      return appState.delay.enabled && appState.delay.ms > 0;
    case 'mirror':
      return (
        appState.mirror.horizontal ||
        appState.mirror.vertical ||
        appState.mirror.rotate180
      );
    case 'offset':
      return (
        appState.offset.zoom > 1.001 ||
        appState.offset.x !== 0 ||
        appState.offset.y !== 0
      );
    case 'echo':
      return appState.echo.enabled && appState.echo.intensity > 0;
    case 'strobe':
      return appState.strobe.enabled;
    case 'hand':
      return appState.hand.enabled;
    case 'cloak':
      return appState.cloak.enabled;
    default:
      return false;
  }
}

function syncUI() {
  // 1.1 Delay
  dom.toggleDelay.checked = appState.delay.enabled;
  dom.sliderDelay.value = String(appState.delay.ms);
  dom.outputDelay.textContent = `${appState.delay.ms} ms`;
  badges.delay.textContent = isEffectActive('delay') ? `${appState.delay.ms} ms` : 'Off';

  // 1.2 Mirror
  const mirrorChips = [
    [dom.toggleMirrorH, appState.mirror.horizontal, 'H'],
    [dom.toggleMirrorV, appState.mirror.vertical, 'V'],
    [dom.toggleRotate180, appState.mirror.rotate180, '180°'],
  ];
  const activeMirrorTags = [];
  for (const [btn, active, tag] of mirrorChips) {
    btn.setAttribute('aria-pressed', String(active));
    btn.querySelector('.chip-state').textContent = active ? 'On' : 'Off';
    if (active) activeMirrorTags.push(tag);
  }
  badges.mirror.textContent = activeMirrorTags.length > 0 ? activeMirrorTags.join('+') : 'Off';

  // 1.3 Offset & Zoom
  dom.sliderZoom.value = String(appState.offset.zoom);
  dom.outputZoom.textContent = `${appState.offset.zoom.toFixed(2)}×`;
  dom.sliderOffsetX.value = String(appState.offset.x);
  dom.outputOffsetX.textContent = `${appState.offset.x > 0 ? '+' : ''}${appState.offset.x} %`;
  dom.sliderOffsetY.value = String(appState.offset.y);
  dom.outputOffsetY.textContent = `${appState.offset.y > 0 ? '+' : ''}${appState.offset.y} %`;

  if (!isEffectActive('offset')) {
    badges.offset.textContent = '1.0×';
  } else {
    const parts = [];
    if (appState.offset.zoom > 1.001) parts.push(`${appState.offset.zoom.toFixed(1)}×`);
    if (appState.offset.x !== 0 || appState.offset.y !== 0) parts.push('XY');
    badges.offset.textContent = parts.join('·');
  }

  // 2.1 Echo
  dom.toggleEcho.checked = appState.echo.enabled;
  dom.sliderEcho.value = String(appState.echo.intensity);
  dom.outputEcho.textContent = `${appState.echo.intensity} %`;
  badges.echo.textContent = isEffectActive('echo') ? `${appState.echo.intensity} %` : 'Off';

  // 2.2 Strobe
  dom.toggleStrobe.checked = appState.strobe.enabled;
  dom.sliderStrobe.value = String(appState.strobe.fps);
  dom.outputStrobe.textContent = `${appState.strobe.fps} FPS`;
  badges.strobe.textContent = isEffectActive('strobe') ? `${appState.strobe.fps} FPS` : 'Off';

  // 3.1 Virtual Hand
  dom.toggleHand.checked = appState.hand.enabled;
  dom.sliderHandOffset.value = String(appState.hand.offsetCm);
  const cm = appState.hand.offsetCm;
  dom.outputHandOffset.textContent = `${cm > 0 ? '+' : ''}${cm.toFixed(1)} cm`;
  for (const btn of dom.handStyleButtons) {
    btn.setAttribute('aria-pressed', String(btn.dataset.style === appState.hand.style));
  }
  if (appState.hand.enabled) {
    const styleLabel = HAND_STYLE_LABELS[appState.hand.style] || 'On';
    badges.hand.textContent =
      Math.abs(cm) > 0.05 ? `${styleLabel} ${cm > 0 ? '+' : ''}${cm.toFixed(0)}cm` : styleLabel;
  } else {
    badges.hand.textContent = 'Off';
  }

  // AI status chip
  dom.handAiStatus.classList.remove('is-ready', 'is-warn', 'is-error');
  if (appState.sourceMode === 'demo') {
    dom.handAiStatus.textContent = 'Simulation 21 pts';
    dom.handAiStatus.classList.add('is-ready');
  } else if (appState.aiStatus === 'ready') {
    dom.handAiStatus.textContent = 'IA prête';
    dom.handAiStatus.classList.add('is-ready');
  } else if (appState.aiStatus === 'loading') {
    dom.handAiStatus.textContent = 'Chargement IA…';
    dom.handAiStatus.classList.add('is-warn');
  } else if (appState.aiStatus === 'error') {
    dom.handAiStatus.textContent = 'IA indisponible';
    dom.handAiStatus.classList.add('is-error');
  } else {
    dom.handAiStatus.textContent = 'IA à la demande';
  }

  dom.handPanelHint.textContent =
    Math.abs(cm) > 0.05 && !appState.hasBackground
      ? 'Astuce : capturez le fond pour masquer la vraie main'
      : 'Remplace ou recouvre la main par un avatar étranger';

  // 3.2 Invisibility Cloak
  dom.toggleCloak.checked = appState.cloak.enabled;
  dom.toggleCloakMotion.checked = appState.cloak.motionMode;
  dom.sliderCloakSensitivity.value = String(appState.cloak.sensitivity);
  dom.outputCloakSensitivity.textContent = `${appState.cloak.sensitivity} %`;

  dom.bgCapturedDot.classList.toggle('is-ready', appState.hasBackground);
  dom.cloakBgStatus.classList.remove('is-ready', 'is-warn');
  if (appState.hasBackground) {
    dom.cloakBgStatus.textContent = 'Fond prêt';
    dom.cloakBgStatus.classList.add('is-ready');
  } else {
    dom.cloakBgStatus.textContent = 'Fond requis';
    dom.cloakBgStatus.classList.add('is-warn');
  }

  if (appState.cloak.enabled) {
    badges.cloak.textContent = !appState.hasBackground
      ? 'Fond?'
      : appState.cloak.motionMode
        ? 'Mvt'
        : 'IA';
  } else {
    badges.cloak.textContent = 'Off';
  }

  // Pills active/selected states & active counter
  let activeCount = 0;
  for (const pill of dom.effectPills) {
    const key = pill.dataset.effect;
    const active = isEffectActive(key);
    const selected = key === appState.selectedEffect;
    pill.classList.toggle('is-active', active);
    pill.classList.toggle('is-selected', selected);
    if (active) activeCount += 1;
  }

  for (const panel of dom.effectPanels) {
    const visible = panel.dataset.panel === appState.selectedEffect;
    panel.hidden = !visible;
    panel.classList.toggle('is-visible', visible);
  }

  dom.activeCountBadge.hidden = activeCount === 0;
  dom.activeCountBadge.textContent =
    activeCount === 1 ? '1 actif' : `${activeCount} actifs`;
  dom.btnResetAll.hidden = activeCount === 0;

  // Dock & Immersive state
  dom.controlDock.classList.toggle('is-collapsed', appState.dockCollapsed);
  dom.btnToggleDock.setAttribute('aria-expanded', String(!appState.dockCollapsed));
  dom.sessionScreen.classList.toggle('is-immersive', appState.immersive);
  dom.btnImmersive.setAttribute('aria-pressed', String(appState.immersive));
}

/* ==========================================================================
   Session Start / Render Loop
   ========================================================================== */

function ensurePipeline() {
  if (!pipeline) {
    pipeline = new WebGLPipeline(dom.canvas);
  }
  return pipeline;
}

function enterSession(mode) {
  appState.screen = 'session';
  appState.sourceMode = mode;
  appState.hasBackground = false;
  dom.app.dataset.screen = 'session';
  dom.onboardingScreen.hidden = true;
  dom.sessionScreen.hidden = false;
  dom.statusDot.classList.toggle('is-demo', mode === 'demo');

  syncUI();
  wakeLock.enable();
  startRenderLoop();
}

function startRenderLoop() {
  cancelAnimationFrame(rafId);
  fpsFrames = 0;
  fpsLastSample = performance.now();

  const tick = (now) => {
    rafId = requestAnimationFrame(tick);

    try {
      const trackHands = needsHandTracking();

      if (appState.sourceMode === 'camera') {
        if (dom.video.readyState >= 2 && dom.video.videoWidth > 0) {
          const hands = trackHands ? handTracker.detectVideo(dom.video, now) : [];
          pipeline.render(
            dom.video,
            dom.video.videoWidth,
            dom.video.videoHeight,
            now,
            appState,
            hands
          );
        }
      } else {
        const frameCanvas = demoSource.update(now);
        const hands = trackHands ? demoSource.getSyntheticHands() : [];
        pipeline.render(
          frameCanvas,
          demoSource.width,
          demoSource.height,
          now,
          appState,
          hands
        );
      }
    } catch (err) {
      console.error('Pipeline render error:', err);
    }

    fpsFrames += 1;
    const elapsed = now - fpsLastSample;
    if (elapsed >= 500) {
      const fps = Math.round((fpsFrames * 1000) / elapsed);
      dom.fpsReadout.textContent = `${fps} FPS`;
      fpsFrames = 0;
      fpsLastSample = now;
    }
  };

  rafId = requestAnimationFrame(tick);
}

/* ==========================================================================
   Event Wiring — Onboarding
   ========================================================================== */

function setFacingChoice(facing) {
  appState.facingMode = facing;
  const isBack = facing === 'environment';
  dom.camSelectBack.classList.toggle('is-selected', isBack);
  dom.camSelectBack.setAttribute('aria-checked', String(isBack));
  dom.camSelectFront.classList.toggle('is-selected', !isBack);
  dom.camSelectFront.setAttribute('aria-checked', String(!isBack));
}

dom.camSelectBack.addEventListener('click', () => setFacingChoice('environment'));
dom.camSelectFront.addEventListener('click', () => setFacingChoice('user'));

dom.btnStartCamera.addEventListener('click', async () => {
  clearOnboardingError();
  dom.btnStartCamera.disabled = true;
  try {
    ensurePipeline();
    await cameraManager.start(appState.facingMode);
    enterSession('camera');
    showToast(
      appState.facingMode === 'environment'
        ? 'Caméra arrière active'
        : 'Caméra frontale active'
    );
  } catch (err) {
    showOnboardingError(err.message || "Impossible d'activer la caméra.");
  } finally {
    dom.btnStartCamera.disabled = false;
  }
});

dom.btnStartDemo.addEventListener('click', () => {
  clearOnboardingError();
  try {
    ensurePipeline();
    demoSource.facingMode = appState.facingMode;
    enterSession('demo');
    showToast('Mode simulation actif · Niveaux 1, 2 & 3 prêts');
  } catch (err) {
    showOnboardingError(err.message || "Erreur d'initialisation WebGL2.");
  }
});

/* ==========================================================================
   Event Wiring — Session Top HUD & Immersive Mode
   ========================================================================== */

dom.btnCaptureBgHud.addEventListener('click', captureBackgroundNow);
dom.btnCaptureBg.addEventListener('click', captureBackgroundNow);
dom.btnCaptureBgTimer.addEventListener('click', startBackgroundCountdown);

dom.btnSwitchCamera.addEventListener('click', async () => {
  if (appState.sourceMode === 'demo') {
    const next = demoSource.toggleFacing();
    appState.facingMode = next;
    appState.hasBackground = false;
    pipeline?.clearBackground();
    syncUI();
    showToast(next === 'environment' ? 'Simulation : vue arrière' : 'Simulation : vue frontale');
    return;
  }

  dom.btnSwitchCamera.disabled = true;
  try {
    const info = await cameraManager.toggleFacing();
    appState.facingMode = info.facingMode;
    appState.hasBackground = false;
    pipeline?.clearBackground();
    handTracker.reset();
    syncUI();
    showToast(
      info.facingMode === 'environment' ? 'Caméra arrière' : 'Caméra frontale'
    );
  } catch (err) {
    showToast(err.message || 'Changement de caméra impossible', 2600);
  } finally {
    dom.btnSwitchCamera.disabled = false;
  }
});

dom.btnResetAll.addEventListener('click', () => {
  const defaults = DEFAULT_FILTER_STATE();
  appState.delay = { enabled: false, ms: 0 };
  appState.mirror = defaults.mirror;
  appState.offset = defaults.offset;
  appState.echo = defaults.echo;
  appState.strobe = defaults.strobe;
  appState.hand = defaults.hand;
  appState.cloak = defaults.cloak;
  syncUI();
  showToast('Filtres réinitialisés');
});

function setImmersive(enabled) {
  appState.immersive = enabled;
  window.clearTimeout(exitPillTimer);
  dom.btnExitImmersive.hidden = true;
  syncUI();

  if (enabled) {
    showToast("Mode immersif · Touchez l'écran pour quitter", 2400);
    if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    }
  } else if (document.fullscreenElement && document.exitFullscreen) {
    document.exitFullscreen().catch(() => {});
  }
}

dom.btnImmersive.addEventListener('click', () => setImmersive(true));

dom.btnExitImmersive.addEventListener('click', (ev) => {
  ev.stopPropagation();
  setImmersive(false);
});

dom.viewportStage.addEventListener('click', () => {
  if (!appState.immersive) return;
  dom.btnExitImmersive.hidden = false;
  window.clearTimeout(exitPillTimer);
  exitPillTimer = window.setTimeout(() => {
    dom.btnExitImmersive.hidden = true;
  }, 3500);
});

/* ==========================================================================
   Event Wiring — Retractable Dock & Carousel
   ========================================================================== */

dom.btnToggleDock.addEventListener('click', () => {
  appState.dockCollapsed = !appState.dockCollapsed;
  syncUI();
});

let handleTouchStartY = null;
dom.btnToggleDock.addEventListener(
  'touchstart',
  (ev) => {
    handleTouchStartY = ev.touches[0]?.clientY ?? null;
  },
  { passive: true }
);
dom.btnToggleDock.addEventListener(
  'touchend',
  (ev) => {
    if (handleTouchStartY === null) return;
    const endY = ev.changedTouches[0]?.clientY ?? handleTouchStartY;
    const dy = endY - handleTouchStartY;
    handleTouchStartY = null;
    if (Math.abs(dy) > 22) {
      appState.dockCollapsed = dy > 0;
      syncUI();
    }
  },
  { passive: true }
);

for (const pill of dom.effectPills) {
  pill.addEventListener('click', () => {
    const key = pill.dataset.effect;
    appState.selectedEffect = key;
    if (appState.dockCollapsed) {
      appState.dockCollapsed = false;
    }
    syncUI();
    pill.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  });
}

/* ==========================================================================
   Event Wiring — Level 1, Level 2 & Level 3 Filter Controls
   ========================================================================== */

// 1.1 Temporal Delay
dom.toggleDelay.addEventListener('change', () => {
  appState.delay.enabled = dom.toggleDelay.checked;
  if (appState.delay.enabled && appState.delay.ms === 0) {
    appState.delay.ms = 200;
  }
  syncUI();
});

dom.sliderDelay.addEventListener('input', () => {
  const val = Number(dom.sliderDelay.value);
  appState.delay.ms = val;
  if (val > 0 && !appState.delay.enabled) {
    appState.delay.enabled = true;
  }
  syncUI();
});

// 1.2 Mirror & Rotation
dom.toggleMirrorH.addEventListener('click', () => {
  appState.mirror.horizontal = !appState.mirror.horizontal;
  syncUI();
});
dom.toggleMirrorV.addEventListener('click', () => {
  appState.mirror.vertical = !appState.mirror.vertical;
  syncUI();
});
dom.toggleRotate180.addEventListener('click', () => {
  appState.mirror.rotate180 = !appState.mirror.rotate180;
  syncUI();
});

// 1.3 Spatial Offset & Zoom
dom.sliderZoom.addEventListener('input', () => {
  appState.offset.zoom = Number(dom.sliderZoom.value);
  syncUI();
});
dom.sliderOffsetX.addEventListener('input', () => {
  appState.offset.x = Number(dom.sliderOffsetX.value);
  syncUI();
});
dom.sliderOffsetY.addEventListener('input', () => {
  appState.offset.y = Number(dom.sliderOffsetY.value);
  syncUI();
});
dom.btnCenterOffset.addEventListener('click', () => {
  appState.offset.zoom = 1.0;
  appState.offset.x = 0;
  appState.offset.y = 0;
  syncUI();
});

// 2.1 Motion Echo
dom.toggleEcho.addEventListener('change', () => {
  appState.echo.enabled = dom.toggleEcho.checked;
  if (appState.echo.enabled && appState.echo.intensity === 0) {
    appState.echo.intensity = 65;
  }
  syncUI();
});
dom.sliderEcho.addEventListener('input', () => {
  const val = Number(dom.sliderEcho.value);
  appState.echo.intensity = val;
  if (val > 0 && !appState.echo.enabled) {
    appState.echo.enabled = true;
  }
  syncUI();
});

// 2.2 Stroboscope
dom.toggleStrobe.addEventListener('change', () => {
  appState.strobe.enabled = dom.toggleStrobe.checked;
  syncUI();
});
dom.sliderStrobe.addEventListener('input', () => {
  appState.strobe.fps = Number(dom.sliderStrobe.value);
  if (!appState.strobe.enabled) {
    appState.strobe.enabled = true;
  }
  syncUI();
});

// 3.1 Virtual Hand Overlay
dom.toggleHand.addEventListener('change', () => {
  appState.hand.enabled = dom.toggleHand.checked;
  maybeInitHandTracker();
  syncUI();
});

for (const btn of dom.handStyleButtons) {
  btn.addEventListener('click', () => {
    appState.hand.style = btn.dataset.style;
    if (!appState.hand.enabled) {
      appState.hand.enabled = true;
      maybeInitHandTracker();
    }
    syncUI();
  });
}

dom.sliderHandOffset.addEventListener('input', () => {
  appState.hand.offsetCm = Number(dom.sliderHandOffset.value);
  if (!appState.hand.enabled) {
    appState.hand.enabled = true;
    maybeInitHandTracker();
  }
  syncUI();
});

// 3.2 Invisibility Cloak
dom.toggleCloak.addEventListener('change', () => {
  appState.cloak.enabled = dom.toggleCloak.checked;
  maybeInitHandTracker();
  if (appState.cloak.enabled && !appState.hasBackground) {
    showToast('Capturez le fond sans la main pour activer la gomme', 2600);
  }
  syncUI();
});

dom.toggleCloakMotion.addEventListener('change', () => {
  appState.cloak.motionMode = dom.toggleCloakMotion.checked;
  maybeInitHandTracker();
  syncUI();
  showToast(
    appState.cloak.motionMode
      ? 'Mode gomme par mouvement (GPU)'
      : 'Mode gomme IA (détection main)'
  );
});

dom.sliderCloakSensitivity.addEventListener('input', () => {
  appState.cloak.sensitivity = Number(dom.sliderCloakSensitivity.value);
  syncUI();
});

/* ==========================================================================
   Lifecycle & Orientation Resize
   ========================================================================== */

window.addEventListener('resize', () => {
  if (pipeline) pipeline.resizeCanvas();
});

window.addEventListener('pagehide', () => {
  window.clearInterval(countdownTimer);
  cancelAnimationFrame(rafId);
  cameraManager.stop();
  wakeLock.disable();
  handTracker.dispose();
});

syncUI();
