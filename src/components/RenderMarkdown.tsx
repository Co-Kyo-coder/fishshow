import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { WebLink } from "./WebLink";
export default function RenderMarkdown({
  content,
  navigate,
}: {
  content: string;
  navigate?: (path: string) => void;
}) {
  return (
    <div className="markdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) =>
            href && /^https?:\/\//i.test(href) ? (
              <WebLink url={href}>{children}</WebLink>
            ) : href && !/^(https?:|mailto:|\/|#)/.test(href) && navigate ? (
              <button className="text-link" onClick={() => navigate(href)}>
                {children}
              </button>
            ) : (
              <span title={href}>{children}</span>
            ),
          img: ({ alt }) => (
            <span className="muted">[图片：{alt || "未加载"}]</span>
          ),
        }}
      >
        {content}
      </Markdown>
    </div>
  );
}
