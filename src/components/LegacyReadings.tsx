import { useEffect, useRef, useState, type FormEvent } from "react";
import { desktop } from "../api";
import { legacyReading, LegacyError } from "../legacyReading";
import type { ReadingItem } from "../reading";

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export function LegacyReadings({
  onRead,
}: {
  onRead: (item: ReadingItem) => void;
}) {
  const [mode, setMode] = useState<
    "connecting" | "offline" | "login" | "ready"
  >("connecting");
  const [account, setAccount] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const [term, setTerm] = useState("");
  const [items, setItems] = useState<ReadingItem[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);

  useEffect(() => {
    let current = true;
    setMode("connecting");
    setError("");
    async function connect() {
      if (!desktop) throw new Error("请在 FishShow 桌面端导入旧摘要。");
      if (!(await legacyReading.status()).initialized)
        throw new Error("旧视频库还没有建立工作区。");
      const user = await legacyReading.me();
      if (current) {
        setAccount(user.username);
        setMode("ready");
      }
    }
    void connect().catch((e) => {
      if (!current) return;
      if (e instanceof LegacyError && e.status === 401) setMode("login");
      else {
        setMode("offline");
        setError(message(e));
      }
    });
    return () => {
      current = false;
    };
  }, [attempt]);

  async function load(search: string, offset: number) {
    const token = ++generation.current;
    setBusy(true);
    setError("");
    try {
      const result = await legacyReading.feed(search, offset);
      if (token !== generation.current) return;
      setItems((previous) =>
        offset === 0
          ? result.items
          : [
              ...new Map(
                [...previous, ...result.items].map((item) => [item.id, item]),
              ).values(),
            ],
      );
      setNext(result.next);
    } catch (e) {
      if (token !== generation.current) return;
      if (e instanceof LegacyError && e.status === 401) {
        setItems([]);
        setMode("login");
      }
      setError(message(e));
    } finally {
      if (token === generation.current) setBusy(false);
    }
  }

  useEffect(() => {
    if (mode === "ready") {
      setTerm("");
      setQuery("");
      setItems([]);
      setNext(null);
      void load("", 0);
    }
    return () => {
      generation.current++;
    };
  }, [mode]);

  async function authenticate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    setBusy(true);
    setError("");
    try {
      await legacyReading.login(
        String(fields.get("username")).trim(),
        String(fields.get("password")),
      );
      form.reset();
      const user = await legacyReading.me();
      setAccount(user.username);
      setMode("ready");
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    setError("");
    try {
      await legacyReading.logout();
      setMode("login");
      setItems([]);
      setAccount("");
    } catch (e) {
      setError(message(e));
      setMode("offline");
      setItems([]);
      setAccount("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="reading-form card" aria-label="导入旧摘要">
      {mode === "connecting" && <p role="status">正在连接本机旧视频库…</p>}
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {mode === "offline" && desktop && (
        <button className="button" onClick={() => setAttempt((n) => n + 1)}>
          重新连接
        </button>
      )}
      {mode === "login" && (
        <form onSubmit={authenticate}>
          <p>登录本机 FishingNet 后，选择要保存到 FishShow 的摘要。</p>
          <label>
            旧库用户名
            <input
              name="username"
              required
              maxLength={50}
              autoComplete="username"
            />
          </label>
          <label>
            旧库密码
            <input
              name="password"
              type="password"
              required
              maxLength={200}
              autoComplete="current-password"
            />
          </label>
          <button className="button primary" disabled={busy}>
            登录旧视频库
          </button>
        </form>
      )}
      {mode === "ready" && (
        <>
          <div className="reading-toolbar">
            <span>{account}</span>
            <button
              className="text-link"
              disabled={busy}
              onClick={() => void disconnect()}
            >
              退出旧库账号
            </button>
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              setTerm(query.trim());
              setItems([]);
              setNext(null);
              void load(query.trim(), 0);
            }}
          >
            <label>
              搜索已有摘要
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                maxLength={256}
              />
            </label>
            <button className="button" disabled={busy}>
              搜索
            </button>
          </form>
          {busy && <p role="status">正在读取…</p>}
          {!items.length && !busy && !error && <p>没有找到摘要。</p>}
          {items.map((item) => (
            <article key={item.id} className="card reading-detail">
              <h3>{item.title}</h3>
              <p>{item.summary}</p>
              <button className="button small" onClick={() => onRead(item)}>
                导入这条摘要
              </button>
            </article>
          ))}
          {next !== null && (
            <button
              className="button"
              disabled={busy}
              onClick={() => void load(term, next)}
            >
              加载更多
            </button>
          )}
        </>
      )}
    </section>
  );
}
