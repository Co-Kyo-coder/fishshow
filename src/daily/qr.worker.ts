import jsQR from "jsqr";

// jsQR decodes one symbol at a time. Mask each detected region in this
// disposable copy only, so a second code on the same slide can be read.
self.onmessage = ({ data }: MessageEvent<ImageData>) => {
  const { width, height, data: pixels } = data;
  const results = new Set<string>();
  for (let i = 0; i < 4; i++) {
    const code = jsQR(pixels, width, height);
    if (!code) break;
    if (code.data) results.add(code.data);
    const points = Object.values(code.location).filter(Boolean);
    const xs = points.map((p) => p!.x);
    const ys = points.map((p) => p!.y);
    const left = Math.max(0, Math.floor(Math.min(...xs)));
    const right = Math.min(width, Math.ceil(Math.max(...xs)));
    const bottom = Math.min(height, Math.ceil(Math.max(...ys)));
    for (let y = Math.max(0, Math.floor(Math.min(...ys))); y < bottom; y++)
      pixels.fill(255, 4 * (y * width + left), 4 * (y * width + right));
  }
  self.postMessage([...results]);
};
