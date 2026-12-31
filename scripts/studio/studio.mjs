// A Tidehaven building. Coordinates are in game tiles, Y upwards, +Z front.
// The game compiles each mesh, lights its faces and resolves depth and outlines.
const ink = 0x283345,
  iron = 0x53647a;
const bark = 0x593438,
  oak = 0x99543a,
  cedar = 0xc77a44;
const honey = 0xeda85d,
  pine = 0xffcd84,
  gold = 0xffbc37;
const coral = 0xee4d31,
  teal = 0x188483;
const front = (-Math.atan2(10, 22) * 2) / Math.PI;
const tilt = 0.57;

function deck({ box }) {
  const boards = [0xc47b4a, 0xd68b49, 0xd59050, 0xc77a44, 0xe09857];
  box(0, -0.55, 3, 45, 0.36, 19, bark);
  for (let row = -4; row <= 8; row++) {
    const z = row * 1.54;
    for (let i = -5; i <= 5; i++) {
      const x = i * 4.85 + (row % 2) * 2.42;
      const seed = Iso.hash(i, row, 130);
      const color = boards[Math.floor(seed * boards.length)];
      box(x, -0.2, z, 4.805, 0.2, 1.49, color);
      box(x, 0, z - 0.65, 4.73, 0.008, 0.092, Iso.shade(color, 1.17));
      for (const side of [-1, 1])
        box(x + 2.21 * side, 0.01, z + 0.1, 0.106, 0.014, 0.22, oak);
      for (let j = 0; j < 9; j++) {
        const u = Iso.hash(row, i, j) * 3.9 - 1.95;
        const v = Iso.hash(i, row, j + 10) * 1.2 - 0.56;
        box(
          x + u,
          0.003,
          z + v,
          0.13 + Iso.hash(i, row, j) * 0.66,
          0.01,
          0.09,
          Iso.shade(color, j % 3 ? 0.9 : 1.11),
        );
      }
    }
  }
}

function wall({ box }) {
  // Deep-set enamel and bolted timber surround for the live screen.
  box(0, 0.17, 0, 32.22, 20.72, 0.62, bark);
  box(0, 0.28, 0.3, 32.14, 20.46, 0.23, cedar);
  box(0, 0.43, 0.43, 31.94, 20.17, 0.2, gold);
  box(0, 0.51, 0.55, 31.82, 19.99, 0.16, ink);
  box(0, 0.06, 0.54, 32.54, 0.24, 0.59, oak);
  box(0, 0.29, 0.54, 32.56, 0.075, 0.61, honey);
  box(0, 0.16, 0.9, 4.65, 0.7, 0.15, ink);
  box(-1.87, 0.36, 1, 0.37, 0.27, 0.18, coral);
  for (const s of [-1, 1]) {
    for (const y of [0.34, 19.69]) {
      box(15.92 * s, y, 0.75, 0.51, 0.91, 0.3, iron);
      box(15.61 * s, y + 0.32, 0.76, 0.45, 0.32, 0.28, iron);
      for (const dy of [0.16, 0.6])
        box(15.92 * s, y + dy, 0.92, 0.14, 0.14, 0.09, gold);
    }
    // Pier railing and the corner post.
    for (const y of [0.77, 1.79]) {
      box(18.14 * s, y, -3.15, 4.35, 0.34, 0.27, cedar);
      box(18.14 * s, y + 0.34, -3.15, 4.4, 0.075, 0.29, honey);
    }
    for (const x of [16.72, 19.53]) {
      box(x * s, 0, -2.88, 0.48, 2.36, 0.52, oak);
      box(x * s, 2.26, -2.88, 0.57, 0.15, 0.58, pine);
      for (const y of [0.38, 1.86])
        box(x * s, y, -2.58, 0.14, 0.13, 0.06, iron);
    }
    box(s * 19.8, 0, -3.7, 0.72, 20.6, 0.87, oak);
    box(s * 19.55, 0, -3.24, 0.13, 20.6, 0.08, honey);
    for (const y of [2.84, 3.12, 15.76, 16.04, 17.95]) {
      box(s * 19.8, y, -3.7, 0.87, 0.18, 1.02, y > 17 ? iron : 0xe0a857);
    }
    // Stepped terracotta tiles like the cabin awning on the island.
    box(s * 18.19, 18.11, -0.4, 4.31, 0.72, 1.4, bark);
    box(s * 18.19, 18.35, 0.33, 4.35, 0.23, 0.12, honey);
    for (let i = 0; i < 8; i++)
      for (let j = 0; j < 5; j++) {
        const x = (16.44 + i * 0.51 + 0.1 * (j % 2)) * s;
        const y = 18.64 + j * 0.33;
        const z = 0.35 - j * 0.54;
        box(
          x,
          y,
          z,
          0.49,
          0.36,
          0.76,
          [0xd7412a, 0xbe3929, 0xe6532b][(i + j) % 3],
        );
        box(x + s * 0.185, y, z, 0.09, 0.38, 0.79, 0xef6234);
      }
  }
}

function platform({ face, box }) {
  // Faceted rim, brass bindings and a boarded top.
  const n = 24;
  const point = (i, h, r) => [
    Math.sin((i * 2 * Math.PI) / n) * r,
    h,
    Math.cos((i * 2 * Math.PI) / n) * r,
  ];
  for (const [y, h, r, c] of [
    [0, 0.17, 3.18, bark],
    [0.17, 0.14, 3.15, honey],
    [0.31, 0.43, 3.04, teal],
    [0.74, 0.11, 3.16, ink],
    [0.85, 0.12, 3.2, gold],
    [0.97, 0.09, 3.08, oak],
  ]) {
    const cap = [];
    for (let i = 0; i < n; i++) {
      face(
        [
          point(i, y, r),
          point(i + 1, y, r),
          point(i + 1, y + h, r),
          point(i, y + h, r),
        ],
        c,
      );
      cap.push(point(i, y + h, r));
      if (c === teal && i % 2 === 0) {
        const [x, v, z] = point(i + 0.5, y + 0.12, r);
        box(x, v, z, 0.16, 0.16, 0.16, pine);
      }
    }
    face(cap, c);
  }
  for (let i = -5; i <= 5; i++) {
    const z = i * 0.525,
      width = 2 * Math.sqrt(2.95 ** 2 - z * z);
    box(0, 1.06, z, width, 0.04, 0.48, i % 2 ? honey : 0xdb9047);
    for (const sign of [-1, 1])
      box(sign * (width * 0.5 - 0.17), 1.105, z, 0.085, 0.012, 0.13, oak);
  }
}

function lantern({ box }) {
  box(0, 1.08, 0, 0.07, 1.85, 0.07, ink);
  for (const [y, r, h, c] of [
    [0, 0.81, 0.15, ink],
    [0.15, 0.66, 0.77, 0xffbc37],
    [0.93, 0.86, 0.14, ink],
    [1.07, 0.65, 0.17, teal],
    [1.24, 0.32, 0.12, gold],
  ])
    box(0, y, 0, r, h, r, c);
  box(0, 0.24, 0.34, 0.43, 0.54, 0.05, 0xffffbd);
  for (const x of [-0.34, 0.34]) box(x, 0.11, 0.32, 0.067, 0.85, 0.079, iron);
}

export function studio(ctx, dusk) {
  const parts = { deck, wall, platform, lantern };
  const make = Buildings.make;
  Buildings.make = (key, g) => (parts[key] ? parts[key](g) : make(key, g));
  const place = (name, x, y, zoom = 1, angle = front, amount = tilt) =>
    Iso.withLens(angle, amount, zoom, () => Iso.draw(ctx, name, x, y));
  const shade = (x, y, w, h) => Iso.ellipse(ctx, x, y, w, h, "#32203666");
  place("deck", 480, 461, 1, front + 0.057);
  ctx.fillStyle = "#34203859";
  ctx.fillRect(0, 416, 960, 56);
  ctx.fillStyle = "#3a20352e";
  ctx.fillRect(0, 463, 960, 4);
  place("wall", 480, 461);
  for (const s of [-1, 1]) {
    const edge = s === -1 ? 0 : 960;
    place("lantern", edge - s * 38, 88, 1.3, -0.09);
    const base = edge - s * 28;
    shade(base, 463, 60, 19);
    place(
      s < 0 ? "tree:apple:1" : "tree:apple:5",
      edge - s * 5,
      440,
      2.55,
      0,
      0.18,
    );
    place("nature:bush:2", base, 455, 2.4, 0, 0.25);
    place("fence", edge - s * 42, 470, 2.44, front - s * 0.17, 0.36);
    place("nature:bush:1", edge - s * 4, 485, 1.9, 0, 0.24);
    Nature.draw(ctx, "flowers", base, 476, 2, 1.42);
    Nature.draw(ctx, "flowers", edge - s * 54, 477, 5, 1.1);
    Nature.draw(ctx, "grass", edge - s * 54, 484, 4, 1.3);
  }
  shade(165, 497, 83, 29);
  place("platform", 152, 491);
  shade(161, 469, 28, 7);
  shade(152, 466, 12, 4);
  if (dusk) {
    ctx.fillStyle = "#34205e52";
    ctx.fillRect(0, 0, 960, 540);
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (const x of [38, 922]) {
      for (let r = 44; r >= 4; r -= 4)
        Iso.ellipse(ctx, x, 72, r, r, "#ff912111");
      for (let r = 90; r >= 10; r -= 10)
        Iso.ellipse(ctx, x, 479, r, r / 3, "#ff7b110b");
    }
    ctx.restore();
  }
  Buildings.make = make;
}
