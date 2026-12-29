import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { biliTimeLink, transcriptExcerpts } from "../../reading";
import { WebLink } from "../WebLink";

// Link cue starts without rewriting the raw SRT/VTT text or its indentation.
function linkedText(text: string, sourceUrl: string) {
  if (!biliTimeLink(sourceUrl, "00:00")) return text;
  return text
    .split(/^((?:\d+:)?\d{2}:[0-5]\d)(?=(?:[.,]\d{1,3})?(?:\s|$))/gm)
    .map((part, i) =>
      i % 2 ? (
        <WebLink key={i} url={biliTimeLink(sourceUrl, part)}>
          {part}
        </WebLink>
      ) : (
        part
      ),
    );
}

export function TranscriptSource({
  text,
  sourceUrl,
  search,
  onSearch,
}: {
  search: string;
  onSearch: (query: string) => void;
  text: string;
  sourceUrl: string;
}) {
  const [limit, setLimit] = useState(30);
  const query = search.trim().toLowerCase();
  const searching = Boolean(query);
  const original = useMemo(
    () => linkedText(text, sourceUrl),
    [text, sourceUrl],
  );
  const excerpts = useMemo(
    () => (searching ? transcriptExcerpts(text) : []),
    [searching, text],
  );
  const matches = useMemo(
    () =>
      excerpts.filter(
        (cue) =>
          cue.text.toLowerCase().includes(query) || cue.time.includes(query),
      ),
    [excerpts, query],
  );
  if (!text.trim()) return <p className="muted">暂无字幕原文。</p>;
  return (
    <div className="reading-source">
      <div className="reading-source-body">
        <label className="reading-search">
          <Search size={14} />
          <input
            type="search"
            aria-label="搜索字幕原文"
            placeholder="按字幕内容或时间点查找"
            value={search}
            onChange={(e) => {
              onSearch(e.target.value);
              setLimit(30);
            }}
          />
        </label>
        {!query ? (
          <pre>{original}</pre>
        ) : (
          <>
            <p role="status">找到 {matches.length} 段字幕</p>
            <ul>
              {matches.slice(0, limit).map((cue, i) => {
                const url = biliTimeLink(sourceUrl, cue.time);
                return (
                  <li key={i}>
                    {cue.time &&
                      (url ? (
                        <WebLink url={url}>{cue.time}</WebLink>
                      ) : (
                        <small>{cue.time}</small>
                      ))}
                    {cue.time ? cue.text : linkedText(cue.text, sourceUrl)}
                  </li>
                );
              })}
            </ul>
            {matches.length > limit && (
              <button
                className="text-link"
                onClick={() => setLimit((n) => n + 30)}
              >
                查看更多结果
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
