import { fps, type Scene } from "./script";

// World units in the original islander rig. The origin is between the boots.
export const hip = 5.5;
export const neck = hip + 7.78;

function joint(x: number, y: number, z: number, roll = 0) {
  return { x, y, z, yaw: 0, pitch: 0, roll };
}

function ease(t: number) {
  const v = Math.max(0, Math.min(1, t));
  return v * v * (3 - 2 * v);
}

// A single ballistic arc with a shorter dip on takeoff and landing.
function arc(t: number) {
  return Math.max(0, 4 * t * (1 - t));
}

// A seek into the middle of a shot gives the same pose as playback.
export function motion(
  action: Scene["action"],
  t: number,
  elapsed: number,
  duration: number,
) {
  const breath = Math.sin(t * 3.5) * 0.21;
  const body = joint(0, hip + breath, 0.08);
  const head = joint(0, neck + 6 + 2 * breath, 0, 0.018 * Math.sin(t * 2.5));
  head.yaw = Math.sin(t * 1.6) * 0.035;
  const glove = (side: number) =>
    joint(
      side * (9.26 + breath),
      8.12 + breath + Math.sin(t * 4 + side) * 0.29,
      2.15,
      side * 0.08,
    );
  const left = glove(1),
    right = glove(-1);
  let jump = 0;
  let notes: { height: number; open: number } | undefined;
  const end = Math.max(1 / fps, duration - 1 / fps);
  const cue = ease(elapsed * 3.8) * ease((end - elapsed) * 3.6);
  // Compress short gestures only when they would be cut off mid-motion.
  const beat = (seconds: number) => elapsed * Math.max(1, seconds / end);

  switch (action) {
    case "wave": {
      const wave = cue * Math.min(1, Math.max(0, (3 - elapsed) * 2));
      const sway = Math.sin(elapsed * 14);
      head.roll -= wave * 0.08;
      left.x += wave * (1.61 + sway * 1.16);
      left.y += wave * 6.9;
      left.z += wave * 1.2;
      left.roll += wave * sway * 0.47;
      break;
    }
    case "point":
      head.yaw += cue * 0.36;
      left.x += cue * 5.4;
      left.y += cue * 8.4;
      left.roll -= cue * 0.42;
      break;
    case "think":
      head.x += cue * 0.7;
      head.yaw += cue * 0.12;
      head.roll += cue * 0.13;
      head.pitch -= cue * 0.1;
      left.x -= cue * 4.35;
      left.y += cue * 4.2;
      left.z += cue * 6;
      break;
    case "nod": {
      const nod =
        Math.max(0, Math.sin(elapsed * 5.6)) ** 2 *
        Math.min(1, Math.max(0, (2 - elapsed) * 2)) *
        cue;
      head.pitch += nod * 0.22;
      head.y -= nod * 0.7;
      break;
    }
    case "read": {
      const s = beat(2.65);
      // Raise the pages, scan a line, then glance back to the audience.
      const glance = s % 4.2;
      const down =
        cue * ease((glance - 0.12) / 0.42) * ease((2.24 - glance) / 0.55);
      head.pitch += down * 0.34;
      head.yaw += down * (-0.12 + 0.15 * Math.sin(5 * s));
      head.y -= down * 0.38;
      head.z += down * 0.86;
      const height = 5.9 + cue * (2.72 + breath + 0.38 * down);
      if (cue > 0.01) notes = { height, open: cue };
      for (const hand of [left, right]) {
        hand.x *= 1 - 0.18 * cue;
        hand.y += (height - hand.y) * cue;
        hand.z += 7.3 * cue;
      }
      break;
    }
    case "look": {
      const s = beat(2.7);
      const look = ease(s / 0.46) * ease((2.64 - s) / 0.62);
      body.yaw += look * 0.48;
      head.yaw += look * 1.11;
      head.pitch -= look * 0.35;
      left.x += look * 2.7;
      left.y += look * 6.5;
      left.z -= look * 3;
      right.x += look * 2;
      right.z += look * 4;
      break;
    }
    case "explain":
      for (const hand of [left, right]) {
        const side = hand === left ? 1 : -1;
        const lift = cue * (0.55 + side * 0.45 * Math.sin(elapsed * 4.3));
        hand.y += lift * 6.1;
        hand.x += side * lift * 3.6;
        hand.z += lift * 3.4;
        hand.roll -= side * lift * 0.63;
        head.roll += side * lift * 0.105;
        head.yaw += side * lift * 0.15;
      }
      break;
    case "clap": {
      const s = beat(2.1);
      const raised = ease(s / 0.27) * ease((2.1 - s) / 0.36);
      const contact =
        raised * (0.5 - 0.5 * Math.cos(6 * Math.PI * ease((s - 0.15) / 1.72)));
      for (const hand of [left, right]) {
        hand.x += (hand === left ? -1 : 1) * (raised * 1.5 + contact * 5.65);
        hand.y += raised * 3.6 + contact * 1.1;
        hand.z += raised * 6.5;
      }
      head.pitch += contact * 0.09;
      head.y += (raised - contact) * 0.65;
      break;
    }
    case "cheer": {
      const s = beat(1.65);
      const up = ease((s - 0.1) / 0.2) * ease((1.6 - s) / 0.48);
      const dip =
        arc(s / 0.2) + arc((s - 0.74) / 0.2) + 0.6 * arc((s - 1.36) / 0.24);
      jump = 3.55 * arc((s - 0.2) / 0.54) + 2.6 * arc((s - 0.94) / 0.42);
      body.y -= dip;
      head.y -= dip * 1.4;
      head.pitch -= up * 0.15;
      head.roll += up * Math.sin(s * 5) * 0.085;
      for (const hand of [left, right]) {
        hand.x *= 1 + 0.34 * up;
        hand.y += 10 * up + jump - dip * 2.3;
        hand.roll += (hand === left ? -1 : 1) * up * 0.52;
      }
      break;
    }
    case "bow": {
      const s = beat(1.95);
      const bow = ease(s / 0.62) * ease((1.95 - s) / 0.72);
      body.pitch = bow * 0.58;
      const offset = head.y - body.y;
      head.y = body.y + offset * Math.cos(body.pitch);
      head.z = offset * Math.sin(body.pitch);
      head.pitch = 0.86 * bow;
      for (const hand of [left, right]) {
        hand.x *= 1 - 0.26 * bow;
        hand.y -= bow * 2.9;
        hand.z += bow * 2.2;
      }
      break;
    }
  }
  body.roll = head.roll * 0.36;
  return { body, head, left, right, jump, notes };
}
