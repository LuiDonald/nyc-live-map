// Map icons as raw pixels, filled in plain JavaScript. Drawing on a canvas and
// reading it back (getImageData) gets blanked or scrambled by anti-fingerprinting
// browsers (Safari private windows and Advanced Fingerprinting Protection, Brave,
// Firefox resistFingerprinting), which made the planes invisible there.
type Pt = [number, number];

function inside(x: number, y: number, pts: Pt[]) {
  let hit = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

// Points along a quadratic curve from `a` (excluded) to `b`, for curved outlines.
export function quad(a: Pt, c: Pt, b: Pt, steps = 10): Pt[] {
  const out: Pt[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    out.push([u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]]);
  }
  return out;
}

// A white shape (`pts` in a `box`-unit square) on a transparent `size`-pixel square,
// with 4x4 samples per pixel for smooth edges. Ready for map.addImage (SDF-tinted).
export function shapeIcon(pts: Pt[], box: number, size: number) {
  const data = new Uint8Array(size * size * 4);
  const k = box / size, N = 4;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let n = 0;
      for (let sy = 0; sy < N; sy++)
        for (let sx = 0; sx < N; sx++) if (inside((x + (sx + 0.5) / N) * k, (y + (sy + 0.5) / N) * k, pts)) n++;
      if (!n) continue;
      const i = (y * size + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = 255;
      data[i + 3] = Math.round((255 * n) / (N * N));
    }
  return { width: size, height: size, data };
}
