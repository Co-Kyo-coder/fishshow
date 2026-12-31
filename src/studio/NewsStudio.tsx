import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  CopyPlus,
  Download,
  Film,
  LoaderCircle,
  Pause,
  Play,
  Repeat1,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { desktop } from "../api";
import type { AISettings } from "../components/SubtitleAISettings";
import type { VideoRow } from "../daily/videoIndex";
import { Modal } from "../components/common";
import { renderer } from "./renderer";
import { anchorOrigin, createAnchor } from "./anchor";
import islanders from "./islanders.json";
import { type Voice } from "./output";
import { useProduction } from "./useProduction";
import {
  actions,
  clock,
  draft,
  expressions,
  fps,
  header,
  issue,
  material,
  numberLabel,
  shorten,
  type Look,
  type Material,
  type Scene,
  type Script,
} from "./script";
import "./studio.css";

type Props = {
  rows: VideoRow[];
  ai?: AISettings;
  visible: boolean;
  configure: () => void;
  onDirty: (value: boolean) => void;
  close: () => void;
};

function Cast({
  host,
  select,
}: {
  host: Look["host"];
  select: (id: Look["host"]) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const ids = Object.keys(islanders.models) as Look["host"][];
  useLayoutEffect(() => {
    const paint = createAnchor();
    for (const canvas of list.current!.querySelectorAll("canvas")) {
      const ctx = canvas.getContext("2d")!;
      ctx.setTransform(1, 0, 0, 1, 46 - anchorOrigin.x, 106 - anchorOrigin.y);
      paint(
        ctx,
        canvas.dataset.host as Look["host"],
        { source: 0, text: "", action: "idle", expression: "calm" },
        0,
        0,
        1,
        0,
      );
    }
  }, []);
  return (
    <>
      <div className="news-host">海岛主播 · {islanders.models[host].name}</div>
      <div className="news-cast" role="group" aria-label="海岛主播" ref={list}>
        {ids.map((id) => {
          const name = islanders.models[id].name;
          return (
            <button
              key={id}
              aria-pressed={id === host}
              aria-label={name}
              title={name}
              onClick={() => select(id)}
            >
              <canvas aria-hidden width={92} height={92} data-host={id} />
            </button>
          );
        })}
      </div>
    </>
  );
}

export default function NewsStudio({
  rows,
  ai,
  visible,
  configure,
  close,
  onDirty,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const draw = useRef<ReturnType<typeof renderer>>(undefined);
  const [sources, setSources] = useState<Material[]>(() => rows.map(header));
  const [loading, setLoading] = useState(true);
  const [warning, setWarning] = useState("");
  const [voices, setVoices] = useState<Voice[]>([]);
  const [voice, setVoice] = useState("");
  const [rate, setRate] = useState(1);
  const [look, setLook] = useState<Look>({
    host: "almond",
    dusk: false,
    pictures: true,
    subtitles: true,
  });
  const effectiveLook = useMemo(
    () => ({ ...look, subtitles: look.subtitles || !voice }),
    [look, voice],
  );
  const [title, setTitle] = useState("海岛快报");
  const [brief, setBrief] = useState("");
  const [tone, setTone] = useState("轻松自然");
  const [seconds, setSeconds] = useState(60);
  const [scenes, setScenes] = useState<Scene[]>([]);
  const [editing, setEditing] = useState(false);
  const [replay, setReplay] = useState<{ index: number }>();
  const [dirty, setDirty] = useState(false);
  const [confirm, setConfirm] = useState<"leave" | "replace">();
  const sample = useMemo(
    () => draft(title || "海岛快报", sources),
    [title, sources],
  );
  const production = useProduction(
    scenes.length ? scenes : sample,
    voice,
    rate,
  );
  const { cut, frame, active, playing, progress, error, saved } = production;
  const busy = !!progress || loading;
  const invalid = issue(title, scenes.length ? scenes : sample, sources.length);
  const ready = desktop && ai?.configured && ai.revision !== undefined;
  const captures = sources.filter((source) => source.stills.length).length;
  const unsaved = dirty || !!progress;
  useEffect(() => {
    onDirty(unsaved);
    return () => onDirty(false);
  }, [unsaved, onDirty]);

  useLayoutEffect(() => {
    const node = dialog.current!;
    if (visible) node.showModal();
    return () => node.close();
  }, [visible]);

  useEffect(() => {
    let live = true;
    async function load() {
      const list: Material[] = [];
      const missing: number[] = [];
      for (const [i, row] of rows.entries()) {
        if (!live) return;
        try {
          list.push(await material(row));
        } catch {
          missing.push(i + 1);
          list.push(header(row));
        }
      }
      if (!live) return;
      setSources(list);
      if (missing.length)
        setWarning(
          "未能读取第 " +
            missing.join("、") +
            " 条的本地素材，请检查或补充内容。",
        );
    }
    const loadVoices = desktop
      ? invoke<Voice[]>("studio_voices")
          .then((result) => {
            if (!live) return;
            setVoices(result);
            setVoice(result.find((v) => /^zh-/i.test(v.language))?.id ?? "");
          })
          .catch(() => {
            if (live) setWarning("无法读取系统音色，可选择无声字幕版。");
          })
      : undefined;
    void Promise.all([load(), loadVoices]).then(() => {
      if (live) setLoading(false);
    });
    return () => {
      live = false;
    };
  }, [rows]);
  useLayoutEffect(() => {
    const paint = (draw.current ??= renderer(canvas.current!));
    const renderFrame = (at: number) =>
      paint(cut, at, title.trim() || "海岛快报", sources, effectiveLook);
    const cue = replay && cut.cues[replay.index];
    if (!cue || !visible || !editing || playing || busy || confirm) {
      if (replay) setReplay(undefined);
      renderFrame(editing ? frame : 10);
      return;
    }

    // Draw only the start of this cue, without seeking or preparing audio.
    const start = performance.now();
    const length = Math.min(3 * fps, cue.frames);
    let last = -1;
    let id: number;
    const step = (now: number) => {
      const offset = Math.floor(((now - start) * fps) / 1000);
      if (offset >= length) {
        setReplay(undefined);
        return;
      }
      if (offset > last) {
        renderFrame(cue.start + offset);
        last = offset;
      }
      id = requestAnimationFrame(step);
    };
    step(start);
    return () => cancelAnimationFrame(id);
  }, [
    cut,
    frame,
    title,
    sources,
    effectiveLook,
    editing,
    replay,
    visible,
    playing,
    busy,
    confirm,
  ]);
  useEffect(() => {
    if (playing && editing)
      dialog.current
        ?.querySelector('[data-current="true"]')
        ?.scrollIntoView({ block: "nearest" });
  }, [active, playing, editing]);

  function leave() {
    if (progress) return;
    production.pause();
    if (dirty) setConfirm("leave");
    else close();
  }
  function changeLook(patch: Partial<Look>) {
    production.clear();
    setLook({ ...look, ...patch });
  }
  function update(next: Scene[], index: number) {
    production.reset(next, index);
    setScenes(next);
    setDirty(true);
  }
  function openScript() {
    if (!scenes.length) update(sample, 0);
    else production.clear();
    setEditing(true);
  }
  function generate() {
    if (!ready) return;
    void production.run(async (job) => {
      job.progress("正在生成分镜剧本…");
      const script = await invoke<Script>("studio_script", {
        expectedRevision: ai.revision,
        request: {
          brief: brief.trim(),
          title: title.trim(),
          tone,
          seconds,
          sources: sources.map(({ title, author, content }) => ({
            title,
            author,
            content: content.trim(),
          })),
        },
      });
      job.signal.throwIfAborted();
      const problem = issue(script.title, script.scenes, sources.length);
      if (problem) throw Error(problem);
      setTitle(script.title);
      update(script.scenes, 0);
      setEditing(true);
    });
  }
  const aiAction = () => {
    if (!ready) {
      production.pause();
      configure();
    } else if (scenes.length) setConfirm("replace");
    else generate();
  };

  return (
    <dialog
      ref={dialog}
      className="news-studio"
      aria-label="拍视频"
      onChangeCapture={() => setReplay(undefined)}
      onClickCapture={(e) => {
        if ((e.target as Element).closest("button")) setReplay(undefined);
      }}
      onCancel={(e) => {
        e.preventDefault();
        if (e.target === e.currentTarget) leave();
      }}
    >
      <header>
        <h2>
          <Clapperboard size={24} />
          拍视频
        </h2>
        <span>已选 {rows.length} 条视频</span>
        <button
          className="icon-button"
          aria-label="关闭拍视频"
          disabled={!!progress}
          onClick={leave}
        >
          <X size={21} />
        </button>
      </header>
      <div className="news-workspace">
        <div className="news-stage">
          <canvas ref={canvas} aria-label="演播室预览" />
          {editing && (
            <div className="news-transport">
              <button
                className="icon-button"
                disabled={busy || !!invalid}
                aria-label={playing ? "暂停预演" : "从此处播放"}
                onClick={() =>
                  playing ? production.pause() : void production.preview(true)
                }
              >
                {playing ? (
                  <Pause size={17} fill="currentColor" />
                ) : (
                  <Play size={17} fill="currentColor" />
                )}
              </button>
              <span>{clock(frame)}</span>
              <input
                type="range"
                min={0}
                max={cut.frames - 1}
                value={Math.min(frame, cut.frames - 1)}
                aria-label="预演进度"
                disabled={busy}
                onChange={(e) => {
                  production.pause();
                  production.seek(Number(e.target.value));
                }}
              />
              <span>
                {production.estimated ? "约 " : ""}
                {clock(cut.frames)}
              </span>
              <button
                className="icon-button"
                disabled={busy}
                aria-label="回到片头"
                onClick={() => {
                  production.pause();
                  production.seek(0);
                }}
              >
                <RotateCcw size={16} />
              </button>
            </div>
          )}
          <fieldset disabled={busy} className="news-shoot">
            <h3>
              拍摄设定 <small>横屏 · 1280 × 720</small>
            </h3>
            <Cast host={look.host} select={(host) => changeLook({ host })} />
            <div className="news-grid">
              <label>
                3D 像素演播室
                <select
                  value={look.dusk ? "dusk" : "day"}
                  onChange={(e) =>
                    changeLook({ dusk: e.target.value === "dusk" })
                  }
                >
                  <option value="day">晴空海湾</option>
                  <option value="dusk">落日灯塔</option>
                </select>
              </label>
              <label>
                本机配音
                <select
                  value={voice}
                  onChange={(e) => {
                    production.reset(scenes.length ? scenes : sample, active);
                    setVoice(e.target.value);
                  }}
                >
                  {voices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name.replace(/^Microsoft /, "")} · {v.language}
                    </option>
                  ))}
                  <option value="">无声 · 仅字幕</option>
                </select>
              </label>
              <label>
                语速
                <select
                  value={rate}
                  onChange={(e) => {
                    const value = Number(e.target.value);
                    production.reset(
                      scenes.length ? scenes : sample,
                      active,
                      value,
                    );
                    setRate(value);
                  }}
                >
                  {[0.8, 0.9, 1, 1.1, 1.2, 1.3].map((v) => (
                    <option key={v} value={v}>
                      {v.toFixed(1)} 倍
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="news-switches">
              <label>
                <input
                  type="checkbox"
                  checked={look.subtitles || !voice}
                  disabled={!voice}
                  onChange={(e) => changeLook({ subtitles: e.target.checked })}
                />
                显示字幕
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={look.pictures && !!captures}
                  disabled={!captures}
                  onChange={(e) => changeLook({ pictures: e.target.checked })}
                />
                使用本地截图（{captures}/{rows.length}）
              </label>
            </div>
            <small>
              {captures && look.pictures
                ? "演播屏会展示已有截图，请确认有权使用。"
                : "演播屏将展示视频标题和作者。"}
            </small>
          </fieldset>
        </div>
        {editing ? (
          <fieldset className="news-editor" disabled={busy} key="script">
            <div className="news-heading">
              <h3>分镜剧本</h3>
              <small>
                {scenes.length} 镜 · {production.estimated ? "预计 " : ""}
                {clock(cut.frames)}
              </small>
            </div>
            <label>
              节目名称
              <input
                value={title}
                maxLength={32}
                onChange={(e) => {
                  production.clear();
                  setTitle(e.target.value);
                  setDirty(true);
                }}
              />
            </label>
            {scenes.map((scene, i) => {
              const inner = i > 0 && i < scenes.length - 1;
              const patch = (changes: Partial<Scene>) =>
                update(
                  scenes.map((s, j) => (i === j ? { ...s, ...changes } : s)),
                  i,
                );
              const move = (direction: number) => {
                const next = [...scenes];
                next.splice(i, 1);
                next.splice(i + direction, 0, scene);
                update(next, i + direction);
              };
              return (
                <section
                  key={i}
                  className="news-scene"
                  data-current={i === active}
                  aria-label={"镜头 " + (i + 1)}
                >
                  <div className="news-heading">
                    <button
                      className="news-jump"
                      aria-label={"定位第 " + (i + 1) + " 镜"}
                      onClick={() => production.focus(i)}
                    >
                      <Film size={15} />
                      {numberLabel(i + 1)} · {clock(cut.cues[i].start)}
                    </button>
                    {inner ? (
                      <div className="news-scene-actions">
                        <button
                          aria-label="上移镜头"
                          disabled={i === 1}
                          onClick={() => move(-1)}
                        >
                          <ChevronUp size={16} />
                        </button>
                        <button
                          aria-label="下移镜头"
                          disabled={i === scenes.length - 2}
                          onClick={() => move(1)}
                        >
                          <ChevronDown size={16} />
                        </button>
                        <button
                          aria-label="增加镜头"
                          title="在后面增加镜头"
                          disabled={scenes.length >= 40}
                          onClick={() => {
                            const next = [...scenes];
                            next.splice(i + 1, 0, { ...scene, text: "" });
                            update(next, i + 1);
                          }}
                        >
                          <CopyPlus size={16} />
                        </button>
                        <button
                          aria-label="删除镜头"
                          disabled={scenes.length <= 3}
                          onClick={() =>
                            update(
                              scenes.filter((_, j) => j !== i),
                              i - 1,
                            )
                          }
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    ) : (
                      <strong>{i ? "结束语" : "开场"}</strong>
                    )}
                  </div>
                  {inner && (
                    <select
                      aria-label="对应视频"
                      value={scene.source}
                      onChange={(e) =>
                        patch({ source: Number(e.target.value) })
                      }
                    >
                      {sources.map((s, index) => (
                        <option key={index} value={index + 1}>
                          {numberLabel(index + 1)} · {shorten(s.title, 40)}
                        </option>
                      ))}
                    </select>
                  )}
                  <textarea
                    aria-label="主播台词"
                    rows={2}
                    placeholder="填写主播台词"
                    value={scene.text}
                    onChange={(e) =>
                      patch({
                        text: Array.from(
                          e.target.value.replace(/[\r\n]+/g, " "),
                        )
                          .slice(0, 160)
                          .join(""),
                      })
                    }
                  />
                  <div className="news-poses">
                    <select
                      aria-label="动作"
                      value={scene.action}
                      onChange={(e) => {
                        patch({ action: e.target.value as Scene["action"] });
                        setReplay({ index: i });
                      }}
                    >
                      {Object.entries(actions).map(([id, label]) => (
                        <option key={id} value={id}>
                          {label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="icon-button"
                      title="重播动作"
                      aria-label="重播动作"
                      disabled={playing}
                      data-replaying={replay?.index === i}
                      onClick={() => setReplay({ index: i })}
                    >
                      <Repeat1 size={17} />
                    </button>
                    <select
                      aria-label="表情"
                      value={scene.expression}
                      onChange={(e) =>
                        patch({
                          expression: e.target.value as Scene["expression"],
                        })
                      }
                    >
                      {Object.entries(expressions).map(([id, label]) => (
                        <option key={id} value={id}>
                          {label}
                        </option>
                      ))}
                    </select>
                    <small>{Array.from(scene.text).length}/160</small>
                  </div>
                </section>
              );
            })}
          </fieldset>
        ) : (
          <fieldset className="news-editor" disabled={busy} key="setup">
            <label className="news-brief">
              拍摄需求
              <textarea
                autoFocus
                rows={3}
                maxLength={1500}
                value={brief}
                placeholder="例如，给第一次接触这个话题的人做一期快报，先讲共同点，再点出每条视频最值得看的地方。"
                onChange={(e) => {
                  setBrief(e.target.value);
                  setDirty(true);
                }}
              />
            </label>
            <label>
              节目名称
              <input
                value={title}
                maxLength={32}
                onChange={(e) => {
                  setTitle(e.target.value);
                  setDirty(true);
                }}
              />
            </label>
            <div className="news-grid">
              <label>
                播报风格
                <select value={tone} onChange={(e) => setTone(e.target.value)}>
                  {["轻松自然", "严谨新闻", "幽默点评", "深度解读"].map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </label>
              <label>
                目标时长
                <select
                  value={seconds}
                  onChange={(e) => setSeconds(Number(e.target.value))}
                >
                  {[30, 60, 90, 120, 180, 300].map((n) => (
                    <option key={n} value={n}>
                      约 {n} 秒
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="news-heading">
              <h3>视频内容</h3>
              <small>仅用于本次拍摄，可修改</small>
            </div>
            {warning && <p role="alert">{warning}</p>}
            {sources.map((source, i) => (
              <label key={i} className="news-material">
                <span>
                  <b>{numberLabel(i + 1)}</b>
                  <span>
                    {source.title}
                    {source.author && <small> · {source.author}</small>}
                  </span>
                </span>
                <textarea
                  aria-label={"视频内容 " + (i + 1)}
                  rows={3}
                  maxLength={3000}
                  value={source.content}
                  placeholder="暂无本地文字，可补充简介或字幕。留空时只依据标题介绍。"
                  onChange={(e) => {
                    const content = e.target.value;
                    setDirty(true);
                    setSources(
                      sources.map((s, j) => (j === i ? { ...s, content } : s)),
                    );
                  }}
                />
              </label>
            ))}
          </fieldset>
        )}
      </div>
      <footer>
        <div className="news-status" aria-live="polite">
          {busy ? (
            <span role="status">
              <LoaderCircle size={16} className="spin-daily" />{" "}
              {progress || "正在读取本地素材…"}
            </span>
          ) : error || invalid ? (
            <span role="alert">{error || invalid}</span>
          ) : saved ? (
            <span role="status">已保存至 {saved}</span>
          ) : editing ? (
            desktop ? (
              "可逐镜修改台词、动作和表情。成片时长跟随配音。"
            ) : (
              "浏览器支持无声预演，请用桌面版导出 MP4。"
            )
          ) : ready ? null : desktop ? (
            "设置文字模型即可生成剧本，也可以从本地模板开始。"
          ) : (
            "浏览器可使用本地模板。AI 和 MP4 导出需使用桌面版。"
          )}
          {!editing && !busy && ready && (
            <p>
              生成时将把需求、节目设定、标题、作者和内容发给 <b>{ai.model}</b>（
              {ai.endpoint}），调用 1 次，可能产生费用。
            </p>
          )}
        </div>
        <div className="news-buttons">
          {progress ? (
            <button
              className="button small"
              disabled={
                progress.includes("生成分镜") || progress.includes("保存成片")
              }
              onClick={production.cancel}
            >
              取消任务
            </button>
          ) : editing ? (
            <>
              <button
                className="text-link"
                onClick={() => {
                  production.clear();
                  setEditing(false);
                }}
              >
                <ArrowLeft size={16} />
                拍摄需求
              </button>
              <button
                className="button small"
                disabled={!!invalid}
                onClick={() =>
                  playing ? production.pause() : void production.preview()
                }
              >
                {playing ? <Pause size={16} /> : <Play size={16} />}
                {playing ? "暂停" : "预演全片"}
              </button>
              <button
                className="button small primary"
                disabled={!desktop || !!invalid}
                onClick={() =>
                  void production.save(title, sources, effectiveLook)
                }
              >
                <Download size={16} />
                导出 MP4
              </button>
            </>
          ) : (
            <>
              <button
                className="button small"
                disabled={busy || !title.trim()}
                onClick={openScript}
              >
                {scenes.length ? "返回剧本" : "使用本地模板"}
              </button>
              {desktop && (
                <button
                  className="button small primary"
                  disabled={busy || !title.trim()}
                  onClick={aiAction}
                >
                  <Sparkles size={16} />
                  {!ready
                    ? "设置 AI"
                    : scenes.length
                      ? "AI 重新生成"
                      : "AI 生成剧本"}
                </button>
              )}
            </>
          )}
        </div>
      </footer>
      {confirm && (
        <Modal
          title={confirm === "leave" ? "退出拍视频？" : "重新生成剧本？"}
          close={() => setConfirm(undefined)}
        >
          <p>
            {confirm === "leave"
              ? "退出后本次需求和剧本将不再保留，已导出的 MP4 不受影响。"
              : "生成成功后将替换当前分镜和台词。"}
          </p>
          <div className="modal-actions">
            <button
              className="button small"
              onClick={() => setConfirm(undefined)}
            >
              继续编辑
            </button>
            <button
              className="button small primary"
              onClick={() => {
                setConfirm(undefined);
                if (confirm === "leave") close();
                else generate();
              }}
            >
              {confirm === "leave" ? "退出拍摄" : "重新生成"}
            </button>
          </div>
        </Modal>
      )}
    </dialog>
  );
}
