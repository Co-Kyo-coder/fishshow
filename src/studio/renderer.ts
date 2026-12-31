import { anchorOrigin, createAnchor } from "./anchor";
import {
  day,
  dusk,
  openingDay,
  openingDusk,
  pedestal,
  screen,
  seaGlints,
} from "./set";
import {
  fps,
  perFrame,
  numberLabel,
  type Cut,
  type Look,
  type Material,
} from "./script";

function aperture(cut: Cut, frame: number, local: number, frames: number) {
  if (!cut.audio)
    return local >= frames - 3
      ? 0
      : [0.3, 0.84, 0.47, 0, 0.59, 0.19, 0.95, 0][frame % 8];
  // Use a short peak envelope, including consonants between syllables.
  let power = 0;
  for (let i = frame * perFrame; i < (frame + 1) * perFrame; i += 4)
    power += cut.audio[i] ** 2;
  return Math.min(1, Math.sqrt(power / (perFrame / 4)) / 2700);
}

function split(
  ctx: CanvasRenderingContext2D,
  text: string,
  width: number,
  limit: number,
) {
  const lines: string[] = [];
  let line = "";
  for (const char of text) {
    if (ctx.measureText(line + char).width > width) {
      if (lines.length === limit - 1) {
        line = Array.from(line).slice(0, -1).join("") + "…";
        break;
      }
      lines.push(line);
      line = "";
    }
    line += char;
  }
  return [...lines, line];
}

export function renderer(canvas: HTMLCanvasElement) {
  canvas.width = 1280;
  canvas.height = 720;
  const ctx = canvas.getContext("2d", { alpha: false })!;
  const { x, y, w, h } = screen;
  const anchor = createAnchor();
  const font = (size: number) => {
    ctx.font =
      "bold " + size + 'px "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';
  };
  function centered(
    text: string,
    x: number,
    y: number,
    w: number,
    h: number,
    maxSize: number,
    limit: number,
  ) {
    let size = maxSize;
    font(size);
    while (
      size > 26 &&
      ctx.measureText(text).width > w * limit &&
      size > maxSize * 0.68
    )
      font((size -= 2));
    const lines = split(ctx, text, w, limit);
    const gap = Math.min(size * 1.27, h / lines.length);
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#102a40";
    ctx.lineWidth = Math.max(5, size * 0.13);
    lines.forEach((line, i) => {
      const baseline = y + (i - (lines.length - 1) / 2) * gap;
      ctx.strokeText(line, x, baseline + 3, w);
      ctx.strokeText(line, x, baseline, w);
      ctx.fillText(line, x, baseline, w);
    });
  }
  return (
    cut: Cut,
    frame: number,
    title: string,
    sources: Material[],
    look: Look,
  ) => {
    frame = Math.min(cut.frames - 1, Math.max(0, Math.floor(frame)));
    const index = cut.cues.findIndex((cue) => frame < cue.start + cue.frames);
    const { scene, start, frames, lines } = cut.cues[index];
    const local = frame - start;
    const elapsed = local / fps,
      t = frame / fps;
    const source = sources[scene.source - 1];
    const pictures = look.pictures && source?.stills;
    const still =
      pictures && pictures[Math.floor((local * pictures.length) / frames)];
    const mouth = aperture(cut, frame, local, frames);

    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(look.dusk ? dusk : day, 0, 0, canvas.width, canvas.height);
    seaGlints(ctx, t, look.dusk, false);
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    font(12);
    ctx.fillStyle = "#fff6ce";
    ctx.fillText("O N   A I R", 649, 611, 108);
    const center = x + w / 2;
    if (still) {
      ctx.fillStyle = "#0c1a30";
      ctx.fillRect(x, y, w, h);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      const k = Math.min(w / still.naturalWidth, h / still.naturalHeight);
      ctx.drawImage(
        still,
        center - (still.naturalWidth * k) / 2,
        y + (h - still.naturalHeight * k) / 2,
        still.naturalWidth * k,
        still.naturalHeight * k,
      );
      // Fade the source label so details in the original image remain visible.
      const continued = cut.cues[index - 1]?.scene.source === scene.source;
      ctx.globalAlpha = continued
        ? 0
        : Math.max(0, Math.min(1, (2.75 - elapsed) * 3));
      font(25);
      const label = split(ctx, source.title, w - 268, 1)[0];
      const length = ctx.measureText(label).width + 42;
      ctx.fillStyle = "#092037ec";
      ctx.fillRect(x + 202, y + h - 72, length, 54);
      ctx.fillStyle = "#fff9e7";
      ctx.fillText(label, x + 202 + length / 2, y + h - 45);
      ctx.fillStyle = "#ffc452";
      ctx.fillRect(x + 134, y + h - 72, 68, 54);
      ctx.fillStyle = "#102438";
      ctx.fillText(numberLabel(scene.source), x + 168, y + h - 45);
      ctx.globalAlpha = 1;
    } else {
      ctx.drawImage(look.dusk ? openingDusk : openingDay, x, y, w, h);
      seaGlints(ctx, t, look.dusk, true);
      ctx.fillStyle = "#fff9e7";
      centered(
        source?.title ?? title,
        center,
        396,
        w - 100,
        146,
        source ? 53 : 69,
        2,
      );
      const byline = source
        ? numberLabel(scene.source) + "   /   " + (source.author || "视频精选")
        : "F I S H S H O W";
      font(24);
      const labelWidth = Math.ceil(
        Math.min(w - 260, ctx.measureText(byline).width) / 2,
      );
      ctx.fillStyle = "#102a40";
      ctx.fillRect(center - labelWidth - 24, 481, 2 * labelWidth + 48, 42);
      ctx.fillStyle = "#ffbd40";
      for (const sign of [-1, 1])
        ctx.fillRect(center + sign * (labelWidth + 18) - 2, 490, 4, 24);
      ctx.fillStyle = "#fff4c9";
      ctx.fillText(byline, center, 503, labelWidth * 2);
    }
    // The actor is in front of the LED wall, at the podium's contact shadow.
    // Keep the rig aligned with output pixels for crisp eyes and boot edges.
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.translate(pedestal.x - anchorOrigin.x, pedestal.y - anchorOrigin.y);
    anchor(ctx, look.host, scene, t, elapsed, frames / fps, mouth);
    ctx.restore();

    const line =
      lines.find(({ end }) => (local - 1) / Math.max(1, frames - 4) < end) ??
      lines.at(-1);
    const caption = look.subtitles ? line?.line : title;
    const text = caption || title;
    font(38);
    const width = Math.min(922, ctx.measureText(text).width);
    const middle = Math.max(640, 335 + width / 2);
    ctx.lineJoin = "round";
    ctx.lineWidth = 8;
    ctx.strokeStyle = "#0c1a30";
    ctx.strokeText(text, middle, 673, width);
    ctx.fillStyle = "#fff9e9";
    ctx.fillText(text, middle, 673, width);
    return index;
  };
}
