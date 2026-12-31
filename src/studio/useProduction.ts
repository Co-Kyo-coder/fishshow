import { useEffect, useMemo, useRef, useState } from "react";
import { narrate, play, saveMovie, type Job } from "./output";
import {
  schedule,
  type Cut,
  type Look,
  type Material,
  type Scene,
} from "./script";

export function useProduction(scenes: Scene[], voice: string, rate: number) {
  const [frame, seek] = useState(0);
  const [playing, setPlaying] = useState(false);
  const stop = useRef<() => void>(undefined);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const running = useRef<AbortController>(undefined);
  const [mixed, setMixed] = useState<Cut>();
  const estimate = useMemo(() => schedule(scenes, rate), [scenes, rate]);
  const cut = mixed ?? estimate;
  const active = Math.max(
    0,
    cut.cues.findIndex((cue) => frame < cue.start + cue.frames),
  );
  useEffect(
    () => () => {
      stop.current?.();
      running.current?.abort();
    },
    [],
  );

  function pause() {
    stop.current?.();
    stop.current = undefined;
    setPlaying(false);
  }
  function focus(index: number) {
    pause();
    const cue = cut.cues[index];
    if (cue) seek(cue.start + Math.min(10, cue.frames - 1));
  }
  function clear() {
    pause();
    setError("");
    setSaved("");
  }
  function reset(next: Scene[], index = 0, newRate = rate) {
    clear();
    setMixed(undefined);
    const cue = schedule(next, newRate).cues[index];
    seek(cue ? cue.start + Math.min(10, cue.frames - 1) : 0);
  }
  async function run(task: (job: Job) => Promise<void>) {
    if (running.current) return;
    clear();
    const controller = new AbortController();
    running.current = controller;
    const { signal } = controller;
    const progress = (message: string) => {
      if (!signal.aborted) setProgress(message);
    };
    try {
      await task({ signal, progress });
    } catch (e) {
      if (!signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      running.current = undefined;
      setProgress("");
    }
  }
  async function prepare(job: Job) {
    const result = mixed ?? (await narrate(scenes, voice, rate, job));
    job.signal.throwIfAborted();
    if (result.frames > 14400)
      throw Error("成片超过 20 分钟，请缩短台词或提高语速。");
    setMixed(result);
    return result;
  }
  function preview(resume = false) {
    return run(async (job) => {
      const take = await prepare(job);
      let from = 0;
      if (resume && frame < cut.frames - 1) {
        const original = cut.cues[active],
          actual = take.cues[active];
        from =
          actual.start +
          Math.floor(
            ((frame - original.start) / original.frames) * actual.frames,
          );
      }
      seek(from);
      setPlaying(true);
      stop.current = play(take, from, seek, () => {
        seek(take.frames - 1);
        setPlaying(false);
        stop.current = undefined;
      });
    });
  }
  function save(title: string, sources: Material[], look: Look) {
    return run(async (job) => {
      const take = await prepare(job);
      seek(0);
      const path = await saveMovie(take, title, sources, look, job);
      if (path) setSaved(path);
    });
  }
  return {
    cut,
    active,
    frame,
    seek,
    playing,
    focus,
    reset,
    pause,
    clear,
    preview,
    save,
    run,
    progress,
    error,
    saved,
    estimated: !mixed && !!voice,
    cancel: () => running.current?.abort(),
  };
}
