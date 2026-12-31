import { useState } from "react";
import { Check, Copy } from "lucide-react";

export function CopyText({
  text,
  label = "复制",
}: {
  text: string;
  label?: string;
}) {
  const [message, setMessage] = useState("");
  return (
    <button
      type="button"
      className="text-link"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setMessage("已复制");
        } catch {
          setMessage("请选中文字复制");
        }
        window.setTimeout(() => setMessage(""), 2000);
      }}
    >
      {message === "已复制" ? <Check size={14} /> : <Copy size={14} />}
      {message || label}
    </button>
  );
}
