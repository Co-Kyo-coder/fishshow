import { useState, type ReactNode } from "react";
import { api, desktop } from "../api";

export function WebLink({ url, children }: { url: string; children?: ReactNode }) {
  const [error, setError] = useState("");
  let target: URL;
  try {
    target = new URL(url);
    if (!["https:", "http:"].includes(target.protocol) || target.username || target.password)
      return <>{children || url}</>;
  } catch {
    return <>{children || url}</>;
  }
  return <>
    <a href={target.href} target="_blank" rel="noreferrer" onClick={event => {
      if (!desktop) return;
      event.preventDefault();
      setError("");
      void api.openWeb(target.href).catch(reason => setError(String(reason)));
    }}>{children || url}</a>
    {error && <span role="alert" className="danger-text">{error}</span>}
  </>;
}
