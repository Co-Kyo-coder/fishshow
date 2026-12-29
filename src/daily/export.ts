import { clockTime, type Materials, type Video } from "./domain";
function escape(s: string) {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
export function reportHtml(video: Video, materials: Materials) {
  const { digest, frames, description, transcript, comments } = materials;
  if (!digest) throw Error("尚未生成总结。");
  const section = (title: string, body: string) =>
    body ? "<h2>" + title + "</h2><pre>" + escape(body) + "</pre>" : "";
  const commentText = (pinned: boolean) =>
    comments
      .filter((c) => !!c.pinned === pinned)
      .map((c) => c.text)
      .join("\n\n");
  const images = frames
    .filter((f) => /^data:image\/jpeg;base64,[a-z0-9+/=]+$/i.test(f.src))
    .map(
      (f) =>
        '<figure><img alt="截图" src="' +
        f.src +
        '"><figcaption>' +
        clockTime(f.seconds) +
        "</figcaption></figure>",
    )
    .join("");
  return (
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; img-src data:; style-src &apos;unsafe-inline&apos;"><title>' +
    escape(video.title) +
    `</title><style>
      body{max-width:860px;margin:auto;padding:48px 24px;color:#000;background:#fff;overflow-wrap:anywhere;font:16px/1.6 Inter,Arial,system-ui,sans-serif}
      h1{font-size:40px;font-weight:900;line-height:1.1;letter-spacing:-.02em;margin:0 0 16px}
      h2{font-size:24px;line-height:1.2;letter-spacing:-.01em;margin:48px 0 16px;border-top:2px solid;padding-top:16px}
      pre{white-space:pre-wrap;font:inherit}figure{margin:32px 0}
      img{display:block;width:100%;max-height:500px;object-fit:contain;background:#000}
      figcaption{display:inline-block;background:#000;color:#00d4aa;font-size:12px;font-weight:700;letter-spacing:.12em;padding:4px 8px}
      summary{cursor:pointer;font-weight:700;padding:16px 32px;border:2px solid #000;margin-top:48px}
      summary:hover{color:#fff;background:#000}summary:focus-visible{outline:3px solid #b45700;outline-offset:3px}
      summary:active{color:#fff;background:#ff3366;border-color:#ff3366}
      @media(prefers-reduced-motion:no-preference){summary{transition:color .2s,background-color .2s,border-color .2s}}
    </style><h1>` +
    escape(video.title) +
    "</h1>" +
    escape(
      [video.author, video.url || video.reference, digest.model]
        .filter(Boolean)
        .join(" · "),
    ) +
    section("短总结", digest.short) +
    images +
    section("长总结", digest.long) +
    "<details><summary>查看原始材料</summary>" +
    section("简介", description) +
    section("置顶评论", commentText(true)) +
    section("评论", commentText(false)) +
    section("字幕或转录", transcript) +
    "</details></html>"
  );
}
export function downloadReport(video: Video, materials: Materials) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([reportHtml(video, materials)], {
      type: "text/html;charset=utf-8",
    }),
  );
  a.download =
    "FishShow-" +
    video.title.replace(/[\\/:*?"<>|\x00-\x1F]/g, "_").slice(0, 80) +
    ".html";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
