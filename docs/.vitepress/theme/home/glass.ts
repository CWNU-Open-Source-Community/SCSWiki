export type LensTarget = { center: number; width: number };
export type Lens = LensTarget & { velocity: number; widthVelocity: number };

// A moving lens stretches along the direction of travel. As it approaches the
// destination its leading edge brakes first and the trailing edge catches up.
// Both velocities survive a change of target, including a reversal.
export function advanceLens(lens: Lens, target: LensTarget, elapsed: number) {
  // Unit mass: gentle damping for travel. The rim responds
  // faster so it can catch up with the centre when the lens decelerates.
  const glideFrequency = 17,
    glideDamping = 26.7;
  const rimFrequency = 38,
    rimDamping = 41;
  // Equal substeps keep the two springs stable on both fast and slow displays.
  const steps = Math.max(1, Math.ceil(elapsed * 240));
  const dt = elapsed / steps;
  for (let i = 0; i < steps; i++) {
    const distance = target.center - lens.center;
    lens.velocity += (glideFrequency ** 2 * distance - glideDamping * lens.velocity) * dt;
    lens.center += lens.velocity * dt;

    // Cap elongation even when crossing the entire navigation bar.
    const limit = 0.78 * target.width;
    const travel = Math.max(0, Math.sign(lens.velocity) * distance);
    const pull = Math.min(0.08 * Math.abs(lens.velocity), 0.84 * travel);
    const extension = limit * Math.tanh(pull / limit);
    const tension = target.width + extension - lens.width;
    lens.widthVelocity += (rimFrequency ** 2 * tension - rimDamping * lens.widthVelocity) * dt;
    lens.width += lens.widthVelocity * dt;
  }
  return (
    Math.abs(lens.center - target.center) < 0.1 &&
    Math.abs(lens.width - target.width) < 0.1 &&
    Math.abs(lens.velocity) < 4 &&
    Math.abs(lens.widthVelocity) < 4
  );
}
