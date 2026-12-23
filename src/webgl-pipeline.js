/**
 * Modular WebGL2 visual processing pipeline for sensory attenuation experiments.
 *
 * Fixed processing order for combinable Level 1 & Level 2 effects:
 *   1. Source capture -> Dynamic Timestamp Ring Buffer (1.1 Temporal Delay)
 *   2. Frame Hold Latch -> Hold FBO (2.2 Stroboscope / Frame Drop)
 *   3. Ping-Pong Blend -> Echo FBOs (2.1 Motion Echo / Ghost Arm)
 *   4. Final Display Pass -> Aspect Cover + Offset X/Y + Zoom + Rotation 180° + Mirror H/V
 */

const MAX_RING_SLOTS = 56; // Covers 800ms at 60 FPS with safety margin

const FULLSCREEN_VERT_SRC = `#version 300 es
out vec2 vUv;
void main() {
  // Fullscreen triangle without vertex buffers
  vec2 pos = vec2(
    float((gl_VertexID & 1) << 2) - 1.0,
    float((gl_VertexID & 2) << 1) - 1.0
  );
  vUv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

const COPY_FRAG_SRC = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uSource;
out vec4 fragColor;
void main() {
  fragColor = texture(uSource, vUv);
}
`;

const ECHO_FRAG_SRC = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uCurrent;
uniform sampler2D uPrevEcho;
uniform float uPersistence;
out vec4 fragColor;
void main() {
  vec4 curr = texture(uCurrent, vUv);
  vec4 prev = texture(uPrevEcho, vUv);
  fragColor = mix(curr, prev, uPersistence);
}
`;

const DISPLAY_FRAG_SRC = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uSource;
uniform float uCanvasAspect;
uniform float uSourceAspect;
uniform float uZoom;
uniform vec2 uOffset;
uniform float uMirrorH;
uniform float uMirrorV;
uniform float uRotate180;
out vec4 fragColor;

void main() {
  vec2 p = vUv - 0.5;

  // 1. Pan offset in viewport coordinates (+X right, +Y down)
  p -= vec2(uOffset.x, -uOffset.y);

  // 2. Optical zoom around viewport center
  p /= max(uZoom, 1.0);

  // 3. Rotation 180 deg
  if (uRotate180 > 0.5) {
    p = -p;
  }

  // 4. Mirror H / V
  if (uMirrorH > 0.5) {
    p.x = -p.x;
  }
  if (uMirrorV > 0.5) {
    p.y = -p.y;
  }

  // 5. Aspect-preserving cover fit
  if (uCanvasAspect > uSourceAspect) {
    p.y *= uSourceAspect / uCanvasAspect;
  } else {
    p.x *= uCanvasAspect / uSourceAspect;
  }

  vec2 uv = p + 0.5;

  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    fragColor = vec4(0.043, 0.047, 0.055, 1.0);
    return;
  }

  fragColor = texture(uSource, uv);
}
`;

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Shader compilation failed: ${info}`);
  }
  return shader;
}

function createProgram(gl, vertSrc, fragSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`Program link failed: ${info}`);
  }
  return program;
}

function createTexture(gl, width, height) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  if (width > 0 && height > 0) {
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      width,
      height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null
    );
  }
  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}

function createFramebufferTarget(gl, width, height) {
  const tex = createTexture(gl, width, height);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    tex,
    0
  );
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { fbo, tex };
}

export class WebGLPipeline {
  /**
   * @param {HTMLCanvasElement} canvas
   */
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });

    if (!gl) {
      throw new Error('WebGL2 non supporté par ce navigateur.');
    }

    this.gl = gl;
    this.sourceWidth = 0;
    this.sourceHeight = 0;

    // Empty VAO required by WebGL2 core profile for vertex-less fullscreen triangle
    this.vao = gl.createVertexArray();

    // Programs
    this.copyProgram = createProgram(gl, FULLSCREEN_VERT_SRC, COPY_FRAG_SRC);
    this.echoProgram = createProgram(gl, FULLSCREEN_VERT_SRC, ECHO_FRAG_SRC);
    this.displayProgram = createProgram(gl, FULLSCREEN_VERT_SRC, DISPLAY_FRAG_SRC);

    // Uniform locations
    this.copyLocs = {
      uSource: gl.getUniformLocation(this.copyProgram, 'uSource'),
    };
    this.echoLocs = {
      uCurrent: gl.getUniformLocation(this.echoProgram, 'uCurrent'),
      uPrevEcho: gl.getUniformLocation(this.echoProgram, 'uPrevEcho'),
      uPersistence: gl.getUniformLocation(this.echoProgram, 'uPersistence'),
    };
    this.displayLocs = {
      uSource: gl.getUniformLocation(this.displayProgram, 'uSource'),
      uCanvasAspect: gl.getUniformLocation(this.displayProgram, 'uCanvasAspect'),
      uSourceAspect: gl.getUniformLocation(this.displayProgram, 'uSourceAspect'),
      uZoom: gl.getUniformLocation(this.displayProgram, 'uZoom'),
      uOffset: gl.getUniformLocation(this.displayProgram, 'uOffset'),
      uMirrorH: gl.getUniformLocation(this.displayProgram, 'uMirrorH'),
      uMirrorV: gl.getUniformLocation(this.displayProgram, 'uMirrorV'),
      uRotate180: gl.getUniformLocation(this.displayProgram, 'uRotate180'),
    };

    // Ring buffer state
    this.ringSlots = [];
    this.estimatedFps = 30;
    this.lastRenderTime = 0;

    // Strobe hold FBO
    this.holdTarget = null;
    this.holdInitialized = false;
    this.lastStrobeLatchTime = 0;

    // Echo ping-pong FBOs
    this.echoTargets = [null, null];
    this.echoReadIndex = 0;
    this.echoInitialized = false;

    // Ensure uploaded video/canvas frames use OpenGL bottom-left origin
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  }

  /**
   * Sync canvas pixel buffer with viewport CSS size and DPR (capped at 2 for mobile performance).
   */
  resizeCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const displayWidth = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const displayHeight = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== displayWidth || this.canvas.height !== displayHeight) {
      this.canvas.width = displayWidth;
      this.canvas.height = displayHeight;
    }
  }

  /**
   * Reset all GPU buffers when camera source dimensions change (e.g. camera switch or rotation).
   */
  resetBuffers(width, height) {
    const gl = this.gl;

    for (const slot of this.ringSlots) {
      gl.deleteTexture(slot.tex);
    }
    this.ringSlots = [];

    if (this.holdTarget) {
      gl.deleteFramebuffer(this.holdTarget.fbo);
      gl.deleteTexture(this.holdTarget.tex);
      this.holdTarget = null;
    }

    for (let i = 0; i < 2; i++) {
      if (this.echoTargets[i]) {
        gl.deleteFramebuffer(this.echoTargets[i].fbo);
        gl.deleteTexture(this.echoTargets[i].tex);
        this.echoTargets[i] = null;
      }
    }

    this.sourceWidth = width;
    this.sourceHeight = height;
    this.holdInitialized = false;
    this.lastStrobeLatchTime = 0;
    this.echoInitialized = false;
    this.echoReadIndex = 0;

    if (width > 0 && height > 0) {
      this.holdTarget = createFramebufferTarget(gl, width, height);
      this.echoTargets[0] = createFramebufferTarget(gl, width, height);
      this.echoTargets[1] = createFramebufferTarget(gl, width, height);
    }
  }

  /**
   * Upload the current frame into the dynamic timestamp ring buffer.
   * @param {HTMLVideoElement | HTMLCanvasElement} source
   * @param {number} now
   * @param {number} effectiveDelayMs
   */
  _captureFrameToRing(source, now, effectiveDelayMs) {
    const gl = this.gl;

    // Determine how many texture slots we need for the requested delay
    const desiredCapacity =
      effectiveDelayMs <= 0
        ? 1
        : Math.min(
            MAX_RING_SLOTS,
            Math.max(4, Math.ceil(((effectiveDelayMs + 160) / 1000) * Math.max(30, this.estimatedFps)))
          );

    // Shrink surplus textures only if delay was disabled to free VRAM gracefully
    if (desiredCapacity === 1 && this.ringSlots.length > 4) {
      while (this.ringSlots.length > 1) {
        const removed = this.ringSlots.pop();
        gl.deleteTexture(removed.tex);
      }
    }

    let slot;
    if (this.ringSlots.length < desiredCapacity) {
      slot = {
        tex: createTexture(gl, this.sourceWidth, this.sourceHeight),
        timestamp: now,
      };
      this.ringSlots.push(slot);
    } else {
      // Overwrite oldest timestamped slot
      let oldest = this.ringSlots[0];
      for (let i = 1; i < this.ringSlots.length; i++) {
        if (this.ringSlots[i].timestamp < oldest.timestamp) {
          oldest = this.ringSlots[i];
        }
      }
      slot = oldest;
      slot.timestamp = now;
    }

    gl.bindTexture(gl.TEXTURE_2D, slot.tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /**
   * Find the texture in the ring buffer closest to (now - delayMs).
   * @param {number} now
   * @param {number} effectiveDelayMs
   */
  _selectDelayedTexture(now, effectiveDelayMs) {
    if (this.ringSlots.length === 0) return null;
    if (effectiveDelayMs <= 0 || this.ringSlots.length === 1) {
      // Return newest slot
      let newest = this.ringSlots[0];
      for (let i = 1; i < this.ringSlots.length; i++) {
        if (this.ringSlots[i].timestamp > newest.timestamp) {
          newest = this.ringSlots[i];
        }
      }
      return newest.tex;
    }

    const targetTime = now - effectiveDelayMs;
    let best = this.ringSlots[0];
    let bestDiff = Math.abs(best.timestamp - targetTime);

    for (let i = 1; i < this.ringSlots.length; i++) {
      const diff = Math.abs(this.ringSlots[i].timestamp - targetTime);
      if (diff < bestDiff) {
        best = this.ringSlots[i];
        bestDiff = diff;
      }
    }
    return best.tex;
  }

  /**
   * Copy a texture into an FBO target.
   */
  _copyTextureToFbo(sourceTex, targetFbo) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
    gl.viewport(0, 0, this.sourceWidth, this.sourceHeight);
    gl.useProgram(this.copyProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sourceTex);
    gl.uniform1i(this.copyLocs.uSource, 0);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /**
   * Execute one full frame of the modular filter pipeline.
   *
   * @param {HTMLVideoElement | HTMLCanvasElement} source
   * @param {number} srcWidth
   * @param {number} srcHeight
   * @param {number} now - performance.now()
   * @param {object} state - current filter parameters
   */
  render(source, srcWidth, srcHeight, now, state) {
    if (srcWidth <= 0 || srcHeight <= 0) return;

    this.resizeCanvas();

    if (srcWidth !== this.sourceWidth || srcHeight !== this.sourceHeight) {
      this.resetBuffers(srcWidth, srcHeight);
    }

    // Track smoothed frame delta for framerate-independent echo & ring sizing
    const rawDt = this.lastRenderTime > 0 ? now - this.lastRenderTime : 33.33;
    const dt = Math.min(100, Math.max(8, rawDt));
    this.lastRenderTime = now;
    const instFps = 1000 / dt;
    this.estimatedFps = this.estimatedFps * 0.9 + instFps * 0.1;

    // 1. Capture live frame & pick delayed frame (1.1 Temporal Delay)
    const effectiveDelayMs = state.delay.enabled ? state.delay.ms : 0;
    this._captureFrameToRing(source, now, effectiveDelayMs);
    let currentTex = this._selectDelayedTexture(now, effectiveDelayMs);
    if (!currentTex) return;

    // 2. Stroboscope / Frame Drop (2.2) — latch into dedicated FBO so ring writes never corrupt hold
    if (state.strobe.enabled) {
      const intervalMs = 1000 / Math.max(2, Math.min(30, state.strobe.fps));
      if (!this.holdInitialized || now - this.lastStrobeLatchTime >= intervalMs) {
        this._copyTextureToFbo(currentTex, this.holdTarget.fbo);
        this.holdInitialized = true;
        this.lastStrobeLatchTime = now;
      }
      currentTex = this.holdTarget.tex;
    } else {
      this.holdInitialized = false;
    }

    // 3. Motion Echo / Ghost Arm (2.1) — ping-pong FBO persistence
    const echoIntensity = state.echo.enabled ? state.echo.intensity / 100 : 0;
    if (echoIntensity > 0.005) {
      if (!this.echoInitialized) {
        this._copyTextureToFbo(currentTex, this.echoTargets[this.echoReadIndex].fbo);
        this.echoInitialized = true;
      } else {
        const gl = this.gl;
        const writeIndex = 1 - this.echoReadIndex;
        const prevTex = this.echoTargets[this.echoReadIndex].tex;
        const destFbo = this.echoTargets[writeIndex].fbo;

        // Normalize decay rate to 30 FPS reference so visual trail feels consistent on 60Hz+ screens
        const normalizedPersistence = Math.pow(echoIntensity, dt / 33.333);

        gl.bindFramebuffer(gl.FRAMEBUFFER, destFbo);
        gl.viewport(0, 0, this.sourceWidth, this.sourceHeight);
        gl.useProgram(this.echoProgram);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, currentTex);
        gl.uniform1i(this.echoLocs.uCurrent, 0);

        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, prevTex);
        gl.uniform1i(this.echoLocs.uPrevEcho, 1);

        gl.uniform1f(this.echoLocs.uPersistence, normalizedPersistence);

        gl.bindVertexArray(this.vao);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);

        this.echoReadIndex = writeIndex;
      }
      currentTex = this.echoTargets[this.echoReadIndex].tex;
    } else {
      this.echoInitialized = false;
    }

    // 4. Final Display Pass — Mirror/Rotate (1.2) + Zoom/Offset (1.3) + Cover Fit
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.displayProgram);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, currentTex);
    gl.uniform1i(this.displayLocs.uSource, 0);

    gl.uniform1f(this.displayLocs.uCanvasAspect, this.canvas.width / this.canvas.height);
    gl.uniform1f(this.displayLocs.uSourceAspect, this.sourceWidth / this.sourceHeight);
    gl.uniform1f(this.displayLocs.uZoom, state.offset.zoom);
    gl.uniform2f(this.displayLocs.uOffset, state.offset.x / 100, state.offset.y / 100);
    gl.uniform1f(this.displayLocs.uMirrorH, state.mirror.horizontal ? 1.0 : 0.0);
    gl.uniform1f(this.displayLocs.uMirrorV, state.mirror.vertical ? 1.0 : 0.0);
    gl.uniform1f(this.displayLocs.uRotate180, state.mirror.rotate180 ? 1.0 : 0.0);

    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /**
   * Release GPU resources cleanly.
   */
  dispose() {
    this.resetBuffers(0, 0);
    const gl = this.gl;
    gl.deleteProgram(this.copyProgram);
    gl.deleteProgram(this.echoProgram);
    gl.deleteProgram(this.displayProgram);
    gl.deleteVertexArray(this.vao);
  }
}
