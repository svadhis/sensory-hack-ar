/**
 * Mobile-first camera stream manager (Android Chrome optimized).
 * Always stops active tracks before switching cameras to avoid Android NotReadableError.
 */

export class CameraManager {
  /**
   * @param {HTMLVideoElement} videoEl
   */
  constructor(videoEl) {
    this.videoEl = videoEl;
    this.stream = null;
    this.facingMode = 'environment';
  }

  /**
   * Start or switch camera stream.
   * @param {'environment' | 'user'} facingMode
   */
  async start(facingMode = 'environment') {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      if (!window.isSecureContext) {
        throw new Error(
          "L'accès caméra nécessite une connexion HTTPS sécurisée."
        );
      }
      throw new Error(
        "Ce navigateur ne supporte pas l'accès à la caméra (getUserMedia indisponible)."
      );
    }

    // Release existing tracks first (critical on Android devices)
    this.stop();
    this.facingMode = facingMode;

    const preferredConstraints = {
      audio: false,
      video: {
        facingMode: { ideal: facingMode },
        width: { ideal: 640, max: 1280 },
        height: { ideal: 480, max: 720 },
        frameRate: { ideal: 30, max: 60 },
      },
    };

    try {
      this.stream = await navigator.mediaDevices.getUserMedia(preferredConstraints);
    } catch (primaryErr) {
      // Fallback to minimal constraints if facingMode/resolution is rejected
      if (
        primaryErr.name === 'OverconstrainedError' ||
        primaryErr.name === 'ConstraintNotSatisfiedError'
      ) {
        this.stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: true,
        });
      } else {
        throw new Error(this._formatError(primaryErr));
      }
    }

    this.videoEl.srcObject = this.stream;
    this.videoEl.setAttribute('playsinline', '');
    this.videoEl.muted = true;

    await new Promise((resolve, reject) => {
      const onLoaded = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error('Impossible de démarrer le flux vidéo.'));
      };
      const cleanup = () => {
        this.videoEl.removeEventListener('loadedmetadata', onLoaded);
        this.videoEl.removeEventListener('error', onError);
      };

      if (this.videoEl.readyState >= 1 && this.videoEl.videoWidth > 0) {
        resolve();
        return;
      }
      this.videoEl.addEventListener('loadedmetadata', onLoaded, { once: true });
      this.videoEl.addEventListener('error', onError, { once: true });
    });

    try {
      await this.videoEl.play();
    } catch {
      throw new Error("Impossible de lancer la lecture du flux caméra.");
    }

    return {
      width: this.videoEl.videoWidth,
      height: this.videoEl.videoHeight,
      facingMode: this.facingMode,
    };
  }

  /**
   * Toggle between back ('environment') and front ('user') cameras.
   */
  async toggleFacing() {
    const nextFacing = this.facingMode === 'environment' ? 'user' : 'environment';
    return this.start(nextFacing);
  }

  /**
   * Stop all tracks cleanly.
   */
  stop() {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    this.videoEl.srcObject = null;
  }

  _formatError(err) {
    switch (err?.name) {
      case 'NotAllowedError':
      case 'PermissionDeniedError':
        return "Permission caméra refusée. Autorisez la caméra dans les paramètres du navigateur puis réessayez.";
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return "Aucune caméra détectée sur cet appareil. Utilisez le mode simulation pour tester les filtres.";
      case 'NotReadableError':
      case 'TrackStartError':
        return "La caméra est déjà utilisée par une autre application. Fermez-la puis réessayez.";
      case 'SecurityError':
        return "Accès caméra bloqué par le contexte de sécurité (HTTPS requis).";
      default:
        return err?.message || "Erreur inattendue lors de l'activation de la caméra.";
    }
  }
}
