import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  BookMarked,
  Captions,
  Download,
  Ellipsis,
  FileInput,
  Files,
  SlidersHorizontal,
  Settings2,
  Upload,
  Video,
} from "lucide-react";
import {
  backupLimit,
  exportShelf,
  fromTranscript,
  listReadings,
  parseBackup,
  readingError,
  removeReading,
  restoreShelf,
  saveReading,
  type SavedReading,
} from "../reading";
import { BiliImport, type BiliSubtitle } from "./BiliImport";
import { LegacyReadings } from "./LegacyReadings";
import { VideoDatabaseError } from "../videoDatabase";
import { stopSourceRead, useSourceRead } from "../sourceReadQueue";
import { VideoBrowser, type VideoTarget } from "./VideoBrowser";
import { SubtitleCheck } from "./SubtitleCheck";
import { ToolCatalog } from "./ReadingActions";
import { TranscriptImport } from "./readings/TranscriptImport";
import "../reading.css";

const VideoSources = lazy(() =>
  import("./BiliInbox").then((module) => ({ default: module.VideoSources })),
);
const SubtitleAISettings = lazy(() =>
  import("./SubtitleAISettings").then((module) => ({
    default: module.SubtitleAISettings,
  })),
);

type LibraryView =
  "catalog" | "shelf" | "local" | "bili" | "inbox" | "ai" | "legacy";
type Ask = (message: string) => Promise<boolean>;

const libraryHeadings = {
  shelf: "视频知识库",
  catalog: "工具目录",
  local: "导入字幕或文本",
  bili: "读取 B 站字幕",
  legacy: "导入 FishingNet 摘要",
};

function ImportActions({
  empty,
  onBili,
  onLocal,
}: {
  empty: boolean;
  onBili: () => void;
  onLocal: () => void;
}) {
  return (
    <div className={empty ? "reading-start" : "reading-controls"}>
      <button
        className={empty ? "reading-entry primary" : "button small primary"}
        onClick={onBili}
        aria-label="读取 B 站视频"
      >
        <Video size={empty ? 40 : 18} aria-hidden />
        <strong>读取 B 站视频</strong>
        {empty && (
          <>
            <span>粘贴视频链接或 BV 号，读取并保存字幕和标签。</span>
            <ArrowRight size={32} aria-hidden />
          </>
        )}
      </button>
      <button
        className={empty ? "reading-entry" : "button small"}
        onClick={onLocal}
        aria-label="导入字幕或文本"
      >
        <Captions size={empty ? 40 : 18} aria-hidden />
        <strong>导入字幕或文本</strong>
        {empty && (
          <>
            <span>选择本地字幕文件，或直接粘贴原文。</span>
            <ArrowRight size={32} aria-hidden />
          </>
        )}
      </button>
    </div>
  );
}

async function saveBackupFile() {
  const filename =
    "FishShow-视频笔记-" + new Date().toISOString().slice(0, 10) + ".json";
  type Handle = {
    createWritable(): Promise<{
      write(data: Blob): Promise<void>;
      close(): Promise<void>;
    }>;
  };
  const picker = (
    window as Window & {
      showSaveFilePicker?: (options: object) => Promise<Handle>;
    }
  ).showSaveFilePicker;
  let file: Handle | null = null;
  if (picker) {
    try {
      file = await picker.call(window, {
        suggestedName: filename,
        types: [
          {
            description: "JSON 备份",
            accept: { "application/json": [".json"] },
          },
        ],
      });
    } catch (error) {
      if (!(
        error instanceof DOMException &&
        ["SecurityError", "NotSupportedError"].includes(error.name)
      ))
        throw error;
    }
  }
  const backup = await exportShelf();
  const blob = new Blob([JSON.stringify(backup)], {
    type: "application/json;charset=utf-8",
  });
  if (file) {
    const out = await file.createWritable();
    await out.write(blob);
    await out.close();
  } else {
    const href = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = href;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(href), 30_000);
  }
  return backup.entries.length;
}

export function VideoLibrary({
  onDirty,
  ask: confirm,
}: {
  onDirty: (value: boolean) => void;
  ask: Ask;
}) {
  const task = useSourceRead();
  const [shelf, setShelf] = useState<SavedReading[]>([]);
  const [view, setView] = useState<LibraryView>("shelf");
  const [biliUrl, setBiliUrl] = useState("");
  const [trail, setTrail] = useState<LibraryView[]>([]);
  const returnView = trail.at(-1) ?? "shelf";
  const [target, setTarget] = useState<VideoTarget>();
  const [checking, setChecking] = useState(false);
  const [fromSources, setFromSources] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [draft, setDraft] = useState(false);
  const [subscriptionDirty, setSubscriptionDirty] = useState(false);
  const [studioDirty, setStudioDirty] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [fileBusy, setFileBusy] = useState(false);
  const upload = useRef<HTMLInputElement>(null);
  const more = useRef<HTMLDetailsElement>(null);
  const page = useRef<HTMLElement>(null);
  const scroll = useRef(0);
  useLayoutEffect(() => {
    page.current
      ?.closest("main")
      ?.scrollTo(0, view === "shelf" ? scroll.current : 0);
  }, [view]);
  useEffect(() => {
    onDirty(draft || subscriptionDirty || studioDirty);
    return () => onDirty(false);
  }, [draft, subscriptionDirty, studioDirty, onDirty]);
  useEffect(() => {
    const refresh = () => setAttempt((n) => n + 1);
    window.addEventListener("fishshow-readings-changed", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("fishshow-readings-changed", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  useEffect(() => {
    let active = true;
    listReadings()
      .then((rows) => {
        if (active) setShelf(rows);
      })
      .catch((reason) => {
        if (active && !(reason instanceof VideoDatabaseError))
          setError("读取知识库失败：" + readingError(reason));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [attempt]);
  function closeMore() {
    if (more.current) more.current.open = false;
  }
  useEffect(() => {
    if (view !== "shelf") return;
    function dismissMenu(event: PointerEvent) {
      if (!more.current?.contains(event.target as Node)) closeMore();
    }
    document.addEventListener("pointerdown", dismissMenu);
    return () => document.removeEventListener("pointerdown", dismissMenu);
  }, [view]);
  function switchView(destination: LibraryView) {
    if (view === "shelf" && destination !== "shelf")
      scroll.current = page.current?.closest("main")?.scrollTop ?? 0;
    closeMore();
    setView(destination);
    setError("");
    setStatus("");
    setDraft(false);
  }
  function showTools(destination: LibraryView) {
    setTrail(["shelf"]);
    switchView(destination);
  }
  useEffect(() => {
    function configure() {
      if (view === "shelf") showTools("ai");
    }
    window.addEventListener("fishshow-open-ai-settings", configure);
    return () =>
      window.removeEventListener("fishshow-open-ai-settings", configure);
  }, [view]);
  async function leaveDraft(next: () => void) {
    if (
      draft &&
      !(await confirm(
        view === "ai"
          ? "AI 设置尚未保存。确定放弃修改？"
          : view === "inbox"
            ? "视频来源有未保存的订阅设置。确定放弃修改？"
            : "这份笔记还有未保存的内容。确定放弃草稿？",
      ))
    )
      return;
    setDraft(false);
    next();
  }
  function updateNote(record: SavedReading) {
    setShelf((rows) => [record, ...rows.filter((row) => row.id !== record.id)]);
  }
  function openNote(record: SavedReading, imported = false) {
    updateNote(record);
    setFromSources(view === "inbox" || returnView === "inbox");
    setTarget({ tab: "notes", noteId: record.id });
    scroll.current = 0;
    switchView("shelf");
    if (imported && record.edited)
      setStatus("已打开此前保存的笔记，保留了你编辑的内容。");
  }
  async function saveSubtitle(result: BiliSubtitle) {
    const item = await fromTranscript(
      result.title,
      result.sourceUrl,
      result.transcript,
    );
    return saveReading(item, "bili", {
      transcript: result.transcript,
      tags: result.tags,
      keepExisting: true,
    });
  }
  async function remove(record: SavedReading) {
    if (
      !(await confirm(
        "移除《" + record.item.title + "》及其保存的字幕？已登记的工具会保留。",
      ))
    )
      return;
    try {
      await removeReading(record);
      setShelf((rows) => rows.filter((row) => row.id !== record.id));
      setDraft(false);
      setStatus("已移除笔记。");
    } catch (cause) {
      setError(readingError(cause));
    }
  }
  async function exportBackup() {
    closeMore();
    setError("");
    setFileBusy(true);
    try {
      setStatus("已导出 " + (await saveBackupFile()) + " 份视频笔记。");
    } catch (reason) {
      if (!(reason instanceof DOMException && reason.name === "AbortError"))
        setError(readingError(reason));
    } finally {
      setFileBusy(false);
    }
  }
  async function importBackup(file: File) {
    setFileBusy(true);
    setError("");
    setStatus("");
    try {
      if (
        file.size > backupLimit &&
        !(await confirm("备份超过 64 MB，读取可能需要一些时间。继续导入？"))
      )
        return;
      const backup = parseBackup(await file.text());
      const count = await restoreShelf(backup);
      setShelf(await listReadings());
      setStatus(
        "已恢复 " +
          count +
          " 份笔记，跳过 " +
          (backup.entries.length - count) +
          " 份重复记录。",
      );
    } catch (cause) {
      setError(readingError(cause));
    } finally {
      setFileBusy(false);
    }
  }
  const back = () =>
    void leaveDraft(() => {
      switchView(returnView);
      setTrail((previous) => previous.slice(0, -1));
      setAttempt((n) => n + 1);
    });
  const backButton = (
    <button className="button small" onClick={back}>
      <ArrowLeft size={16} />
      {returnView === "inbox"
        ? "返回视频来源"
        : returnView === "bili"
          ? "返回读取视频"
          : "返回知识库"}
    </button>
  );
  const importActions = (empty: boolean) => (
    <ImportActions
      empty={empty}
      onBili={() => {
        setBiliUrl("");
        showTools("bili");
      }}
      onLocal={() => showTools("local")}
    />
  );
  return (
    <section ref={page} className={`reading-page reading-view-${view}`}>
      {view !== "inbox" && view !== "ai" && (
        <header className="page-heading reading-heading">
          <div>
            <h1>{libraryHeadings[view]}</h1>
            {view === "shelf" && (
              <p className="reading-stats">
                {shelf.length ? (
                  <span>
                    <b>{shelf.length}</b> 份视频笔记
                  </span>
                ) : (
                  "选中视频，即可查看总结、字幕和笔记。"
                )}
              </p>
            )}
            {view === "bili" && (
              <p>粘贴视频链接或 BV 号。多分 P 视频可以使用带 p 参数的链接。</p>
            )}
            {view === "local" && (
              <p>从原文摘取可复用的句子，保留字幕时间点。此方式在本机完成。</p>
            )}
          </div>
          {view === "shelf" ? (
            <div className="reading-controls reading-utilities">
              <button
                className="button small"
                onClick={() => {
                  showTools("inbox");
                }}
              >
                <SlidersHorizontal size={16} /> 视频来源
              </button>
              <button
                className="button small"
                onClick={() => {
                  showTools("ai");
                }}
              >
                <Settings2 size={16} /> AI 设置
              </button>
              <button
                className="button small"
                onClick={() => showTools("catalog")}
              >
                <BookMarked size={16} />
                工具目录
              </button>
              <details
                ref={more}
                className="reading-menu"
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget))
                    closeMore();
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && more.current?.open) {
                    closeMore();
                    more.current.querySelector("summary")?.focus();
                  }
                }}
              >
                <summary aria-label="更多" title="更多">
                  <Ellipsis size={18} />
                  <span>更多</span>
                </summary>
                <div>
                  <button
                    onClick={() => {
                      closeMore();
                      setChecking(true);
                    }}
                  >
                    <Files size={14} />
                    检查重复字幕
                  </button>
                  <button onClick={() => showTools("legacy")}>
                    <FileInput size={16} />
                    导入旧摘要
                  </button>
                  <button
                    disabled={!shelf.length || fileBusy}
                    onClick={() => void exportBackup()}
                  >
                    <Download size={14} />
                    导出笔记备份
                  </button>
                  <button
                    disabled={fileBusy}
                    onClick={() => {
                      closeMore();
                      upload.current?.click();
                    }}
                  >
                    <Upload size={14} />
                    恢复笔记备份
                  </button>
                </div>
              </details>
              <input
                ref={upload}
                type="file"
                accept=".json,application/json"
                aria-label="选择笔记备份"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void importBackup(file);
                }}
              />
            </div>
          ) : (
            backButton
          )}
        </header>
      )}
      {checking && (
        <SubtitleCheck
          close={() => setChecking(false)}
          inspect={(videoId) => {
            setChecking(false);
            setTarget({ tab: "transcript", videoId });
          }}
        />
      )}
      {view === "shelf" && task.active && (
        <div className="daily-working" role="status">
          视频来源 · {task.progress}
          <button
            className="text-link"
            disabled={task.stopping}
            onClick={stopSourceRead}
          >
            停止读取
          </button>
        </div>
      )}
      {error && (
        <div className="notice error" role="alert">
          {error}
          {view === "shelf" && (
            <button
              className="text-link"
              onClick={() => {
                setError("");
                setAttempt((n) => n + 1);
              }}
            >
              重新读取
            </button>
          )}
        </div>
      )}
      {status && (
        <div className="notice info" role="status">
          {status}
        </div>
      )}
      <div hidden={view !== "shelf"}>
        <VideoBrowser
          shelf={shelf}
          visible={view === "shelf"}
          loading={loading}
          target={target}
          ask={confirm}
          onDirty={setDraft}
          subscriptionDirty={subscriptionDirty}
          onStudioDirty={setStudioDirty}
          onSubscriptionDirty={setSubscriptionDirty}
          onSaved={updateNote}
          onRemove={(record) => void remove(record)}
          onRemoved={(rows) => {
            const removed = new Set(rows.map((row) => row.note?.id));
            setShelf((previous) =>
              previous.filter((entry) => !removed.has(entry.id)),
            );
            setTarget(undefined);
            setStatus(`已从本机视频库删除 ${rows.length} 条视频。`);
          }}
          configure={() => showTools("ai")}
          inbox={() => showTools("inbox")}
          importActions={importActions}
          backToSources={
            fromSources
              ? () => {
                  setFromSources(false);
                  switchView("inbox");
                }
              : undefined
          }
        />
      </div>
      {view === "catalog" && <ToolCatalog />}
      {view === "local" && (
        <TranscriptImport
          onDirty={setDraft}
          onSave={async (item, transcript) => {
            openNote(await saveReading(item, "local", { transcript }), true);
          }}
        />
      )}
      {view === "bili" && (
        <BiliImport
          onDirty={setDraft}
          initialUrl={biliUrl}
          onAccount={(url) => {
            setBiliUrl(url);
            setTrail((previous) => [...previous, "bili"]);
            switchView("inbox");
          }}
          toLocal={() => void leaveDraft(() => switchView("local"))}
          onSave={async (result) => {
            openNote(await saveSubtitle(result), true);
          }}
        />
      )}
      {(view === "inbox" || view === "ai") && (
        <Suspense fallback={<p role="status">正在打开…</p>}>
          {view === "inbox" ? (
            <VideoSources
              shelf={shelf}
              back={backButton}
              ask={confirm}
              onDirty={setDraft}
              onOpen={(entry) =>
                void leaveDraft(() => {
                  openNote(entry);
                })
              }
              onImport={(url) =>
                void leaveDraft(() => {
                  setBiliUrl(url);
                  if (returnView === "bili")
                    setTrail((previous) => previous.slice(0, -1));
                  else setTrail((previous) => [...previous, "inbox"]);
                  switchView("bili");
                })
              }
            />
          ) : (
            <SubtitleAISettings onDirty={setDraft} back={backButton} />
          )}
        </Suspense>
      )}
      {view === "legacy" && (
        <LegacyReadings
          onRead={(item) => {
            void saveReading(item, "fishing")
              .then((record) => openNote(record, true))
              .catch((cause) => setError(readingError(cause)));
          }}
        />
      )}
    </section>
  );
}
