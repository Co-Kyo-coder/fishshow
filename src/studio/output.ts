import { invoke } from "@tauri-apps/api/core";
import { renderer } from "./renderer";
import {
  fps,
  sampleRate,
  schedule,
  type Cut,
  type Look,
  type Material,
  type Scene,
} from "./script";

export type Voice = { id: string; name: string; language: string };
export type Job = { signal: AbortSignal; progress: (message: string) => void };

export async function narrate(
  scenes: Scene[],
  voice: string,
  rate: number,
  { signal, progress }: Job,
) {
  if (!voice) return schedule(scenes, rate);
  const decoder = new OfflineAudioContext(1, 1, sampleRate);
  const parts: Float32Array[] = [];
  for (const [index, scene] of scenes.entries()) {
    signal.throwIfAborted();
    progress("本机配音 " + (index + 1) + " / " + scenes.length);
    const bytes = await invoke<ArrayBuffer>("studio_speak", {
      voice,
      rate,
      text: scene.text,
    });
    const buffer = await decoder.decodeAudioData(bytes);
    signal.throwIfAborted();
    parts.push(buffer.getChannelData(0));
  }
  return schedule(scenes, rate, parts);
}

// Audio time is the preview clock. If the window is briefly hidden the
// preview catches up, whereas export below renders every frame in sequence.
export function play(
  cut: Cut,
  from: number,
  update: (frame: number) => void,
  end: () => void,
) {
  const context = new AudioContext();
  let node: AudioBufferSourceNode | undefined;
  if (cut.audio) {
    const buffer = context.createBuffer(1, cut.audio.length, sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < channel.length; i++) channel[i] = cut.audio[i] / 32768;
    node = context.createBufferSource();
    node.buffer = buffer;
    node.connect(context.destination);
  }
  const start = context.currentTime;
  node?.start(start, from / fps);
  let id = 0;
  function stop() {
    cancelAnimationFrame(id);
    node?.stop();
    void context.close();
  }
  function step() {
    const frame = from + Math.floor((context.currentTime - start) * fps);
    if (frame >= cut.frames) {
      stop();
      end();
    } else {
      update(frame);
      id = requestAnimationFrame(step);
    }
  }
  id = requestAnimationFrame(step);
  return stop;
}

function jpeg(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(Error("无法生成画面，请重试。")),
      "image/jpeg",
      0.96,
    ),
  );
}
export async function saveMovie(
  cut: Cut,
  title: string,
  sources: Material[],
  look: Look,
  { progress, signal }: Job,
) {
  signal.throwIfAborted();
  progress("选择 MP4 保存位置…");
  const id = await invoke<string | null>("studio_begin", {
    title,
    frames: cut.frames,
    audio: !!cut.audio,
  });
  if (!id) return;
  const options = { headers: { "x-studio-id": id } };
  function cancel() {
    void invoke("studio_cancel", { id }).catch(() => {});
  }
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    if (cut.audio) await invoke("studio_audio", cut.audio.buffer, options);
    const canvas = document.createElement("canvas");
    const draw = renderer(canvas);
    for (let frame = 0; frame < cut.frames; frame++) {
      signal.throwIfAborted();
      if (frame % 6 === 0)
        progress(
          "正在导出 MP4 · " + Math.floor((frame / cut.frames) * 100) + "%",
        );
      draw(cut, frame, title, sources, look);
      const blob = await jpeg(canvas);
      signal.throwIfAborted();
      await invoke("studio_frame", await blob.arrayBuffer(), options);
    }
    signal.throwIfAborted();
    progress("正在保存成片…");
    return await invoke<string>("studio_finish", { id });
  } catch (error) {
    await invoke("studio_cancel", { id }).catch(() => {});
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
