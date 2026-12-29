import { invoke } from "@tauri-apps/api/core";

type Frame = { seconds: number; src: string };
type Sheet = {
  src: string;
  crops: {
    seconds: number;
    x: number;
    y: number;
    width: number;
    height: number;
  }[];
};
type Media = {
  embedded?: boolean;
  frames: Frame[];
  transcript: string;
  warning: string;
};

/** Only the three cropped stills are retained, never the entire preview sheets. */
export async function captureMedia(args: {
  url: string;
  localPath: string | null;
  transcribe: boolean;
  rightsConfirmed: boolean;
}): Promise<Media> {
  const {
    frames,
    embedded,
    transcript,
    warning,
    sheets = [],
  } = await invoke<Media & { sheets?: Sheet[] }>("video_media", args);
  const warnings = new Set(warning ? [warning] : []);
  for (const sheet of sheets) {
    try {
      const image = new Image();
      image.src = sheet.src;
      await image.decode();
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error();
      for (const { x, y, width, height, seconds } of sheet.crops) {
        if (
          x + width > image.naturalWidth ||
          y + height > image.naturalHeight
        ) {
          warnings.add("部分预览帧超出图片范围。");
          continue;
        }
        canvas.width = width;
        canvas.height = height;
        ctx.drawImage(image, x, y, width, height, 0, 0, width, height);
        frames.push({ seconds, src: canvas.toDataURL("image/jpeg", 0.93) });
      }
    } catch {
      warnings.add("B 站预览帧解码失败，可改用本地视频。");
    }
  }
  return { frames, embedded, transcript, warning: [...warnings].join(" ") };
}
