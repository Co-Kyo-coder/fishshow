import { useId, useState, type FormEvent, type ReactNode } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { CalendarClock, FileVideo, Plus, FileText, Search } from "lucide-react";
import { desktop } from "../api";
import { decodeTranscript, readingError, transcriptLimit } from "../reading";
import {
  emptyMaterials,
  locator,
  parseKeywords,
  type Materials,
  type Preferences,
  isDue,
  type Video,
} from "../daily/domain";
import {
  checkSchedule,
  refreshNow,
  savePreferences,
  putMaterials,
  snapshot,
} from "../daily/engine";
import type { AISettings } from "./SubtitleAISettings";
import { Modal } from "./common";

export function Subscriptions({
  prefs,
  status,
  ai,
  busy,
  onSaved,
  onDirty,
  close,
}: {
  prefs: Preferences;
  status?: ReactNode;
  ai?: AISettings;
  busy: boolean;
  onSaved: () => void;
  onDirty: (dirty: boolean) => void;
  close?: () => void;
}) {
  const id = useId();
  const [words, setWords] = useState(prefs.keywords.join("，"));
  const [criteria, setCriteria] = useState(prefs.titleFilter ?? "");
  const titleFilter = criteria.trim();
  const [daily, setDaily] = useState(prefs.daily || !prefs.keywords.length);
  const [hour, setHour] = useState(prefs.hour);
  const [count, setCount] = useState(prefs.autoCount);
  const [error, setError] = useState("");
  async function onSave(value: Preferences, fetch: boolean) {
    if (!(await savePreferences(value))) return false;
    onDirty(false);
    onSaved();
    if (isDue(snapshot().db, new Date())) void checkSchedule();
    else if (fetch) void refreshNow();
    return true;
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const fetch =
      (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ===
      "search";
    try {
      setError("");
      const autoCount = daily ? count : 0;
      if (titleFilter && (!ai?.configured || ai.revision === undefined))
        throw Error(
          "请先在「AI 设置」中保存可用的模型，或清空 AI 标题筛选条件。",
        );
      if (
        autoCount &&
        (!ai?.configured || ai.revision === undefined || !data.has("rights"))
      )
        throw Error("请先配置 AI 服务，并确认允许自动采集和发送文字。");
      const ok = await onSave(
        {
          keywords: parseKeywords(words),
          hours: Number(data.get("hours")),
          limit: Number(data.get("limit")),
          minViews: Number(data.get("minViews")),
          titleFilter: titleFilter || undefined,
          daily,
          hour: daily ? hour : prefs.hour,
          autoCount,
          aiRevision: autoCount || titleFilter ? ai?.revision : undefined,
        },
        fetch,
      );
      if (!ok) setError(snapshot().error || "请等待当前任务完成。");
    } catch (e) {
      setError(readingError(e));
    }
  }
  const form = (
    <form
      className="subscription"
      onSubmit={submit}
      onChange={() => onDirty(true)}
    >
      <fieldset disabled={busy}>
        <label htmlFor={id + "-daily-words"}>订阅关键词</label>
        <input
          id={id + "-daily-words"}
          aria-describedby={id + "-keyword-help"}
          autoComplete="off"
          placeholder="例如 DeepSeek，AI 编程，视频生成"
          value={words}
          onChange={(e) => setWords(e.target.value)}
          maxLength={665}
        />
        <p id={id + "-keyword-help"}>
          用逗号分隔，最多 8 个。空格连接的词需同时命中。
        </p>
        <div className="suggestions">
          {["DeepSeek", "AI 编程", "AI Agent", "视频生成", "大模型"].map(
            (word) => (
              <button
                key={word}
                type="button"
                onClick={() => {
                  try {
                    onDirty(true);
                    setWords(parseKeywords(words + "，" + word).join("，"));
                    setError("");
                  } catch (e) {
                    setError(readingError(e));
                  }
                }}
              >
                <Plus size={12} />
                {word}
              </button>
            ),
          )}
        </div>
        <div className="daily-fields">
          <label>
            发布时间
            <select name="hours" defaultValue={prefs.hours}>
              {[24, 72, 168].map((n) => (
                <option key={n} value={n}>
                  {n === 24 ? "近 24 小时" : "近 " + n / 24 + " 天"}
                </option>
              ))}
            </select>
          </label>
          <label>
            每词最多
            <select name="limit" defaultValue={prefs.limit}>
              {[3, 5, 10, 20, 30, 50, 100].map((n) => (
                <option key={n} value={n}>
                  {n} 条
                </option>
              ))}
            </select>
          </label>
          <label>
            最低播放量
            <input
              name="minViews"
              type="number"
              min="0"
              max="999999999"
              required
              defaultValue={prefs.minViews}
            />
          </label>
        </div>
        <p>跳过库里已有的 BV 号。去重和筛选后，实际数量可能少于上限。</p>
        <div className="title-filter">
          <label htmlFor={id + "-title-filter"}>AI 标题筛选条件</label>
          <textarea
            id={id + "-title-filter"}
            aria-describedby={id + "-filter-help"}
            rows={3}
            maxLength={1000}
            placeholder="例如，只看有具体步骤的本地部署教程，跳过新闻、广告和课程推广。"
            value={criteria}
            onChange={(event) => setCriteria(event.target.value)}
          />
          <p id={id + "-filter-help"}>
            {!ai?.configured || ai.revision === undefined
              ? "选填。使用前请先在「AI 设置」中保存模型，留空即可跳过筛选。"
              : titleFilter
                ? `适用于所有关键词。${daily ? "手动和定时刷新" : "手动刷新"}时，仅将条件和候选标题发给 ${ai.model}（${ai.endpoint}），可能产生费用。`
                : "选填，适用于所有关键词。留空时不调用 AI 筛选。"}
          </p>
        </div>
        <div className="daily-schedule">
          <label className="daily-checkbox">
            <input
              type="checkbox"
              checked={daily}
              onChange={(e) => setDaily(e.target.checked)}
            />
            每天自动更新榜单
          </label>
          {daily && (
            <>
              <div className="daily-fields">
                <label>
                  本地时间
                  <select
                    name="hour"
                    value={hour}
                    onChange={(e) => setHour(Number(e.target.value))}
                  >
                    {Array.from({ length: 24 }, (_, n) => (
                      <option value={n} key={n}>
                        {String(n).padStart(2, "0")}:00
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  自动总结
                  <select
                    aria-label="自动总结"
                    value={count}
                    onChange={(e) => setCount(Number(e.target.value))}
                  >
                    <option value="0">关闭，仅获取榜单</option>
                    {[1, 2, 3].map((n) => (
                      <option value={n} key={n}>
                        每天最多 {n} 条新视频
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <p>
                错过更新时间，应用会在当天启动时补查。手动刷新不会自动总结。
              </p>
              {count > 0 && (
                <div className="auto-info">
                  {!ai?.configured ? (
                    <p>请先在「AI 设置」中保存模型。</p>
                  ) : (
                    <>
                      <p>
                        按播放量选取尚未采集的视频，提取画面和字幕，缺字幕时尝试本地转录。无正文则跳过。每条最多调用
                        7 次总结模型。快速识别默认在本机进行，若启用自动图片 AI，每条另有最多 13 次图片请求，可能产生费用。
                      </p>
                      <label className="daily-checkbox">
                        <input name="rights" type="checkbox" required />
                        我有权读取这些视频，允许自动采集并向 {ai.model}（
                        {ai.endpoint}）发送标题、字幕或转录、简介和评论。
                      </label>
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </div>
        {error && (
          <p className="danger-text" role="alert">
            {error}
          </p>
        )}
        <div className="button-row daily-submit">
          {close && (
            <button type="button" className="button" onClick={close}>
              取消
            </button>
          )}
          <button
            type="submit"
            value="save"
            className="button"
            disabled={!words.trim()}
          >
            保存订阅
          </button>
          <button
            type="submit"
            value="search"
            className="button primary"
            disabled={!desktop || !words.trim()}
          >
            <Search size={15} />
            保存并搜索
          </button>
        </div>
      </fieldset>
    </form>
  );
  return status ? (
    <section className="daily-onboard">
      {form}
      <aside className="daily-intro" aria-label="订阅预览">
        <div className="schedule-preview">
          <span className="section-label">
            <CalendarClock size={18} />
            {daily ? "每日更新 · 本地时间" : "更新方式"}
          </span>
          <strong>
            {daily ? String(hour).padStart(2, "0") + ":00" : "手动刷新"}
          </strong>
        </div>
        <div className="daily-intro-copy">
          <h2>先看热度，再读原文</h2>
          <p>
            按播放量筛选 B
            站视频，合并重复结果。选中视频后可查看总结、截图和评论，复制提示词与原文链接。
          </p>
        </div>
        {status}
      </aside>
    </section>
  ) : (
    form
  );
}

export function MaterialForm({
  video,
  original,
  busy,
  close,
  saved,
}: {
  video?: Video;
  original?: Materials;
  busy: boolean;
  close: () => void;
  saved: (id: string) => void;
}) {
  const initial = original ?? emptyMaterials();
  const [title, setTitle] = useState(video?.title ?? "");
  const [transcript, setTranscript] = useState(initial.transcript);
  const [file, setFile] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  async function choose() {
    try {
      const path = await open({
        multiple: false,
        filters: [
          {
            name: "本地视频",
            extensions: ["mp4", "m4v", "mov", "mkv", "webm", "avi", "flv"],
          },
        ],
      });
      if (path) {
        setFile(path);
        if (!title)
          setTitle(
            path
              .split(/[\\/]/)
              .pop()
              ?.replace(/\.[^.]+$/, "") || "",
          );
      }
    } catch (e) {
      setError(readingError(e));
    }
  }
  async function importFile(f: File) {
    setWorking(true);
    try {
      if (f.size > transcriptLimit)
        throw Error("请选择 2 MB 以内的字幕或文本。");
      const text = decodeTranscript(await f.arrayBuffer());
      if (!text.trim()) throw Error("文件没有可用正文。");
      setTranscript(text);
      if (!title) setTitle(f.name.replace(/\.[^.]+$/, ""));
      setError("");
    } catch (e) {
      setError(readingError(e));
    } finally {
      setWorking(false);
    }
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    try {
      const link = String(form.get("link") || "").trim();
      const location = link
        ? locator(link)
        : { id: crypto.randomUUID(), url: "", bvid: "" };
      const description = String(form.get("description") || "");
      const extra = String(form.get("extra") || "");
      const comments = extra.trim()
        ? [...initial.comments, { text: extra, likes: 0, manual: true }]
        : initial.comments;
      if (!video && !link && !title.trim()) throw Error("请填写视频标题。");
      if (
        !video &&
        !link &&
        !file &&
        !transcript.trim() &&
        !description.trim() &&
        !comments.length
      )
        throw Error("请提供视频、字幕、简介或评论。");
      if (new Blob([transcript]).size > transcriptLimit)
        throw Error("字幕超过 2 MB，请分段导入。");
      const entry: Video = video ?? {
        ...location,
        title: title.trim() || location.id,
        seen: Date.now(),
        keywords: [],
        author: "",
        views: 0,
        publishedAt: 0,
        duration: "",
        cover: "",
      };
      const source =
        transcript === initial.transcript
          ? initial.source
          : transcript.trim()
            ? "手动导入"
            : "";
      const manualDescription =
        description === initial.description
          ? initial.manualDescription
          : description;
      const warnings =
        source === "手动导入"
          ? initial.warnings.filter((w) => !w.startsWith("字幕 · "))
          : initial.warnings;
      const ok = await putMaterials(
        entry,
        {
          ...initial,
          transcript,
          description,
          comments,
          source,
          manualDescription,
          warnings,
        },
        file,
        !video,
      );
      if (ok) saved(entry.id);
      else setError(snapshot().error || "当前有其他任务正在进行。");
    } catch (e) {
      setError(readingError(e));
    }
  }
  return (
    <Modal
      title={video ? "补充素材" : "添加视频"}
      close={() => !busy && close()}
    >
      <form onSubmit={submit} className="subscription">
        <fieldset disabled={busy || working}>
          {!video && (
            <>
              <label>
                B 站链接或 BV 号（选填）
                <input
                  name="link"
                  maxLength={4096}
                  placeholder="支持带分 P 的视频链接"
                />
                {desktop && (
                  <small>填写链接后，保存时会尝试获取 B 站标签。</small>
                )}
              </label>
              <label>
                视频标题
                <input
                  maxLength={300}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="填写链接后可留空"
                />
              </label>
            </>
          )}
          <div className="button-row">
            {desktop && (
              <button type="button" className="button small" onClick={choose}>
                <FileVideo size={14} />
                选择本地视频
              </button>
            )}
            <label className="button small daily-file">
              <FileText size={14} />
              导入字幕文件
              <input
                type="file"
                aria-label="导入字幕文件"
                accept=".srt,.vtt,.txt,.md"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void importFile(f);
                  e.target.value = "";
                }}
              />
            </label>
          </div>
          {file && (
            <p>
              {file}{" "}
              <button
                type="button"
                className="text-link"
                onClick={() => setFile(null)}
              >
                取消选择
              </button>
            </p>
          )}
          <label>
            字幕或逐字稿
            <textarea
              rows={5}
              value={transcript}
              onChange={(e) => setTranscript(e.target.value)}
              placeholder="也可以在此粘贴多行原文"
            />
          </label>
          <label>
            视频简介
            <textarea
              rows={3}
              name="description"
              defaultValue={initial.description}
            />
          </label>
          <label>
            补充评论
            <textarea
              rows={2}
              name="extra"
              placeholder="完整保留这条评论的换行"
            />
          </label>
          {file && (
            <label className="daily-checkbox">
              <input type="checkbox" required />
              我有权提取视频画面，并在没有字幕时进行本地转录。将自动快速识别，图片 AI 遵循独立设置。
            </label>
          )}
          {initial.digest && <p>更改文字会清除旧总结，保存后可重新生成。</p>}
          {error && (
            <p className="danger-text" role="alert">
              {error}
            </p>
          )}
          <div className="modal-actions">
            <button type="button" className="button" onClick={close}>
              取消
            </button>
            <button type="submit" className="button primary">
              {busy ? "正在处理…" : "保存素材"}
            </button>
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}
