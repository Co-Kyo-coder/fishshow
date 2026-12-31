import type { Scene, Look } from "./script";
import { hip, motion, neck } from "./motion";
import islanders from "./islanders.json";

// Orthographic voxel rig. Each visible box face projects to a parallelogram.
// A small depth buffer keeps the fringe, eyes and moving hands occluding
// each other correctly as the head turns and pitches.
type Vec = [number, number, number];
const ink = 0x18253a;
// Ground contact at the midpoint between the boots, in the 160 × 136 layer.
export const anchorOrigin = { x: 80, y: 120 };
const heading = 0.21;
const elevation = 0.23;

function project(x: number, y: number, z: number, yaw: number): Vec {
  const front = z * Math.cos(yaw) - x * Math.sin(yaw);
  return [
    x * Math.cos(yaw) + z * Math.sin(yaw),
    y * Math.cos(elevation) + front * Math.sin(elevation),
    front * Math.cos(elevation) - y * Math.sin(elevation),
  ];
}

// Account for different hats and hair without resampling the rasterised rig.
const scales = islanders.shapes.map(({ head }) => {
  const top = Math.min(
    ...(head as Box[]).map(
      ([x, y, z, w, h, d]) =>
        project(x + w / 2, -neck - y - h, z - d / 2, heading)[1],
    ),
  );
  return 97 / -top;
});

function shade(color: number, k: number) {
  const channel = (n: number) =>
    Math.min(255, Math.round(((color >> n) & 255) * k));
  return (channel(0) << 16) | (channel(8) << 8) | channel(16) | 0xff000000;
}

function rig(ctx: CanvasRenderingContext2D) {
  const { width: w, height: h } = ctx.canvas;
  const image = ctx.createImageData(w, h);
  const pixels = new Uint32Array(image.data.buffer);
  const depth = new Float32Array(w * h);
  function face(origin: Vec, a: Vec, b: Vec, color: number) {
    const [ox, oy, oz] = origin;
    const [ax, ay, az] = a,
      [bx, by, bz] = b;
    const det = ax * by - ay * bx;
    if (Math.abs(det) < 0.01) return;
    const left = Math.max(
      0,
      Math.floor(ox + Math.min(0, ax) + Math.min(0, bx)),
    );
    const top = Math.max(0, Math.floor(oy + Math.min(0, ay) + Math.min(0, by)));
    const right = Math.min(
      w,
      Math.ceil(ox + Math.max(0, ax) + Math.max(0, bx)),
    );
    const bottom = Math.min(
      h,
      Math.ceil(oy + Math.max(0, ay) + Math.max(0, by)),
    );
    for (let y = top; y < bottom; y++)
      for (let x = left; x < right; x++) {
        const dx = x + 0.5 - ox,
          dy = y + 0.5 - oy;
        const u = (dx * by - dy * bx) / det,
          v = (dy * ax - dx * ay) / det;
        if (u < 0 || v < 0 || u > 1 || v > 1) continue;
        const z = oz + u * az + v * bz,
          i = y * w + x;
        if (z >= depth[i]) {
          depth[i] = z;
          pixels[i] = color;
        }
      }
  }

  function part(
    cx: number,
    cy: number,
    cz: number,
    yaw = 0,
    pitch = 0,
    roll = 0,
  ) {
    const c = Math.cos,
      s = Math.sin;
    function rotate(x: number, y: number, z: number): Vec {
      const px = x * c(roll) - y * s(roll);
      const py = x * s(roll) + y * c(roll);
      return project(
        px,
        py * c(pitch) + z * s(pitch),
        z * c(pitch) - py * s(pitch),
        yaw,
      );
    }
    const axes = [rotate(1, 0, 0), rotate(0, 1, 0), rotate(0, 0, 1)];
    return function box(
      x: number,
      y: number,
      z: number,
      w: number,
      h: number,
      d: number,
      tint: number,
    ) {
      const [u, v, t] = rotate(x, y, z);
      const center = [cx + u, cy + v, cz + t];
      const size = [w, h, d];
      const edges = axes.map(([x, y, z], i): Vec => [
        x * size[i],
        y * size[i],
        z * size[i],
      ]);
      for (let i = 0; i < 3; i++) {
        const [nx, ny, nz] = axes[i];
        if (Math.abs(nz) < 0.001) continue;
        const sign = Math.sign(nz),
          a = edges[(i + 1) % 3],
          b = edges[(i + 2) % 3];
        const light = sign * (-0.42 * nx - 0.68 * ny + 0.58 * nz);
        const k = 0.63 + 0.63 * Math.max(0, light);
        const origin = center.map(
          (o, j) => o + (sign * edges[i][j] - a[j] - b[j]) / 2,
        ) as Vec;
        face(origin, a, b, shade(tint, k));
      }
    };
  }
  return {
    part,
    begin() {
      depth.fill(-Infinity);
      pixels.fill(0);
    },
    end() {
      // A single pixel keyline at the outer silhouette.
      for (let i = w; i < pixels.length - w; i++) {
        if (
          !pixels[i] &&
          (pixels[i - w] > 0 ||
            pixels[i - 1] > 0 ||
            pixels[i + 1] > 0 ||
            pixels[i + w] > 0)
        )
          depth[i] = 0;
      }
      for (let i = 0; i < pixels.length; i++)
        if (!pixels[i] && depth[i] === 0) pixels[i] = shade(ink, 0.94);
      ctx.putImageData(image, 0, 0);
    },
  };
}

// Tidehaven coordinates are centred in X/Z but Y starts at the bottom
// of a box. The game uses +Y up, the studio depth buffer uses +Y down.
type Box = [number, number, number, number, number, number, string];
type Joint = ReturnType<ReturnType<typeof rig>["part"]>;
type Paint = Record<string, number>;

function pose(
  box: Joint,
  boxes: Box[],
  palette: Paint,
  unit: number,
  offset = 0,
  scene?: Scene,
  blink = false,
  mouth = 0,
) {
  const smile = scene?.expression === "smile";
  const surprise = scene?.expression === "surprise";
  const focus = scene?.expression === "focus";
  for (const [x, y, z, w, h, d, key] of boxes) {
    if (scene && z >= 5.7) {
      // All built-in islanders share the same eight inset eye blocks.
      if (key === "T" && y === 1.77) continue;
      if (y < 5 && "QIJW".includes(key)) {
        if (blink) continue;
        const k = surprise ? 1.18 : focus ? 0.76 : 1;
        box(
          x * unit,
          (offset - 4.25 - (y + h / 2 - 4.25) * k) * unit,
          z * unit,
          w * unit,
          h * k * unit,
          d * unit,
          palette[key],
        );
        continue;
      }
      if (key === "Q" && y > 5 && (focus || surprise)) {
        box(
          x * unit,
          (offset - (focus ? 5.75 : 6.8)) * unit,
          6.25 * unit,
          w * unit,
          h * unit,
          d * unit,
          palette.Q,
        );
        if (focus)
          box(
            (x - Math.sign(x)) * unit,
            (offset - 5.35) * unit,
            6.25 * unit,
            0.95 * unit,
            0.5 * unit,
            d * unit,
            palette.Q,
          );
        continue;
      }
    }
    box(
      x * unit,
      (offset - y - h / 2) * unit,
      z * unit,
      w * unit,
      h * unit,
      d * unit,
      palette[key],
    );
  }
  if (!scene) return;
  if (blink)
    for (const x of [-3.15, 3.15]) {
      box(
        x * unit,
        (offset - 4.2) * unit,
        6.06 * unit,
        2 * unit,
        0.65 * unit,
        0.4 * unit,
        palette.Q,
      );
      if (smile)
        for (const side of [-1, 1])
          box(
            (x + side) * unit,
            (offset - 3.75) * unit,
            6.06 * unit,
            0.58 * unit,
            0.8 * unit,
            0.4 * unit,
            palette.Q,
          );
    }
  const open = Math.round(mouth * 5) + (surprise ? 2 : 0);
  const y = (offset - 1.9) * unit;
  const w = (smile ? 2.05 : surprise ? 1.25 : 1.55) * unit;
  const z = 5.9 * unit;
  box(0, y, z, w, 2 + open, 1, open || smile ? 0x743735 : palette.T);
  if (open > 1) box(0, y + open * 0.33, z + 1, w * 0.64, 2, 1, 0xfa8880);
  if (smile)
    for (const side of [-1, 1])
      box((side * w) / 2, y - 1 - open * 0.4, z, 2, 2, 1, 0x743735);
}

// The gloves and the open script share the same voxel depth buffer.
function page(box: Joint, unit: number, side: number, headline: number) {
  const x = side * 3.64 * unit;
  const width = 7.18 * unit;
  box(x, 0, 0, width, 9.4 * unit, 0.33 * unit, 0xfff5ce);
  for (const face of [-1, 1]) {
    const z = face * 0.19 * unit;
    box(x, -3.3 * unit, z, 5.4 * unit, 1.03 * unit, 0.12 * unit, headline);
    for (let line = 0; line < 4; line++) {
      const indent = line === 3 ? 1.8 : (line % 2) * 0.5;
      box(
        x - (face * indent * unit) / 2,
        (-1.65 + line * 1.32) * unit,
        z,
        (5.15 - indent) * unit,
        0.47 * unit,
        0.12 * unit,
        0x485b69,
      );
    }
  }
}

// Brief pixel highlights at the peak of a jump or the instant of a clap.
function accents(
  ctx: CanvasRenderingContext2D,
  action: Scene["action"],
  m: ReturnType<typeof motion>,
) {
  if (action === "cheer" && m.jump > 1) {
    const r = Math.round(m.jump * 1.65);
    for (const side of [-1, 1]) {
      const x = anchorOrigin.x + side * 53;
      const y = 44 - r * 2 + side * 6;
      ctx.fillStyle = "#ffbc3d";
      ctx.fillRect(x - r, y - 1, r * 2, 3);
      ctx.fillRect(x - 1, y - r, 3, r * 2);
      ctx.fillStyle = "#fff6c8";
      ctx.fillRect(x - 2, y - 2, 5, 5);
    }
  }
  if (action === "clap" && m.left.x - m.right.x < 8) {
    for (const side of [-1, 1]) {
      const x = anchorOrigin.x + 6 + side * 20;
      ctx.fillStyle = "#ffc84d";
      ctx.fillRect(x, 89, side * 7, 3);
      ctx.fillStyle = "#fff6c8";
      for (const dy of [-1, 1])
        for (let j = 0; j < 3; j++)
          ctx.fillRect(x + side * j * 2, 89 + (5 + j * 2) * dy, side * 3, 3);
    }
  }
}

export function createAnchor() {
  const layer = document.createElement("canvas");
  layer.width = 160;
  layer.height = 136;
  const pixels = layer.getContext("2d")!;
  const { begin, part, end } = rig(pixels);
  return function draw(
    ctx: CanvasRenderingContext2D,
    host: Look["host"],
    scene: Scene,
    t: number,
    elapsed: number,
    duration: number,
    mouth: number,
  ) {
    begin();
    const model = islanders.models[host];
    const pieces = islanders.shapes[model.shape] as unknown as Record<
      "head" | "body" | "leftHand" | "rightHand" | "leftLeg" | "rightLeg",
      Box[]
    >;
    const palette = Object.fromEntries(
      Object.entries(model.palette).map(([k, v]) => [
        k,
        parseInt(v.slice(1), 16),
      ]),
    );
    const unit = scales[model.shape];
    const m = motion(scene.action, t, elapsed, duration);
    // Origins use game coordinates (Y up), local box coordinates use Y down.
    function joint(
      x: number,
      y: number,
      z: number,
      yaw = 0,
      pitch = 0,
      roll = 0,
    ) {
      const [u, v, depth] = project(x, -y - m.jump, z, heading);
      return part(
        anchorOrigin.x + u * unit,
        anchorOrigin.y + v * unit,
        depth * unit,
        heading + yaw,
        pitch,
        roll,
      );
    }
    function at({ x, y, z, yaw, pitch, roll }: typeof m.head) {
      return joint(x, y, z, yaw, pitch, roll);
    }
    pose(joint(2.02, hip, 0), pieces.leftLeg, palette, unit);
    pose(joint(-2.02, hip, 0), pieces.rightLeg, palette, unit);
    pose(at(m.body), pieces.body, palette, unit);
    const blink =
      t % 4.1 > 3.91 ||
      (scene.expression === "smile" && elapsed < 0.55) ||
      m.body.pitch > 0.32;
    pose(at(m.head), pieces.head, palette, unit, 6, scene, blink, mouth);
    pose(at(m.left), pieces.leftHand, palette, unit);
    pose(at(m.right), pieces.rightHand, palette, unit);

    if (m.notes) {
      const { height, open } = m.notes;
      const z = 2 + 6.45 * open;
      const size = unit * open;
      const tilt = 0.18;
      const spine = joint(0, height, z, 0, tilt);
      spine(0, 0, 0, 0.48 * size, 9.6 * size, 0.56 * size, 0xba884a);
      page(joint(0, height, z, -0.09, tilt), size, -1, 0xd86735);
      page(joint(0, height, z, 0.09, tilt), size, 1, 0x1d7f82);
    }
    end();
    accents(pixels, scene.action, m);
    ctx.drawImage(layer, 0, 0);
  };
}
