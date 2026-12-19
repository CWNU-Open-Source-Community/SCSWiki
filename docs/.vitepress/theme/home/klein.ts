export type Tone = 'silver' | 'graphite' | 'lilac';
type Drag = {
  id: number;
  x: number;
  y: number;
  time: number;
  vx: number;
  vy: number;
  touch: boolean;
  locked: boolean;
};
/**
 * SCSWiki · Klein bottle. One circuit around the swept surface reverses
 * the transverse coordinate. Two circuits return a sample to its starting point.
 * No external renderer, files or network. Supply a labelled canvas with CSS dimensions.
 * Arrow keys rotate, Home restores the view, and Space toggles motion on the canvas.
 */
export function mountKlein(
  canvas: HTMLCanvasElement,
  toggle: HTMLButtonElement,
  reset: HTMLButtonElement,
) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const mainContext = canvas.getContext('2d', { alpha: false });
  const glint = document.createElement('canvas');
  const glow = glint.getContext('2d');
  const reflection = document.createElement('canvas');
  const reflectionContext = reflection.getContext('2d', { alpha: false });
  if (!mainContext || !glow || !reflectionContext) return null;
  const g = mainContext,
    soft = reflectionContext;
  const TAU = Math.PI * 2;
  let seed = 40771;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const bound = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
  const { cos, sin, abs, sqrt, hypot } = Math;
  const steps = 2048,
    period = steps * 2;
  // Start in the inner throat. Form the annular foot, shoulder, loop and return.
  // Controls are [horizontal position, elevation, radius].
  const arcs = [
    [
      [-0.73, -1.02, 0.392],
      [-0.73, -1.62, 0.392],
      [-0.73, -2.08, 0.625],
      [-0.73, -2.08, 1.012],
    ],
    [
      [-0.73, -2.08, 1.012],
      [-0.73, -2.08, 1.389],
      [-0.73, -1.74, 1.61],
      [-0.73, -1.1, 1.61],
    ],
    [
      [-0.73, -1.1, 1.61],
      [-0.73, -0.03, 1.61],
      [-0.73, 0.46, 0.422],
      [-0.73, 1.49, 0.422],
    ],
    [
      [-0.73, 1.49, 0.422],
      [-0.73, 2.23, 0.422],
      [-0.115, 2.72, 0.39],
      [0.612, 2.72, 0.39],
    ],
    [
      [0.612, 2.72, 0.39],
      [1.46, 2.72, 0.39],
      [1.99, 2.129, 0.395],
      [1.99, 1.455, 0.395],
    ],
    [
      [1.99, 1.455, 0.395],
      [1.99, 0.04, 0.395],
      [-0.73, 0.28, 0.392],
      [-0.73, -1.02, 0.392],
    ],
  ];
  const guide: { length: number; x: number; y: number; radius: number; a: number; b: number }[] =
    [];
  let length = 0;
  for (const [k, [p, q, r, s]] of arcs.entries()) {
    for (let i = 0; i <= 480; i++) {
      if (i === 0 && k) continue;
      const t = i / 480,
        v = 1 - t;
      const at = (j: number) =>
        p[j] * v * v * v + 3 * q[j] * t * v * v + 3 * r[j] * t * t * v + s[j] * t * t * t;
      const slope = (j: number) =>
        (q[j] - p[j]) * v * v + 2 * (r[j] - q[j]) * t * v + (s[j] - r[j]) * t * t;
      const x = at(0),
        y = at(1),
        radius = at(2);
      const twist = k <= 2 ? 0 : Math.atan2(-slope(0), slope(1));
      const a = radius * cos(twist),
        b = radius * sin(twist);
      const last = guide.at(-1);
      if (last) length += hypot(x - last.x, y - last.y, radius - last.radius);
      guide.push({ length, x, y, radius, a, b });
    }
  }
  // Tabulate at uniform arc length, then make a double cover with a reversed meridian.
  const vec = (n: number) => new Float32Array(n);
  const table = Array.from({ length: 5 }, () => vec(period));
  let ii = 1;
  for (let j = 0; j < steps; j++) {
    const at = (j * length) / steps;
    while (guide[ii].length < at) ii++;
    const a = guide[ii - 1],
      b = guide[ii],
      q = (at - a.length) / (b.length - a.length);
    for (const [i, key] of (['x', 'y', 'radius', 'a', 'b'] as const).entries()) {
      table[i][j] = a[key] * (1 - q) + b[key] * q;
      table[i][steps + j] = table[i][j] * (i < 3 ? 1 : -1);
    }
  }
  const [cx, cy, cr, ax, ay] = table;
  const streams = 70,
    per = 1064,
    count = streams * per;
  const phases = vec(count),
    velocity = vec(count),
    amplitude = vec(count),
    vx = vec(count),
    vz = vec(count);
  for (let k = 0; k < streams; k++) {
    const row = k * per,
      angle = (TAU * (k + random() * 0.24)) / streams;
    const rate = steps * (0.056 + 0.029 * random());
    const start = period * random();
    const core = k % 9 === 0;
    const multiplier = core ? 1.23 : 0.43 + random() * 0.63;
    for (let j = 0; j < per; j++) {
      const i = row + j;
      const d = (random() - 0.5) * (core ? 0.002 : 0.019);
      vx[i] = cos(angle + d);
      vz[i] = sin(angle + d);
      phases[i] = (start + (period * (j + random() * 0.82)) / per) % period;
      velocity[i] = rate;
      const s = random();
      amplitude[i] = multiplier * (0.42 + 1.07 * s * s + 0.95 * random() ** 12);
    }
  }
  const halo = Array.from({ length: 49 }, (_, i) => ({
    start: random() * period,
    rate: steps * (0.08 + 0.035 * random()),
    u: cos((TAU * i) / 49),
    v: sin((TAU * i) / 49),
    gain: 0.5 + 0.8 * random(),
  }));
  const px = vec(period),
    py = vec(period),
    pz = vec(period);
  const rx = vec(period),
    ry = vec(period),
    rz = vec(period);
  const tx = vec(period),
    ty = vec(period),
    tz = vec(period);
  // The response of brushed metal under broad, reflected strips of light.
  const fade = vec(period),
    shading = vec(1024);
  let modelScale = 1;
  for (let j = 0; j < 1024; j++) {
    const x = (j - 510) / 510;
    const band = (center: number, width: number) => Math.exp(-(((x - center) / width) ** 2));
    shading[j] =
      0.06 + 1.9 * band(0.27, 0.209) + 1.64 * band(-0.73, 0.179) + 1.16 * band(0.84, 0.115);
  }
  glint.width = glint.height = 128;
  const softness = glow.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [stop, colour] of [
    [0, '#fff'],
    [0.12, '#fff'],
    [0.175, '#f3f5f8'],
    [0.24, '#9ca6afd0'],
    [0.29, '#4c535b88'],
    [0.45, '#6a707b4a'],
    [0.69, '#84879014'],
    [1, '#84879000'],
  ] as const)
    softness.addColorStop(stop, colour);
  glow.fillStyle = softness;
  glow.fillRect(0, 0, 128, 128);
  // Subtractive particle and reflection layers both start on unprinted white paper.
  const inks = {
    silver: [
      [84, 91, 98],
      [143, 149, 157],
    ],
    graphite: [
      [19, 22, 27],
      [78, 82, 88],
    ],
    lilac: [
      [83, 66, 135],
      [148, 129, 192],
    ],
  };
  const palette = new Uint32Array(8192);
  let shadeRGB: number[];
  function setTone(name: Tone) {
    if (dead) return;
    const [r, g, b] = inks[name][0];
    shadeRGB = inks[name][1];
    for (let i = 0; i < palette.length; i++) {
      const density = 1 - Math.exp(-i * 0.0037);
      const red = Math.round(255 - (255 - r) * density);
      const green = Math.round(255 - (255 - g) * density);
      const blue = Math.round(255 - (255 - b) * density);
      palette[i] = (0xff000000 | (blue << 16) | (green << 8) | red) >>> 0;
    }
    if (W && H) draw();
  }
  let cols = 0,
    rows = 0,
    paint: ImageData,
    shades: Uint32Array,
    weight: Float32Array,
    radiance: Float32Array;
  let W = 0,
    H = 0,
    image: ImageData,
    pixels: Uint32Array,
    energy: Float32Array;
  const angle = -0.53;
  let phase = 1.5;
  const homeYaw = () => 0.12 + 0.168 * sin(phase * 0.336);
  const homePitch = () => -0.61 + 0.042 * sin(phase * 0.49);
  // Maintain the actual pose, including its idle sway, when a gesture begins.
  let yaw = homeYaw(),
    pitch = homePitch(),
    automatic = true;
  let drag: Drag | null = null,
    coast: { x: number; y: number } | null = null,
    returning: { yaw: number; pitch: number; time: number } | null = null;
  let running: boolean | undefined;
  let frame = 0,
    previous = 0,
    dirty = false,
    play = !reduce.matches;
  let active = true,
    inView = true,
    dead = false;
  function project() {
    const c = cos(yaw),
      s = sin(yaw),
      u = cos(pitch),
      v = sin(pitch);
    const a = cos(angle),
      b = sin(angle);
    const m00 = a * c - b * v * s,
      m01 = -b * u,
      m02 = a * s + b * v * c;
    const m10 = -b * c - a * v * s,
      m11 = -a * u,
      m12 = -b * s + a * v * c;
    const m20 = -u * s,
      m21 = v,
      m22 = u * c;
    let xmin = Infinity,
      xmax = -Infinity,
      ymin = Infinity,
      ymax = -Infinity;
    for (let i = 0; i < period; i++) {
      const z = (i / steps) * Math.PI;
      const twist = 1.5 * sin(z) - 0.34 * sin(z * 3);
      const k = cos(twist),
        h = sin(twist);
      const x = cx[i],
        y = cy[i],
        r = cr[i],
        l = ax[i],
        n = ay[i];
      const A = l * m00 + n * m01,
        B = l * m10 + n * m11,
        C = l * m20 + n * m21;
      px[i] = x * m00 + y * m01;
      py[i] = x * m10 + y * m11;
      pz[i] = x * m20 + y * m21;
      rx[i] = A * k + r * m02 * h;
      ry[i] = B * k + r * m12 * h;
      rz[i] = C * k + r * m22 * h;
      tx[i] = -A * h + r * m02 * k;
      ty[i] = -B * h + r * m12 * k;
      tz[i] = -C * h + r * m22 * k;
      const roll = 0.5 + 0.5 * cos(6 * z - phase * 1.47);
      fade[i] = (0.53 + 0.49 * r) * (0.79 + 0.5 * roll ** 5);
      if (i % 12 === 0 && i < steps) {
        const dw = sqrt(A * A + (r * m02) ** 2),
          dh = sqrt(B * B + (r * m12) ** 2);
        xmin = Math.min(xmin, px[i] - dw);
        xmax = Math.max(xmax, px[i] + dw);
        ymin = Math.min(ymin, py[i] - dh);
        ymax = Math.max(ymax, py[i] + dh);
      }
    }
    const scale = Math.min((W * 0.9) / (xmax - xmin), (H * 0.876) / (ymax - ymin));
    modelScale = scale;
    const left = (W - (xmin + xmax) * scale) * 0.5,
      top = (H - (ymin + ymax) * scale) * 0.5;
    for (let i = 0; i < period; i++) {
      px[i] = left + px[i] * scale;
      py[i] = top + py[i] * scale;
      rx[i] *= scale;
      ry[i] *= scale;
      tx[i] *= scale;
      ty[i] *= scale;
    }
  }
  function draw() {
    if (!W || !H || dead) return;
    project();
    energy.fill(0);
    weight.fill(0);
    radiance.fill(0);
    const mult = bound((W * H) / 340000, 0.44, 2.6) * 1.83;
    for (let j = 0; j < count; j++) {
      const w = (phases[j] + phase * velocity[j]) % period;
      const i = w | 0,
        i1 = (i + 1) & (period - 1),
        diff = w - i;
      const a = vx[j],
        b = vz[j];
      const x0 = px[i] + rx[i] * a + tx[i] * b,
        y0 = py[i] + ry[i] * a + ty[i] * b;
      const pu = px[i1] + rx[i1] * a + tx[i1] * b - x0;
      const qu = py[i1] + ry[i1] * a + ty[i1] * b - y0;
      const x = x0 + diff * pu,
        y = y0 + diff * qu;
      const z = pz[i] + rz[i] * a + tz[i] * b;
      const X = x | 0,
        Y = y | 0,
        u = x - X,
        v = y - Y;
      // Both sides share the same reflection. Reversing the normal at the
      // Klein seam leaves both products below invariant.
      const zu = (pz[i1] + rz[i1] * a + tz[i1] * b - z) * modelScale;
      const pv = tx[i] * a - rx[i] * b,
        qv = ty[i] * a - ry[i] * b,
        zv = (tz[i] * a - rz[i] * b) * modelScale;
      const nx = qu * zv - zu * qv,
        ny = zu * pv - pu * zv,
        nz = pu * qv - qu * pv;
      const len = 1 / (nx * nx + ny * ny + nz * nz + 0.000001);
      const h = 2 * nz * (ny * 0.835 + nx * 0.32 + nz * 0.39) * len - 0.39;
      const light = shading[bound(((h + 1) * 510) | 0, 0, 1023)] + 1.41 / (1 + 40 * nz * nz * len);
      const brightness = amplitude[j] * fade[i] * mult * Math.max(0.34, 0.93 + z * 0.39) * light;

      // Project the broad silver reflection at a third of the resolution,
      // while keeping each moving point sharp in the full-size buffer.
      const xx = x / 3 - 0.5,
        yy = y / 3 - 0.5,
        cx0 = xx | 0,
        cy0 = yy | 0,
        cell = cx0 + cy0 * cols;
      const z0 = Math.max(0.32, 1.02 + z * 0.37),
        p0 = z0 * z0;
      const a0 = (xx - cx0) * p0,
        a1 = (yy - cy0) * p0,
        b0 = p0 - a0,
        b1 = p0 - a1;
      const u0 = b0 * b1,
        u1 = a0 * b1,
        u2 = b0 * a1,
        u3 = a0 * a1;
      weight[cell] += u0;
      weight[cell + 1] += u1;
      weight[cell + cols] += u2;
      weight[cell + cols + 1] += u3;
      radiance[cell] += light * u0;
      radiance[cell + 1] += light * u1;
      radiance[cell + cols] += light * u2;
      radiance[cell + cols + 1] += light * u3;
      const idx = X + Y * W;
      energy[idx] += (1 - u) * (1 - v) * brightness;
      energy[idx + 1] += u * (1 - v) * brightness;
      energy[idx + W] += (1 - u) * v * brightness;
      energy[idx + W + 1] += u * v * brightness;
    }
    for (const h of halo) {
      const pos = h.start + phase * h.rate;
      for (let i = 0; i < 52; i++) {
        const n = (pos - i * 0.59) & (period - 1);
        const x = px[n] + rx[n] * h.u + tx[n] * h.v;
        const y = py[n] + ry[n] * h.u + ty[n] * h.v;
        const I = (x | 0) + W * (y | 0);
        const power = h.gain * (1 - i / 52) ** 2 * mult;
        energy[I] += power * 2.7;
        energy[I - 1] += power * 0.45;
        energy[I + 1] += power * 0.45;
        energy[I - W] += power * 0.45;
        energy[I + W] += power * 0.45;
      }
    }
    for (let i = 0; i < energy.length; i++)
      pixels[i] = palette[Math.min(8191, (energy[i] * 300) | 0)];
    g.putImageData(image, 0, 0);
    const [r, g0, b] = shadeRGB;
    for (let j = 0; j < shades.length; j++) {
      const sum = weight[j];
      const k = 0.01 + Math.min(1.1, (radiance[j] / (sum + 0.03)) * 0.805);
      const d = sum === 0 ? 0 : Math.min(1, sum * 0.62) * k;
      shades[j] =
        (0xff000000 |
          ((255 - (255 - b) * d) << 16) |
          ((255 - (255 - g0) * d) << 8) |
          (255 - (255 - r) * d)) >>>
        0;
    }
    soft.putImageData(paint, 0, 0);

    g.globalCompositeOperation = 'multiply';
    g.drawImage(reflection, 0, 0, W, H);
    g.globalCompositeOperation = 'source-over';
    for (const [q, h] of halo.entries()) {
      if (q > 32) break;
      const n = (h.start + phase * h.rate) & (period - 1);
      const x = px[n] + rx[n] * h.u + tx[n] * h.v;
      const y = py[n] + ry[n] * h.u + ty[n] * h.v;
      const front = bound(0.6 + 0.22 * (pz[n] + rz[n] * h.u + tz[n] * h.v), 0.21, 1);
      const r = Math.min(H * 0.062, W * (q === 0 ? 0.039 : 0.021 * front * h.gain));
      g.globalAlpha = q === 0 ? 0.99 : front;
      g.drawImage(glint, x - r, y - r, r * 2, r * 2);
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
  }
  const events = new AbortController(),
    { signal } = events;
  const initialCursor = canvas.style.cursor,
    initialTouch = canvas.style.touchAction;
  canvas.style.touchAction = 'pan-y pinch-zoom';
  canvas.style.cursor = initialCursor || 'grab';

  function advance(dt: number) {
    phase += dt;
    if (returning) {
      returning.time += dt;
      const t = Math.min(1, returning.time / 0.52);
      const remaining = 1 - t * t * (3 - 2 * t);
      yaw = homeYaw() + remaining * returning.yaw;
      pitch = homePitch() + remaining * returning.pitch;
      if (t === 1) {
        returning = null;
        automatic = true;
      }
    } else if (coast) {
      // The integral of exponential drag is independent of the display refresh rate.
      const tau = 0.19,
        falloff = Math.exp(-dt / tau);
      yaw += coast.x * tau * (1 - falloff);
      pitch = bound(pitch + coast.y * tau * (1 - falloff), -1.48, 1.48);
      coast.x *= falloff;
      coast.y *= falloff;
      if (hypot(coast.x, coast.y) < 0.04) coast = null;
    } else if (automatic) {
      yaw = homeYaw();
      pitch = homePitch();
    }
  }
  function visible() {
    return inView && active && !dead && !document.hidden && W && H;
  }
  function schedule() {
    if (!frame && visible() && (play || dirty)) frame = requestAnimationFrame(step);
  }
  function step(now: number) {
    frame = 0;
    if (!visible()) return;
    // Let direct manipulation run at display speed. Limit idle CPU usage.
    if (!dirty && !coast && !returning && previous && now - previous < 22) {
      schedule();
      return;
    }
    if (play && previous) advance(Math.min(75, now - previous) * 0.001);
    previous = now;
    draw();
    dirty = false;
    schedule();
  }
  function sync() {
    cancelAnimationFrame(frame);
    frame = 0;
    previous = 0;
    if (!visible()) {
      release();
      coast = null;
    }
    schedule();
  }
  function size() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (dead || !(w && h)) return;
    const scale = Math.min(2.2, Math.max(1.68, devicePixelRatio || 1), 1010 / w, 840 / h);
    const width = Math.round(w * scale),
      height = Math.round(h * scale);
    if (width === W && height === H) return;
    W = canvas.width = width;
    H = canvas.height = height;
    cols = reflection.width = Math.ceil(W / 3);
    rows = reflection.height = Math.ceil(H / 3);
    paint = soft.createImageData(cols, rows);
    shades = new Uint32Array(paint.data.buffer);
    weight = vec(cols * rows);
    radiance = vec(cols * rows);
    image = g.createImageData(W, H);
    pixels = new Uint32Array(image.data.buffer);
    energy = vec(W * H);
    draw();
    sync();
  }
  function notify() {
    toggle.setAttribute('aria-label', play ? '暂停光点' : '播放光点');
    toggle.dataset.playing = String(play);
  }
  function playback(enabled: boolean) {
    if (dead) return;
    play = enabled;
    if (!play) {
      coast = returning = null;
    }
    notify();
    sync();
  }

  function home() {
    if (dead) return;
    release();
    coast = null;
    if (automatic) return;
    if (!play || reduce.matches || !visible()) {
      returning = null;
      automatic = true;
      yaw = homeYaw();
      pitch = homePitch();
      dirty = true;
      schedule();
      return;
    }
    // Return by the shortest arc even after several full turns.
    const delta = yaw - homeYaw();
    returning = { yaw: Math.atan2(sin(delta), cos(delta)), pitch: pitch - homePitch(), time: 0 };
    schedule();
  }
  function rotate(dx: number, dy: number) {
    coast = returning = null;
    automatic = false;
    yaw += dx;
    pitch = bound(pitch + dy, -1.48, 1.48);
    dirty = true;
    schedule();
  }
  function down(e: PointerEvent) {
    if (!visible() || !e.isPrimary || e.button !== 0 || drag) return;
    const touch = e.pointerType === 'touch';
    drag = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      time: e.timeStamp,
      vx: 0,
      vy: 0,
      touch,
      locked: !touch,
    };
    coast = returning = null;
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
  }
  function motion(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y;
    if (!drag.locked) {
      if (Math.max(abs(dx), abs(dy)) < 7) return;
      if (abs(dy) >= abs(dx)) {
        release();
        return;
      }
      drag.locked = true;
    }
    const x = (dx * 4.3) / canvas.clientWidth,
      y = drag.touch ? 0 : (dy * 2.9) / canvas.clientHeight;
    const dt = bound(e.timeStamp - drag.time, 8, 100) * 0.001;
    const blend = 1 - Math.exp(-dt / 0.035);
    drag.vx += (bound(x / dt, -4, 4) - drag.vx) * blend;
    drag.vy += (bound(y / dt, -3, 3) - drag.vy) * blend;
    drag.x = e.clientX;
    drag.y = e.clientY;
    drag.time = e.timeStamp;
    if (x || y) rotate(x, y);
  }
  function release(e?: PointerEvent) {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    const { id, vx, vy, time } = drag;
    drag = null;
    if (e?.type === 'pointerup' && play && !reduce.matches) {
      const k = bound(1 - (e.timeStamp - time) / 95, 0, 1);
      if (k * hypot(vx, vy) > 0.08) coast = { x: vx * k, y: vy * k };
    }
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    canvas.style.cursor = initialCursor || 'grab';
  }
  function click() {
    running = !play;
    playback(running);
  }
  function keys(e: KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.defaultPrevented) return;
    const v = {
      ArrowLeft: [-0.16, 0],
      ArrowRight: [0.16, 0],
      ArrowUp: [0, -0.12],
      ArrowDown: [0, 0.12],
    }[e.key];
    if (v) {
      e.preventDefault();
      release();
      rotate(v[0], v[1]);
    } else if (e.key === 'Home') {
      e.preventDefault();
      home();
    } else if (e.currentTarget === canvas && (e.key === ' ' || e.key === 'Enter')) {
      e.preventDefault();
      if (!e.repeat) click();
    }
  }
  const resize = new ResizeObserver(size);
  const observer = new IntersectionObserver(([e]) => {
    inView = e.isIntersecting;
    sync();
  });
  canvas.addEventListener('pointerdown', down, { signal });
  canvas.addEventListener('pointermove', motion, { signal });
  for (const type of ['lostpointercapture', 'pointercancel', 'pointerup'] as const) {
    canvas.addEventListener(type, release, { signal });
  }
  for (const control of [canvas, toggle, reset] as HTMLElement[])
    control.addEventListener('keydown', keys, { signal });
  document.addEventListener('visibilitychange', sync, { signal });
  reduce.addEventListener('change', (e) => playback(!e.matches && (running ?? true)), { signal });
  reset.addEventListener('click', home, { signal });
  toggle.addEventListener('click', click, { signal });
  setTone('silver');
  resize.observe(canvas);
  observer.observe(canvas);
  size();
  notify();
  return {
    setTone,
    setActive(value: boolean) {
      active = value;
      sync();
    },
    dispose() {
      if (dead) return;
      dead = true;
      sync();
      events.abort();
      resize.disconnect();
      observer.disconnect();
      canvas.style.cursor = initialCursor;
      canvas.style.touchAction = initialTouch;
    },
  };
}
