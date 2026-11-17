import type { Coordinate, MapView } from '@mappedin/mappedin-js';
import type { Venue } from './venue';
import { track } from './events';
import { activeSeason } from './seasons';

/**
 * A 3D airship that circles slowly over the mall, towing a banner. Pure delight, like the seasonal
 * characters, with one job worth pitching: the banner is a slot the mall can sell or use for its own
 * campaign (the season's event, a sponsor, an opening), seen by every visitor who opens the map.
 *
 * The model (public/models/zeppelin.glb) is built by scripts/make-zeppelin.mjs from three.js primitives.
 * It flies an ellipse around the main level at ~45 m, bobbing gently, nose along its path; one lap
 * takes about 90 s. The banner is an HTML layer over the map, projected from the airship's real altitude
 * every frame (map Markers sit on the floor, so one would lag far below the ship). Off with `?decor=0` or `?zeppelin=0`, and when the device asks for reduced motion.
 *
 * Tap the airship and fireworks burst in the sky around it. The tap is hit-tested against the ship's
 * projected outline (generous, so a thumb finds it), and the map's click handler skips it via
 * `zeppelinTapped()`, so tapping the ship never selects the store underneath.
 */
const LAP_MS = 90_000;
const ALTITUDE = 45;
const BOB = 1.6;
/** The hull is ~34 m long: nose and tail sit 17 m either side of the centre. */
const HALF_HULL = 17;
const SHOW_MS = 2400;
const COOLDOWN_MS = 600;

let lastTap = -Infinity;
/** True right after a tap landed on the airship, so the map's click handler can leave it alone. */
export const zeppelinTapped = () => performance.now() - lastTap < 700;

type Px = { x: number; y: number };
const okPx = (q: Px | undefined): q is Px => !!q && Number.isFinite(q.x) && Number.isFinite(q.y);

export function startZeppelin(mapView: MapView, venue: Venue, host: HTMLElement, banner: string): () => void {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {};

  // The main level's footprint, from its spaces: the orbit hugs it with a little margin.
  const centres = venue.stores.filter((s) => s.mainLevel).map((s) => s.space.center);
  if (centres.length < 2) return () => {};
  const lat0 = centres.reduce((a, c) => a + c.latitude, 0) / centres.length;
  const lon0 = centres.reduce((a, c) => a + c.longitude, 0) / centres.length;
  const mLat = 111_320;
  const mLon = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  const xs = centres.map((c) => (c.longitude - lon0) * mLon);
  const ys = centres.map((c) => (c.latitude - lat0) * mLat);
  const rx = Math.max(60, (Math.max(...xs) - Math.min(...xs)) * 0.5);
  const ry = Math.max(60, (Math.max(...ys) - Math.min(...ys)) * 0.5);
  const cx = (Math.max(...xs) + Math.min(...xs)) / 2;
  const cy = (Math.max(...ys) + Math.min(...ys)) / 2;

  /** A point on the orbit at angle `a`, `up` metres high, `back` metres behind along the path, `side` metres to its right. */
  const at = (a: number, up: number, back = 0, side = 0): { coord: Coordinate; heading: number } => {
    // Counter-clockwise ellipse; the tangent gives the heading (degrees, 0 = east, counter-clockwise).
    const dx = -rx * Math.sin(a), dy = ry * Math.cos(a);
    const len = Math.hypot(dx, dy) || 1;
    const x = cx + rx * Math.cos(a) - (dx / len) * back + (dy / len) * side;
    const y = cy + ry * Math.sin(a) - (dy / len) * back - (dx / len) * side;
    return {
      coord: mapView.createCoordinate({ latitude: lat0 + y / mLat, longitude: lon0 + x / mLon, floorId: venue.main.id, verticalOffset: up }),
      heading: (Math.atan2(dy, dx) * 180) / Math.PI,
    };
  };

  // The model's coordinate stays on the floor; its height is the state's verticalOffset (setting both adds them).
  const start = at(0, 0);
  const model = mapView.Models.add(start.coord, `${import.meta.env.BASE_URL}models/zeppelin.glb`, {
    interactive: false,
    verticalOffset: ALTITUDE,
    rotation: [0, 0, start.heading],
  });

  // Banner layer: a rope from the tail and the banner it tows, both placed in screen pixels.
  const layer = document.createElement('div');
  layer.className = 'zep-layer';
  layer.innerHTML = `<svg><line/></svg><div class="zep-banner"></div>`;
  layer.querySelector('.zep-banner')!.textContent = banner;
  host.appendChild(layer);
  const rope = layer.querySelector('line')!;
  const flag = layer.querySelector<HTMLElement>('.zep-banner')!;

  // Fireworks canvas, under the banner. Bursts are anchored in the world, so they stay put as the camera moves.
  const sky = document.createElement('canvas');
  sky.className = 'zep-sky';
  layer.prepend(sky);
  const ctx = sky.getContext('2d');
  const holidays = activeSeason()?.id === 'holidays';
  const colours = ['#0f7a55', '#2fbf71', '#f2c14e', '#ffe08a', '#ffffff', ...(holidays ? ['#d62839', '#ff5a5f'] : [])];
  type Burst = { anchor: Coordinate; start: number; parts: { dx: number; dy: number; dz: number; c: string }[] };
  let bursts: Burst[] = [];
  let showEnd = -Infinity;
  let bannerTimer = 0;

  // The ship's last projected outline (nose → tail segment and a reach), for the tap hit-test.
  let hull: { nose: Px; tail: Px; r: number } | undefined;
  let shipAt = { a: 0, up: ALTITUDE };

  const fireworks = (now: number) => {
    const { a, up } = shipAt;
    // 4 bursts around and above the ship, staggered. Offsets in metres: sideways, along the path, up.
    const plan = [
      { side: 0, along: 4, lift: 22, delay: 0 },
      { side: -16, along: -10, lift: 14, delay: 320 },
      { side: 15, along: 12, lift: 16, delay: 640 },
      { side: 4, along: -2, lift: 30, delay: 980 },
    ];
    bursts = plan.map((b, i) => {
      // A negative `back` moves forward along the path; sideways is a slightly larger or smaller ellipse.
      const anchor = at(a, up + b.lift, -b.along, b.side).coord;
      const c = colours[(i * 3 + Math.floor(Math.random() * colours.length)) % colours.length];
      const n = 34;
      const parts = Array.from({ length: n }, (_, k) => {
        // Spread evenly over a sphere (golden angle), with a little jitter.
        const z = 1 - (2 * (k + 0.5)) / n, rr = Math.sqrt(1 - z * z), th = k * 2.39996 + Math.random() * 0.3;
        const sp = 0.85 + Math.random() * 0.3;
        return { dx: rr * Math.cos(th) * sp, dy: rr * Math.sin(th) * sp, dz: z * sp, c: Math.random() < 0.25 ? '#ffffff' : c };
      });
      return { anchor, start: now + b.delay, parts };
    });
    showEnd = now + SHOW_MS;
    // Size the canvas to the map once per show (device pixels, for crisp sparks on a phone).
    const dpr = Math.min(2, devicePixelRatio || 1);
    sky.width = Math.round(host.clientWidth * dpr);
    sky.height = Math.round(host.clientHeight * dpr);
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    // The banner joins in for the length of the show, then goes back to the campaign.
    flag.textContent = holidays ? 'Happy Holidays!' : 'Hooray!';
    clearTimeout(bannerTimer);
    bannerTimer = window.setTimeout(() => (flag.textContent = banner), SHOW_MS);
    track('zeppelin_fireworks', { holidays });
  };

  let skyDirty = false;
  const drawSky = (now: number) => {
    if (!ctx || (now > showEnd && !skyDirty)) return;
    ctx.clearRect(0, 0, sky.width, sky.height);
    skyDirty = now <= showEnd;
    if (!skyDirty) return;
    ctx.globalCompositeOperation = 'lighter';
    for (const b of bursts) {
      const t = now - b.start;
      if (t < 0 || t > 1400) continue;
      const o = mapView.getScreenCoordinateFromCoordinate(b.anchor);
      const above = mapView.getScreenCoordinateFromCoordinate(
        mapView.createCoordinate({ latitude: b.anchor.latitude, longitude: b.anchor.longitude, floorId: venue.main.id, verticalOffset: (b.anchor.verticalOffset ?? 0) + 10 }),
      );
      if (!okPx(o) || !okPx(above)) continue;
      // Pixels per metre at the burst, from a point 10 m above it; "up" on screen follows the camera tilt.
      const ppm = Math.hypot(above.x - o.x, above.y - o.y) / 10 || 1;
      const ux = (above.x - o.x) / 10 / ppm, uy = (above.y - o.y) / 10 / ppm; // unit "up" on screen
      // A burst is ~12 m across in the sky, but never smaller than a thumb on a zoomed-out map.
      const full = Math.max(34, 12 * ppm);
      if (t < 220) {
        // The rocket: a short streak rising into the burst point.
        const k = full * 1.2 * (1 - t / 220);
        ctx.strokeStyle = 'rgba(255, 240, 200, 0.9)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(o.x - ux * k, o.y - uy * k);
        ctx.lineTo(o.x - ux * (k + full * 0.25), o.y - uy * (k + full * 0.25));
        ctx.stroke();
        continue;
      }
      const s = (t - 220) / 1180; // 0 → 1 over the burst
      const radius = full * (1 - Math.pow(1 - s, 3)); // fast out, then hangs (pixels)
      const fall = full * 0.35 * s * s; // gravity
      const alpha = s < 0.7 ? 1 : 1 - (s - 0.7) / 0.3;
      const size = Math.max(1.6, Math.min(3.2, full / 14)) * (1 - s * 0.4);
      for (const p of b.parts) {
        // Sideways spread is drawn flat on screen; the vertical part follows the projected "up".
        const x = o.x + p.dx * radius + ux * (p.dz * radius - fall);
        const y = o.y + p.dy * radius * 0.6 + uy * (p.dz * radius - fall);
        ctx.globalAlpha = alpha * (s > 0.5 && Math.random() < 0.3 ? 0.4 : 1);
        ctx.fillStyle = p.c;
        ctx.beginPath();
        ctx.arc(x, y, size, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  };

  // Taps, heard in the capture phase on the map's host before the map sees them. A tap (not a drag)
  // within reach of the ship's outline starts the show; a pan that starts on the ship still pans.
  let down: { x: number; y: number; t: number } | undefined;
  const local = (e: PointerEvent) => {
    const r = host.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const onDown = (e: PointerEvent) => {
    down = e.isPrimary ? { ...local(e), t: performance.now() } : undefined;
  };
  const onUp = (e: PointerEvent) => {
    const d = down;
    down = undefined;
    if (!d || !hull || layer.hidden || !e.isPrimary) return;
    const p = local(e);
    if (Math.hypot(p.x - d.x, p.y - d.y) > 12 || performance.now() - d.t > 700) return;
    // Distance from the tap to the nose → tail segment.
    const { nose, tail, r } = hull;
    const vx = tail.x - nose.x, vy = tail.y - nose.y;
    const k = Math.max(0, Math.min(1, ((p.x - nose.x) * vx + (p.y - nose.y) * vy) / (vx * vx + vy * vy || 1)));
    if (Math.hypot(p.x - (nose.x + vx * k), p.y - (nose.y + vy * k)) > r) return;
    const now = performance.now();
    lastTap = now;
    if (now < showEnd + COOLDOWN_MS) return; // one show at a time: extra taps are swallowed
    fireworks(now);
  };
  host.addEventListener('pointerdown', onDown, true);
  host.addEventListener('pointerup', onUp, true);

  if (import.meta.env.DEV) Object.assign(window, { zeppelin: { model, layer, fireworks: () => fireworks(performance.now()), drawSky, hull: () => hull } });

  let stopped = false;
  const t0 = performance.now();
  let last = 0;
  const tick = (now: number) => {
    if (stopped) return;
    // ~30 fps is plenty for something this slow, and halves the work on a phone.
    if (now - last > 33) {
      last = now;
      const t = now - t0;
      const a = ((t % LAP_MS) / LAP_MS) * Math.PI * 2;
      const up = ALTITUDE + Math.sin(t / 2600) * BOB;
      const roll = Math.sin(t / 3700) * 2.5; // a faint sway, so it reads as floating
      const p = at(a, 0);
      shipAt = { a, up };
      mapView.updateState(model, { position: p.coord, verticalOffset: up, rotation: [roll, 0, p.heading] });
      // The tail is 17 m behind the centre; the banner trails 16 m further back and a little lower.
      const tail = mapView.getScreenCoordinateFromCoordinate(at(a, up, 17).coord);
      const end = mapView.getScreenCoordinateFromCoordinate(at(a, up - 3 + Math.sin(t / 900) * 0.6, 33).coord);
      const ok = [tail, end].every((q) => q && Number.isFinite(q.x) && Number.isFinite(q.y));
      layer.hidden = !ok;
      // The ship's outline on screen: nose to tail, and a reach of its hull's pixel size plus a thumb.
      const nose = mapView.getScreenCoordinateFromCoordinate(at(a, up, -HALF_HULL).coord);
      const mid = mapView.getScreenCoordinateFromCoordinate(at(a, up).coord);
      const top = mapView.getScreenCoordinateFromCoordinate(at(a, up + 5).coord);
      hull = okPx(nose) && okPx(tail) && okPx(mid) && okPx(top)
        ? { nose, tail, r: Math.max(30, Math.hypot(top.x - mid.x, top.y - mid.y) + 18) }
        : undefined;
      drawSky(now);
      if (ok) {
        rope.setAttribute('x1', String(tail.x));
        rope.setAttribute('y1', String(tail.y));
        rope.setAttribute('x2', String(end.x));
        rope.setAttribute('y2', String(end.y));
        // Rope end is the banner's leading edge: sit the banner on the far side of it.
        const left = end.x < tail.x;
        flag.style.transform = `translate(${end.x}px, ${end.y}px) translate(${left ? '-100%' : '0'}, -50%)`;
        flag.classList.toggle('left', left);
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  return () => {
    stopped = true;
    clearTimeout(bannerTimer);
    host.removeEventListener('pointerdown', onDown, true);
    host.removeEventListener('pointerup', onUp, true);
    mapView.Models.remove(model);
    layer.remove();
  };
}
