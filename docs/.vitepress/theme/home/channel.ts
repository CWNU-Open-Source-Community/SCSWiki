import { withBase } from 'vitepress';

// Only start when the page can play the film. Deep links skip the intro in HomePage.
export function playIntro(content: HTMLElement, replay = false) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const key = 'scswiki.channel.seen.v2';
  if (!replay) {
    if (reduced.matches) return;
    try {
      if (sessionStorage.getItem(key)) return;
    } catch {
      return;
    }
  }
  const video = document.createElement('video');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { alpha: true });
  if (!context || !video.canPlayType('video/mp4')) return;
  const ctx = context;
  const intro = document.createElement('dialog');
  intro.className = 'scs-intro';
  const skip = document.createElement('button');
  const sound = document.createElement('button');
  sound.type = 'button';
  sound.className = 'air-sound';
  const narrow = innerWidth / innerHeight < 1;
  const tune = 1170;
  const events = new AbortController();
  const { signal } = events;
  let running = true,
    raf = 0,
    timeout: number;
  intro.setAttribute('aria-label', 'SCSWiki 进站动画');
  const contain = innerWidth / innerHeight < 0.38 || innerWidth / innerHeight > 1.99;
  if (contain) video.style.objectFit = 'contain';
  skip.type = 'button';
  skip.textContent = '跳过动画';
  skip.className = 'air-skip';
  intro.append(video, canvas, skip, sound);
  document.body.append(intro);
  intro.showModal();
  function finish() {
    if (!running) return;
    running = false;
    cancelAnimationFrame(raf);
    stopFX();
    clearTimeout(timeout);
    events.abort();
    video.pause();
    intro.close();
    intro.remove();
  }
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  let ac: AudioContext | null = null,
    lockAnimation: Animation | null = null;
  function stopFX() {
    lockAnimation?.cancel();
    lockAnimation = null;
    if (ac) {
      ac.close().catch(() => {});
      ac = null;
    }
  }
  function showAudio(enabled: boolean) {
    sound.setAttribute('aria-pressed', String(enabled));
    sound.setAttribute('aria-label', enabled ? '关闭换台音效' : '开启换台音效');
    sound.textContent = enabled ? '关闭音效' : '开启音效';
  }
  showAudio(false);
  sound.hidden = !window.AudioContext;
  sound.addEventListener('click', () => {
    if (ac) {
      ac.close().catch(() => {});
      ac = null;
      showAudio(false);
      return;
    }
    try {
      ac = new AudioContext();
      const current = ac;
      ac.resume().catch(() => {
        if (ac === current) {
          ac = null;
          showAudio(false);
        }
      });
      showAudio(true);
    } catch {
      showAudio(false);
    }
  });
  const hold = 185;
  function tuneSound() {
    if (!ac || ac.state !== 'running') return;
    const now = ac.currentTime + hold / 1000,
      s = tune / 1000;
    const noise = ac.createBuffer(1, Math.ceil(ac.sampleRate * 0.6 * s), ac.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    for (const [offset, length, hz, level] of [
      [0.116, 0.042, 740, 0.16],
      [0.143, 0.023, 2550, 0.09],
      [0.176, 0.444, 2900, 0.042],
      [0.584, 0.025, 1120, 0.071],
    ]) {
      const t = now + offset * s;
      const src = ac.createBufferSource(),
        filter = ac.createBiquadFilter(),
        amp = ac.createGain();
      src.buffer = noise;
      filter.type = 'bandpass';
      filter.frequency.value = hz;
      filter.Q.value = length > 0.1 ? 0.57 : 2.6;
      amp.gain.setValueAtTime(0, t);
      amp.gain.linearRampToValueAtTime(level, t + Math.min(0.004, length * s * 0.1));
      if (length > 0.1) amp.gain.setValueAtTime(level, t + 0.21 * s);
      amp.gain.exponentialRampToValueAtTime(0.0001, t + length * s);
      src.connect(filter).connect(amp).connect(ac.destination);
      src.start(t, 0, length * s);
    }
  }
  // TV channel change. Only the tube loses sync before the new signal takes over.
  function tuneChannel() {
    if (!running) return;
    const W = intro.clientWidth,
      H = intro.clientHeight;
    if (!W || !H || !video.videoWidth) {
      finish();
      return;
    }
    const dpr = Math.min(devicePixelRatio || 1, 1.45);
    const w = (canvas.width = Math.round(W * dpr)),
      h = (canvas.height = Math.round(H * dpr));
    const fit = (contain ? Math.min : Math.max)(w / video.videoWidth, h / video.videoHeight);
    const vw = fit * video.videoWidth,
      vh = fit * video.videoHeight;
    const x0 = (w - vw) / 2,
      y0 = (h - vh) / 2;
    const screen = narrow
      ? [0.093, 0.5 - (0.3 * vw) / vh, 0.816, (0.6 * vw) / vh]
      : [0.163, 0.222, 0.674, 0.555];
    const sx = x0 + screen[0] * vw,
      sy = y0 + screen[1] * vh,
      sw = screen[2] * vw,
      sh = screen[3] * vh;
    const centerX = sx + sw / 2,
      centerY = sy + sh / 2;
    const full = Math.max(w / sw, h / sh) * 1.055;
    const layer = (ww: number, hh: number) => {
      const b = document.createElement('canvas');
      b.width = Math.round(ww);
      b.height = Math.round(hh);
      const result = b.getContext('2d');
      if (!result) throw new Error('Canvas 2D unavailable');
      return result;
    };
    const still = layer(w, h),
      tube = layer(sw, sh);
    still.fillStyle = '#101010';
    still.fillRect(0, 0, w, h);
    still.drawImage(video, x0, y0, vw, vh);
    tube.drawImage(still.canvas, sx, sy, sw, sh, 0, 0, sw, sh);
    // The terminal cursor prints the greeting as the channel changes.
    tube.fillStyle = '#151515';
    tube.fillRect(0.097 * sw, 0.859 * sh, 0.107 * sw, 0.067 * sh);
    tube.font = '700 ' + Math.round(sh * 0.067) + 'px Consolas,monospace';
    tube.fillStyle = '#f7f7f7';
    tube.fillText('Hello, CWNU!', sw * 0.112, sh * 0.884);
    let seed = 23927;
    const rng = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
    const grain = layer(720, 434);
    const buf = grain.createImageData(720, 434);
    const lum = new Uint32Array(buf.data.buffer);
    for (let i = 0; i < lum.length; i++) {
      const l = 12 + Math.floor((rng() * 0.8 + rng() * 0.2) * 223);
      lum[i] = (0xff000000 | (l * 65793)) >>> 0;
    }
    grain.putImageData(buf, 0, 0);
    const lines = layer(3, Math.max(3, Math.round(3 * dpr)));
    lines.fillStyle = '#000';
    lines.fillRect(0, 0, 3, 1);
    const scan = ctx.createPattern(lines.canvas, 'repeat');
    const ramp = (a: number, b: number, t: number) => {
      const q = clamp((t - a) / (b - a));
      return q * q * (3 - 2 * q);
    };
    const snow = (
      left: number,
      top: number,
      width: number,
      height: number,
      alpha: number,
      thin = false,
    ) => {
      if (alpha <= 0.005 || height < 1) return;
      const sx0 = Math.floor(rng() * 167),
        sy0 = Math.floor(rng() * 97);
      ctx.globalAlpha = Math.min(1, alpha);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(
        grain.canvas,
        sx0,
        sy0,
        512,
        thin ? Math.max(2, Math.min(64, height * 0.5)) : 310,
        left,
        top,
        width,
        height,
      );
      ctx.imageSmoothingEnabled = true;
      ctx.globalAlpha = 1;
    };
    const band = (y: number, b: number, power: number) => {
      const fade = ctx.createLinearGradient(0, y - b, 0, y + b);
      fade.addColorStop(0, '#0000');
      fade.addColorStop(0.42, '#090909ad');
      fade.addColorStop(0.51, '#000e');
      fade.addColorStop(0.53, '#eeeeeed4');
      fade.addColorStop(0.64, '#c5c5c55a');
      fade.addColorStop(1, '#fff0');
      ctx.globalAlpha = power;
      ctx.fillStyle = fade;
      ctx.fillRect(0, y - b, w, b * 2);
      ctx.globalAlpha = 1;
      snow(0, y - b * 0.18, w, b * 0.5, power * 0.85, true);
    };
    function osd(label: string, x: number, y: number, size: number, alpha: number) {
      ctx.save();
      ctx.font = 'bold ' + Math.round(size) + 'px Consolas,monospace';
      ctx.textBaseline = 'top';
      ctx.globalAlpha = alpha;
      ctx.fillStyle = '#111c';
      ctx.fillRect(x - size * 0.24, y - size * 0.17, size * 3.47, size * 1.22);
      ctx.fillStyle = '#fffcf3';
      ctx.shadowColor = '#fcad67';
      ctx.shadowBlur = 0.08 * size;
      ctx.fillText(label, x, y);
      ctx.restore();
    }
    const t0 = performance.now() + hold;
    tuneSound();
    if (!reduced.matches) {
      lockAnimation = content.animate(
        [
          { transform: 'none', offset: 0 },
          { transform: 'translate3d(0,-5%,0) scale(1.13)', filter: 'grayscale(1)', offset: 0.45 },
          {
            transform: 'translate3d(-1%,2.3%,0) scale(1.06)',
            filter: 'grayscale(.8)',
            offset: 0.57,
          },
          {
            transform: 'translate3d(.9%,-1.2%,0) scale(1.042)',
            filter: 'grayscale(.35)',
            offset: 0.65,
          },
          {
            transform: 'translate3d(-.2%,.45%,0) scale(1.012)',
            filter: 'grayscale(0)',
            offset: 0.72,
          },
          { transform: 'none', filter: 'none', offset: 0.84 },
          { transform: 'none', filter: 'none', offset: 1 },
        ],
        { duration: tune, delay: hold, easing: 'linear' },
      );
    }
    ctx.drawImage(still.canvas, 0, 0);
    video.style.visibility = 'hidden';
    function sweep(now: number) {
      if (!running) return;
      const p = clamp((now - t0) / tune);
      const controls = 1 - ramp(0.43, 0.62, p);
      skip.style.opacity = sound.style.opacity = String(controls);
      const roll = ramp(0.106, 0.333, p);
      const lock = ramp(0.49, 0.75, p);
      const burst = ramp(0.145, 0.334, p) * (1 - lock);
      const advance = ramp(0.244, 0.492, p);
      const zoom = 1 + advance * (full - 1);
      const tw = sw * zoom,
        th = sh * zoom;
      const midX = centerX + (w / 2 - centerX) * advance,
        midY = centerY + (h / 2 - centerY) * advance;
      const left = midX - tw / 2,
        top = midY - th / 2;
      ctx.clearRect(0, 0, w, h);
      if (advance < 1)
        ctx.drawImage(
          still.canvas,
          midX - centerX * zoom,
          midY - centerY * zoom,
          w * zoom,
          h * zoom,
        );
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(left, top, tw, th, Math.min(tw, th) * 0.024);
      ctx.clip();
      if (p < 0.49) {
        ctx.fillStyle = '#101014';
        ctx.fillRect(left, top, tw, th);
        if (p < 0.34) {
          const step = Math.max(2, Math.round(th / 174));
          const loss = ramp(0.072, 0.258, p);
          ctx.globalAlpha = 1 - ramp(0.232, 0.331, p);
          for (let j = 0; j < Math.ceil(th); j += step) {
            const t = j / th;
            const n = (t + roll * 0.914) % 1;
            const wave = Math.sin(8 * t + 52 * p) * 0.024 + Math.sin(29 * t - 47 * p) * 0.007;
            const tear = Math.exp(-Math.pow((t - (p * 6.4 - 0.626)) / 0.058, 2)) * 0.21;
            const dx = (wave + tear + (rng() - 0.5) * 0.013) * loss * tw;
            const y1 = top + j;
            const srcY = n * tube.canvas.height;
            const srcH = Math.min((step + 0.6) / zoom, tube.canvas.height - srcY);
            if (srcH > 0.01)
              ctx.drawImage(
                tube.canvas,
                0,
                srcY,
                tube.canvas.width,
                srcH,
                left + dx,
                y1,
                tw,
                step + 0.5,
              );
          }
          ctx.globalAlpha = 1;
          if (p < 0.224)
            osd(
              'CH 01',
              left + tw * 0.72,
              top + th * 0.065,
              th * 0.073,
              ramp(-0.145, -0.09, (now - t0) / tune) * (1 - ramp(0.156, 0.223, p)),
            );
        }
      }
      const residual = 1 - ramp(0.62, 0.965, p);
      snow(left, top, tw, th, Math.min(1, 0.013 + burst * 1.13) * residual);
      if (p > 0.105 && p < 0.724) {
        for (let i = 0; i < 8; i++) {
          const lineY = top + th * rng(),
            height = (0.002 + 0.012 * rng()) * th;
          snow(left, lineY, tw, height, (0.28 + 0.6 * rng()) * burst, true);
        }
        const position = ((p - 0.109) * 3.9) % 1;
        band(top + position * th, th * 0.103, ramp(0.1, 0.18, p) * residual);
      }
      if (p > 0.494 && p < 0.88) {
        const v = ramp(0.494, 0.851, p);
        band((-0.13 + 1.37 * v) * h, 0.107 * h, (1 - ramp(0.7, 0.88, p)) * 0.9);
        for (let i = 0; i < 5; i++)
          snow(0, h * (v + 0.017 * (rng() - 0.5)), w, (1 + 3 * rng()) * dpr, 0.59 * residual, true);
      }
      if (p > 0.425)
        osd(
          'CH 02',
          w * 0.039,
          h * 0.058,
          Math.min(w * 0.062, h * 0.062),
          ramp(0.425, 0.49, p) * (1 - ramp(0.765, 0.925, p)),
        );
      ctx.globalAlpha = residual * (0.16 + 0.15 * burst);
      ctx.fillStyle = scan ?? 'transparent';
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
      if (p < 1) raf = requestAnimationFrame(sweep);
      else finish();
    }
    raf = requestAnimationFrame(sweep);
  }
  skip.addEventListener('click', finish, { signal });
  intro.addEventListener('cancel', finish, { signal });
  window.addEventListener('orientationchange', finish, { signal });
  reduced.addEventListener(
    'change',
    (e) => {
      if (e.matches) finish();
    },
    { signal },
  );
  video.addEventListener(
    'ended',
    () => {
      try {
        tuneChannel();
      } catch (error) {
        finish();
        console.warn('无法读取进站画面', error);
      }
    },
    { signal },
  );
  video.addEventListener('error', finish, { signal });
  video.addEventListener(
    'playing',
    () => {
      try {
        sessionStorage.setItem(key, '1');
      } catch {
        /* Private browsing can disable storage. */
      }
    },
    { once: true, signal },
  );
  video.muted = true;
  video.playsInline = true;
  video.src = withBase(narrow ? '/home/mobile.mp4' : '/home/desktop.mp4');
  timeout = window.setTimeout(finish, 6500);
  video.play().catch(finish);
  return finish;
}
