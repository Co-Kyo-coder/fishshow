// The view through the windows, in the game's native isometric pixels.
const { Iso, Nature } = window;
const { sin, cos, hypot, floor, round, min, max } = Math;
const hash = Iso.hash;
const sea = [
  0xfffce0, 0x9ef3da, 0x69e3cf, 0x3accc5, 0x1cb8bf, 0x11a4b6, 0x138fad,
];
const grass = [
  0x78ac47, 0x85b94d, 0x8fc350, 0x98c954, 0x9fcf5c, 0xa5d45b, 0xafd966,
  0xbadc68,
];

function water(ctx, shore) {
  const { width, height } = ctx.canvas;
  const image = ctx.createImageData(width, height);
  const pixels = new Uint32Array(image.data.buffer);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      // The banks stay in the ground plane, so the surf is foreshortened too.
      const d = shore
        ? shore(x, y)
        : min(
            hypot(x - 51, (y - 232) * 1.75) - 50,
            hypot(x - 922, (y - 140) * 1.75) - 39,
            max(17, (397 - y) * 1.6),
          );
      const u = floor(x / 2),
        v = floor(y / 2);
      const ripple =
        sin(u * 0.24 + v * 0.31) +
        0.6 * cos(v * 0.67 - u * 0.16) +
        hash(u, v) -
        0.4;
      const wave = d + 3.3 * ripple;
      let tone =
        wave < 2
          ? 0
          : wave < 6
            ? 1
            : wave < 14
              ? 2
              : wave < 24
                ? 3
                : wave < 43
                  ? 4
                  : wave < 76
                    ? 5
                    : 6;
      const swell =
        sin(v * 0.1 + u * 0.058) +
        sin(v * 0.21 - u * 0.081) +
        0.6 * cos(u * 0.13 + v * 0.19) +
        hash(u, v) -
        0.5;
      if (d > 30 && swell > 1.25) tone--;
      if (d > 30 && swell < -1) tone++;
      const foam = Math.abs(d - 6 - 3 * sin(x * 0.097 + y * 0.07)) < 1;
      pixels[y * width + x] = Iso.pix(foam ? 0xe5fffa : sea[min(6, tone)]);
    }
  ctx.putImageData(image, 0, 0);
  for (let i = 0; i < (shore ? 720 : 1250); i++) {
    const x = floor(hash(i, 11) * width),
      y = floor(hash(i, 21) * height),
      s = hash(i, 31);
    ctx.fillStyle =
      s > 0.95
        ? "#edffff"
        : s > 0.72
          ? "#c5fffd"
          : s > 0.3
            ? "#9aede979"
            : "#0a57792b";
    if (s > 0.95) ctx.fillRect(x, y - 2, 1, 5);
    ctx.fillRect(x - 2, y, s > 0.95 ? 5 : round(2 + s * 6), 1);
  }
  const gulls = shore
    ? [
        [161, 72, 5],
        [183, 64, 6],
        [202, 79, 5],
      ]
    : [
        [33, 89, 5],
        [51, 97, 4],
        [62, 81, 5],
      ];
  for (const [x, y, span] of gulls) {
    for (let i = -span; i <= span; i++) {
      const rise = round(Math.abs(i) * 0.61);
      ctx.fillStyle = "#407791";
      ctx.fillRect(x + i, y - rise + 1, 1, 1);
      ctx.fillStyle = "#fffcea";
      ctx.fillRect(x + i, y - rise, 1, 1);
    }
  }
}

function island(ctx, ox, oy, rows, w = 80, h = 56) {
  const ground = Iso.buffer(w * 2, h * 2);
  const point = (x, z) => Iso.coords(x, 0, z, w, h);
  function turf(u, v) {
    const noise =
      sin(u * 0.07 + v * 0.17) +
      sin(u * 0.21 - v * 0.11) +
      cos(u * 0.13 + v * 0.04);
    return Iso.pix(
      grass[
        hash(u, v) < 0.02
          ? 0
          : min(7, max(1, floor(3.6 + noise + hash(u >> 1, v >> 1))))
      ],
    );
  }
  for (const [j, row] of rows.entries())
    for (let i = 0; i < row.length; i++) {
      if (row[i] === ".") continue;
      const x = i - row.length / 2,
        z = j - rows.length / 2;
      const top = [
        point(x, z),
        point(x + 1, z),
        point(x + 1, z + 1),
        point(x, z + 1),
      ];
      const path = (u, v) => Iso.pix(hash(u, v) < 0.15 ? 0xdca75d : 0xf1cb81);
      ground.face(top, row[i] === "=" ? path : turf, true);
      for (const [a, b, shade] of [
        [1, 2, 0.73],
        [2, 3, 0.94],
      ]) {
        const lower = (p) => [p[0], p[1] + 7, p[2] - 0.45];
        const ink = (u, v) => {
          const t = (u - top[a][0]) / (top[b][0] - top[a][0]);
          const h = v - top[a][1] - (top[b][1] - top[a][1]) * t + hash(u, v);
          return Iso.pix(
            Iso.shade(h < 2 ? 0x588439 : h < 3 ? 0x755034 : 0xb77c42, shade),
          );
        };
        ground.face([top[a], top[b], lower(top[b]), lower(top[a])], ink, true);
      }
    }
  ctx.drawImage(ground.finish(false), ox - w, oy - h);
}

// Project the game's sunlight mask back onto the same ground plane as its prop.
function props(ctx, dusk, items) {
  const sun = Iso.sunAt(dusk ? 1010 : 834);
  const [a, b] = Iso.project(1, 0),
    [c, d] = Iso.project(0, 1);
  for (const [kind, x, y] of items) {
    const { width, height, scale, ox, oy, depth } = Iso.sunShadow(kind, sun);
    const mask = Iso.canv(width, height).getContext("2d");
    const image = mask.createImageData(width, height);
    const pixels = new Uint32Array(image.data.buffer);
    for (let i = 0; i < depth.length; i++)
      if (depth[i] > -999) pixels[i] = Iso.pix(0x112f47);
    mask.putImageData(image, 0, 0);
    ctx.save();
    ctx.globalAlpha = dusk ? 0.29 : 0.36;
    ctx.transform(a / scale, b / scale, c / scale, d / scale, x, y);
    ctx.drawImage(mask.canvas, -ox, -oy);
    ctx.restore();
  }
  items.sort((p, q) => p[2] - q[2]);
  for (const [kind, x, y] of items) Iso.draw(ctx, kind, x, y);
}

export function harbour(ctx, dusk) {
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  water(ctx);
  Iso.withLens(0, 0, 0.66, () => {
    island(ctx, 51, 225, [
      "..###..",
      ".#####.",
      "#######",
      "#######",
      ".#####.",
      "..####.",
    ]);
    props(ctx, dusk, [
      ["tree:pine:6", 21, 217],
      ["tree:pine:3", 84, 215],
      [dusk ? "prop:lighthouse:0:lit" : "prop:lighthouse", 51, 222],
      ["nature:bush:3", 24, 238],
      ["nature:rock:2", 77, 241],
    ]);
    Nature.draw(ctx, "flowers", 36, 245, 2, 0.8);
    Nature.draw(ctx, "flowers", 58, 247, 5, 0.8);
    island(ctx, 922, 133, [".###.", "#####", "#####", ".####", "..##."]);
    props(ctx, dusk, [
      ["tree:pine:1", 939, 127],
      ["tree:apple:2", 914, 127],
      ["nature:bush:4", 892, 133],
      ["nature:rock:1", 944, 142],
      ["dock", 905, 165],
    ]);
    Nature.draw(ctx, "flowers", 928, 147, 3, 0.8);
  });
  Iso.withLens(0.08, 0, 0.85, () => {
    for (let i = 0; i < 110; i++) {
      const f = i / 110;
      const side = (i % 2 ? 1 : -1) * (0.68 + f * 0.75 + hash(i, 21) * 0.22);
      const [dx, dy] = Iso.project(0.92 - f * 3.4, side);
      ctx.fillStyle = i % 3 ? "#b5f4ef9a" : "#edfff8";
      ctx.fillRect(round(909 + dx), round(245 + dy), round(2 + f * 3), 1);
    }
    props(ctx, dusk, [["boat", 909, 244]]);
  });
  if (dusk) {
    ctx.fillStyle = "#4e356894";
    ctx.globalCompositeOperation = "multiply";
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.globalCompositeOperation = "lighter";
    for (const [x, y, radius] of [
      [51, 145, 26],
      [923, 240, 15],
    ]) {
      for (let r = radius; r > 0; r -= 2)
        Iso.ellipse(ctx, x, y, r, r, "#ff9b2814");
    }
    for (const [x, y] of [
      [50, 269],
      [923, 258],
    ]) {
      for (let j = 0; j < 22; j++) {
        ctx.fillStyle = j % 4 ? "#ff973144" : "#ffaf48b0";
        ctx.fillRect(
          round(x + (hash(j, x) - 0.5) * 23),
          y + j * 2,
          round(2 + 5 * hash(j, y)),
          1,
        );
      }
    }
  }
  ctx.restore();
}

// A small village above the opening titles. The row extents define both the
// land tiles and the shallow-water distance field in the same camera space.
export function opening(ctx, dusk) {
  const banks = [
    [-3, 2],
    [-6, 4],
    [-7, 5],
    [-8, 7],
    [-9, 8],
    [-9, 9],
    [-9, 9],
    [-8, 9],
    [-6, 8],
    [-4, 6],
    [-2, 4],
  ];
  const rows = banks.map(([left, right], j) =>
    Array.from({ length: 19 }, (_, i) => {
      const x = i - 9;
      if (x < left || x > right) return ".";
      return (j >= 6 && x === 0) || (j === 7 && x > 0 && x <= 5) ? "=" : "#";
    }).join(""),
  );
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  Iso.withLens(0, 0.14, 0.79, () => {
    water(ctx, (u, v) => {
      const [x, z] = Iso.inverse(u - 378, v - 130);
      let nearest = 36;
      for (let j = 0; j < banks.length; j++) {
        const [left, right] = banks[j];
        const dx = max(0, left - x - 0.5, x - right - 0.5);
        const dz = max(0, Math.abs(z - j + 5) - 0.5);
        nearest = min(nearest, dx * dx + dz * dz);
      }
      return Math.sqrt(nearest) * 17;
    });
    island(ctx, 378, 123, rows, 200, 112);
    props(ctx, dusk, [
      ["tree:pine:3", 348, 79],
      ["tree:pine:0", 365, 76],
      ["tree:pine:9", 424, 82],
      ["tree:apple:1", 442, 86],
      ["tree:pine:4", 465, 98],
      ["tree:pine:3", 500, 119],
      ["tree:pine:1", 262, 94],
      ["tree:apple:5", 238, 104],
      ["nature:rock:5", 222, 114],
      ["tree:pine:8", 251, 132],
      [dusk ? "prop:lighthouse:0:lit" : "prop:lighthouse", 306, 133],
      ["cabin", 386, 114],
      ["market", 463, 141],
      ["tree:apple:3", 520, 146],
      ["nature:rock:6", 532, 158],
      ["nature:bush:7", 493, 158],
      ["nature:bush:4", 282, 147],
      ["nature:bush:3", 421, 143],
      ["nature:rock:2", 452, 173],
      ["lamp", 350, 150],
      ["lamp", 434, 163],
      ["fence", 386, 170],
      ["fence", 403, 174],
      ["dock", 323, 183],
      ["boat", 247, 182],
    ]);
    for (const [x, y, variant] of [
      [325, 156, 0],
      [365, 165, 3],
      [411, 159, 4],
      [480, 171, 2],
      [435, 182, 3],
      [377, 181, 2],
      [298, 153, 4],
    ]) {
      Nature.draw(ctx, "flowers", x, y, variant, 0.8);
    }
  });
  if (dusk) {
    ctx.globalCompositeOperation = "multiply";
    ctx.fillStyle = "#4e356894";
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.globalCompositeOperation = "lighter";
    for (const [x, y, radius] of [
      [306, 37, 31],
      [350, 119, 17],
      [434, 132, 17],
      [360, 100, 11],
      [396, 109, 11],
      [447, 108, 11],
      [479, 116, 11],
      [261, 176, 14],
    ]) {
      for (let r = radius; r > 0; r -= 2)
        Iso.ellipse(ctx, x, y, r, r, "#ff9b2814");
    }
  }
  ctx.restore();
}
