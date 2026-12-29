import { useEffect, useState } from "react";
import { duplicateSubtitles } from "../daily/duplicateSubtitles";
import { readingError } from "../reading";
import { Modal } from "./common";

export function SubtitleCheck({
  close,
  inspect,
}: {
  close: () => void;
  inspect: (id: string) => void;
}) {
  const [result, setResult] =
    useState<Awaited<ReturnType<typeof duplicateSubtitles>>>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    duplicateSubtitles(signal).then(
      (value) => {
        if (!signal.aborted) setResult(value);
      },
      (e) => {
        if (!signal.aborted) setError(readingError(e));
      },
    );
    return () => controller.abort();
  }, []);
  return (
    <Modal title="检查重复字幕" close={close}>
      {error ? (
        <p role="alert">{error}</p>
      ) : !result ? (
        <p role="status">正在本机比对 B 站视频的当前字幕…</p>
      ) : (
        <div className="subtitle-check">
          <p role="status">
            已检查 {result.checked} 个有字幕的 B 站视频及分 P，
            {result.groups.length
              ? `发现 ${result.groups.length} 组相同字幕。`
              : "未发现相同字幕。"}
          </p>
          <p>
            只比较当前字幕全文（含时间码）。相同内容也可能来自转载。
            {result.groups.length > 0 &&
              "点击视频查看，发现有误可选择「重新获取字幕」。"}
          </p>
          {result.groups.map((group, i) => (
            <section key={i}>
              <h3>
                第 {i + 1} 组 · {group.length} 个视频
              </h3>
              {group.map(({ videoId, title, part }) => (
                <button
                  className="text-link"
                  key={videoId}
                  onClick={() => inspect(videoId)}
                >
                  {title} <small>{part}</small>
                </button>
              ))}
            </section>
          ))}
        </div>
      )}
    </Modal>
  );
}
