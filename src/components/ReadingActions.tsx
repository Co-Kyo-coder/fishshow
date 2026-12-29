import { useEffect, useState } from "react";
import { desktop } from "../api";
import { webUrl, type ReadingItem } from "../reading";
import {
  readingActions,
  type CatalogTool,
  type ToolInput,
} from "../readingActions";
import { Modal } from "./common";
import { WebLink } from "./WebLink";
import "./toolCatalog.css";

function ToolFields({ tool }: { tool: ToolInput }) {
  return (
    <>
      <label>
        工具名称
        <input name="name" defaultValue={tool.name} required maxLength={512} />
      </label>
      <label>
        用途
        <textarea
          name="description"
          defaultValue={tool.description}
          maxLength={32000}
          rows={2}
        />
      </label>
      <label>
        工具网址（可选）
        <input
          name="url"
          type="url"
          defaultValue={tool.url}
          placeholder="https://"
        />
      </label>
    </>
  );
}

function toolFields(form: HTMLFormElement): ToolInput {
  const data = new FormData(form);
  return {
    name: String(data.get("name")).trim(),
    description: String(data.get("description")).trim(),
    url: String(data.get("url")).trim(),
  };
}

function RegisterTool({
  tool,
  item,
  close,
  saved,
}: {
  tool: ToolInput;
  item: ReadingItem;
  close: () => void;
  saved: (tools: CatalogTool[]) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <Modal
      title="登记工具"
      close={() => {
        if (!busy) close();
      }}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          const fields = toolFields(e.currentTarget);
          setBusy(true);
          setError("");
          try {
            saved(
              await readingActions.register(fields, {
                id: item.id,
                title: item.title,
                url: item.sourceUrl,
                mentions: [toolMention(tool)],
              }),
            );
          } catch (e) {
            setError(String(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        <ToolFields tool={tool} />
        <p className="muted">来源 · {item.title}</p>
        {error && <p role="alert">{error}</p>}
        <button className="button primary" disabled={busy}>
          确认登记
        </button>
      </form>
    </Modal>
  );
}

function toolMention(tool: ToolInput) {
  return webUrl(tool.url) || tool.name.trim().toLowerCase();
}

function useCatalog() {
  const [rows, setRows] = useState<CatalogTool[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!desktop) return;
    let sequence = 0;
    function refresh() {
      const request = ++sequence;
      readingActions
        .catalog()
        .then((rows) => {
          if (request === sequence) {
            setRows(rows);
            setError("");
          }
        })
        .catch((reason) => {
          if (request === sequence) setError(String(reason));
        });
    }
    refresh();
    window.addEventListener("reading-catalog-changed", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      sequence++;
      window.removeEventListener("reading-catalog-changed", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  return { rows, setRows, error };
}

export function ReadingActions({ item }: { item: ReadingItem }) {
  const [tool, setTool] = useState<ToolInput | null>(null);
  const { rows, setRows: setCatalog, error: catalogError } = useCatalog();
  const catalog = rows || [];
  const [message, setMessage] = useState("");
  return (
    <section className="reading-actions">
      <section>
        <h2>视频提到的工具</h2>
        {item.tools.length ? (
          <ul>
            {item.tools.map((t, i) => {
              const url = webUrl(t.url);
              const registered = catalog.some((c) =>
                c.sources.some(
                  (s) =>
                    s.id === item.id &&
                    (s.mentions?.includes(toolMention(t)) ||
                      (url && c.url
                        ? c.url === url
                        : c.name.toLowerCase() ===
                          t.name.trim().toLowerCase())),
                ),
              );
              return (
                <li key={i}>
                  <strong>{t.name}</strong>
                  {t.description && <p>{t.description}</p>}
                  {t.url && <WebLink url={t.url}>{t.url}</WebLink>}{" "}
                  <button
                    type="button"
                    className="button small"
                    disabled={!desktop || registered}
                    onClick={() => setTool(t)}
                  >
                    {registered ? "已登记" : "登记工具"}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="muted">这条阅读尚未记录工具。</p>
        )}
        {catalogError && <p role="alert">{catalogError}</p>}
        {message && <p role="status">{message}</p>}
      </section>
      {tool && (
        <RegisterTool
          tool={tool}
          item={item}
          close={() => setTool(null)}
          saved={(rows) => {
            setCatalog(rows);
            setTool(null);
            setMessage("已保存到视频工具目录。");
            window.dispatchEvent(new Event("reading-catalog-changed"));
          }}
        />
      )}
    </section>
  );
}

type CatalogDialog = { kind: "edit" | "remove"; row: CatalogTool };

function ChangeCatalogTool({
  dialog,
  close,
  saved,
}: {
  dialog: CatalogDialog;
  close: () => void;
  saved: (tools: CatalogTool[]) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const editing = dialog.kind === "edit";
  return (
    <Modal
      title={editing ? "编辑工具" : "移除工具"}
      close={() => {
        if (!pending) close();
      }}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (pending) return;
          const change = editing
            ? { action: "update" as const, tool: toolFields(e.currentTarget) }
            : { action: "remove" as const };
          setPending(true);
          setError("");
          try {
            saved(await readingActions.changeTool(dialog.row, change));
          } catch (reason) {
            setError(String(reason));
            window.dispatchEvent(new Event("reading-catalog-changed"));
          } finally {
            setPending(false);
          }
        }}
      >
        {editing ? (
          <ToolFields tool={dialog.row} />
        ) : (
          <p>从工具目录移除「{dialog.row.name}」？来源视频会保留。</p>
        )}
        {error && (
          <p role="alert" className="notice error">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button
            className="button"
            type="button"
            disabled={pending}
            onClick={close}
          >
            取消
          </button>
          <button className="button primary" disabled={pending}>
            {editing ? "保存修改" : "确认移除"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function ToolCatalog() {
  const { rows: tools, setRows: setTools, error } = useCatalog();
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState<CatalogDialog | null>(null);
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const matching = tools?.filter((t) => {
    const text = (t.name + "\n" + t.description).toLowerCase();
    return terms.every((term) => text.includes(term));
  });
  return (
    <section className="card tool-catalog">
      {error && <p role="alert">{error}</p>}
      {Boolean(tools?.length) && (
        <div className="catalog-toolbar">
          <input
            type="search"
            aria-label="搜索工具"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="按工具名称或用途搜索"
          />
          <small>{matching?.length} 个工具</small>
        </div>
      )}
      {matching?.length ? (
        <ul>
          {matching.map((t) => (
            <li key={t.name + ":" + t.url}>
              <strong>{t.name}</strong>
              {t.description && <p>{t.description}</p>}
              {t.url && <WebLink url={t.url}>{t.url}</WebLink>}
              <p className="muted">
                视频来源 ·{" "}
                {t.sources.map((s, i) => (
                  <span key={s.id}>
                    {i > 0 && "、"}
                    {s.url ? <WebLink url={s.url}>{s.title}</WebLink> : s.title}
                  </span>
                ))}
              </p>
              <div className="catalog-actions">
                <button
                  className="button small"
                  onClick={() => setDialog({ kind: "edit", row: t })}
                >
                  编辑工具
                </button>
                <button
                  className="text-link"
                  onClick={() => setDialog({ kind: "remove", row: t })}
                >
                  移除工具
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : tools?.length ? (
        <p className="muted">
          没有匹配的工具。
          <button className="text-link" onClick={() => setQuery("")}>
            清除搜索
          </button>
        </p>
      ) : (
        <p className="muted">
          {tools || !desktop
            ? "还没有登记工具。阅读视频后，可将其中提到的工具保存在这里。"
            : !error && "正在读取工具…"}
        </p>
      )}
      {dialog && (
        <ChangeCatalogTool
          dialog={dialog}
          close={() => setDialog(null)}
          saved={(rows) => {
            setDialog(null);
            setTools(rows);
            window.dispatchEvent(new Event("reading-catalog-changed"));
          }}
        />
      )}
    </section>
  );
}
