import { useEffect, useState, type ReactNode } from "react";
import {
  recentAutoReadResults,
  enableAutoRead,
  progressEvent,
  type AutoReadResult,
} from "../biliAutoRead";
import { readingError } from "../reading";

export function BiliAutoReadOption({
  userId,
  enabled,
  children,
}: {
  userId: string;
  enabled: boolean;
  children: ReactNode;
}) {
  const [results, setResults] = useState<AutoReadResult[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    let sequence = 0;
    async function refresh() {
      const request = ++sequence;
      try {
        const recent = enabled ? await recentAutoReadResults(userId) : [];
        if (current && request === sequence) {
          setResults(recent);
          setError("");
        }
      } catch (cause) {
        if (current && request === sequence) setError(readingError(cause));
      }
    }
    void refresh();
    window.addEventListener(progressEvent, refresh);
    window.addEventListener("focus", refresh);
    return () => {
      current = false;
      window.removeEventListener(progressEvent, refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [userId, enabled]);
  return (
    <div>
      <label className="reading-permission">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => {
            try {
              enableAutoRead(userId, event.target.checked);
            } catch (cause) {
              setError(readingError(cause));
            }
          }}
        />
        自动读取字幕并保存笔记
      </label>
      {children}
      <p className="bili-hint">
        每次最多读取 3
        条。优先用字幕，缺少字幕时临时获取音轨并本地转录。不会自动发送给总结模型。
      </p>
      {error && <p role="alert">{error}</p>}
      {enabled && !!results.length && (
        <details>
          <summary>近期字幕读取记录</summary>
          <ul>
            {results.map((row) => (
              <li key={row.bvid}>
                <strong>{row.title}</strong>
                {" · "}
                {row.status === "saved"
                  ? "已加入笔记"
                  : `待重试 · ${row.error || "读取失败"}（${new Date(row.retryAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} 后）`}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
