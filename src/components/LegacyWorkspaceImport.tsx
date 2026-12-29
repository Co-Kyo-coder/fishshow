import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as pickFolder } from "@tauri-apps/plugin-dialog";
import { desktop } from "../api";
import { parseBackup, restoreShelf } from "../reading";
import { Modal } from "./common";

type Preview = { projects: number; tools: number; notebook: boolean };

export function LegacyWorkspaceImport({ onImported }: { onImported: () => void | Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function inspect() {
    setOpen(true); setBusy(true); setMessage(""); setPreview(undefined);
    try { setPreview(await invoke<Preview>("legacy_preview")); }
    catch (reason) { setMessage(String(reason)); }
    finally { setBusy(false); }
  }
  async function load(notebook: boolean, chooseFolder = false) {
    setBusy(true); setMessage("");
    try {
      if (notebook) {
        const profile = chooseFolder ? await pickFolder({ directory: true, multiple: false, title: "选择旧桌面版数据目录" }) : null;
        if (chooseFolder && !profile) return;
        const data = await invoke<string>("open_legacy_notebook", { profile });
        const count = await restoreShelf(parseBackup(data));
        setMessage(`已导入 ${count} 篇笔记。重复笔记已跳过。`);
      } else {
        const result = await invoke<{ added: number; unavailable: number }>("import_legacy_workspace");
        setMessage(`已合并工具目录，新增 ${result.added} 个项目。` + (result.unavailable ? `有 ${result.unavailable} 个旧目录已移动，可手动打开。` : ""));
      }
      await onImported();
    } catch (reason) { setMessage(String(reason)); }
    finally { setBusy(false); }
  }
  return <>
    <button className="text-link" disabled={!desktop} onClick={inspect}>从旧版迁移</button>
    {open && <Modal title="从旧版迁移" close={() => { if (!busy) setOpen(false); }}>
      {preview && <>
        <p>旧版记录了 {preview.projects} 个项目和 {preview.tools} 项工具。项目文件继续保存在原目录。</p>
        <div className="modal-actions">
          <button className="button" disabled={busy || !preview.notebook} onClick={() => load(true)}>导入旧笔记</button>
          <button className="button primary" disabled={busy || !(preview.projects || preview.tools)} onClick={() => load(false)}>合并项目与工具</button>
        </div>
        {preview.notebook && <p>导入笔记前请关闭旧版桌面程序。</p>}
        {!preview.notebook && <p>未检测到旧版桌面笔记。备份文件可在视频知识中恢复。</p>}
      </>}
      <button className="text-link" disabled={busy} onClick={() => load(true, true)}>从旧版数据目录导入笔记…</button>
      <p role="status">{busy ? "正在读取…" : message}</p>
    </Modal>}
  </>;
}
