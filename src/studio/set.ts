// The camera and actor mark in scripts/studio/studio.mjs, measured at 720p.
export const screen = { x: 136, y: 26, w: 1008, h: 567 };
export const pedestal = { x: 203, y: 622 };

async function load(url: URL) {
  const image = new Image();
  image.src = url.href;
  await image.decode();
  return image;
}

// Both time-of-day variants come straight from the island renderer. Keep
// its face colours, one-pixel outlines and contact shadows intact.
export const [day, dusk, openingDay, openingDusk] = await Promise.all([
  load(new URL("./stage-day.png", import.meta.url)),
  load(new URL("./stage-dusk.png", import.meta.url)),
  load(new URL("./opening-day.png", import.meta.url)),
  load(new URL("./opening-dusk.png", import.meta.url)),
]);

// Reflections on open water. Use the same clock for seeking and export.
export function seaGlints(
  ctx: CanvasRenderingContext2D,
  t: number,
  sunset: boolean,
  opening: boolean,
) {
  ctx.fillStyle = sunset ? "#ffe398" : "#defffa";
  const count = opening ? 55 : 10;
  for (let i = 0; i < count; i++) {
    const phase = i * 2.7 + t * (1.7 + (i % 3) * 0.4);
    const width = Math.round(Math.sin(phase) * (1 + (i % 5)));
    if (width <= 0) continue;
    const drift = Math.round(4 * Math.cos(phase * 0.7));
    const left = i % 2 === 0;
    const x = opening
      ? (left ? 175 : 908) + ((i * 43) % 184)
      : (left ? 44 : 1197) + ((i * 7) % 38);
    const y = opening ? 80 + ((i * 53) % 413) : 359 + i * 4;
    ctx.fillRect(x + drift - width, y, width * 2, 1);
    if (width > 3) ctx.fillRect(x + drift, y - 2, 1, 5);
  }
}
