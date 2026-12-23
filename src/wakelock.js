/**
 * Screen Wake Lock controller.
 * Keeps the smartphone display awake while both hands are occupied during the experiment.
 */

export class WakeLockController {
  constructor() {
    this.sentinel = null;
    this.active = false;
    this._onVisibilityChange = this._handleVisibilityChange.bind(this);
  }

  async enable() {
    this.active = true;
    document.addEventListener('visibilitychange', this._onVisibilityChange);
    await this._request();
  }

  async disable() {
    this.active = false;
    document.removeEventListener('visibilitychange', this._onVisibilityChange);
    if (this.sentinel) {
      try {
        await this.sentinel.release();
      } catch {
        // Ignore already released sentinel
      }
      this.sentinel = null;
    }
  }

  async _request() {
    if (!this.active || !('wakeLock' in navigator)) return;
    try {
      this.sentinel = await navigator.wakeLock.request('screen');
      this.sentinel.addEventListener('release', () => {
        this.sentinel = null;
      });
    } catch {
      // Silently ignore if battery saver or browser policy blocks wake lock
    }
  }

  _handleVisibilityChange() {
    if (this.active && document.visibilityState === 'visible') {
      this._request();
    }
  }
}
