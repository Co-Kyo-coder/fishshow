import { useState } from "react";
import { ClipboardCopy } from "lucide-react";
import { projectName } from "../domain";
import { Modal } from "./common";

function Prompt({ text }: { text: string }) {
  const [label, setLabel] = useState("复制");
  return (
    <div className="section-toolbar">
      <span>{text}</span>
      <button
        className="button small"
        aria-label={`复制「${text}」`}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setLabel("已复制");
          } catch {
            setLabel("请手动复制");
          }
        }}
      >
        <ClipboardCopy size={14} />
        {label}
      </button>
    </div>
  );
}

export function DocumentSkill({
  project,
  legacy,
  paths,
  initialized,
  close,
  install,
  openFile,
}: {
  project: string;
  legacy: boolean;
  paths: string[];
  initialized: boolean;
  close: () => void;
  install: () => void;
  openFile: (path: string) => void;
}) {
  const prefix = legacy ? "showu" : "fishshow";
  const path = `skills/${prefix}-optimize-docs/SKILL.md`;
  const exists = paths.includes(path);
  return (
    <Modal title="文档优化技能" close={close}>
      <div className="document-skill">
        <p>
          让 AI 检查计划索引、整理需求文档并保留历史。安装后，在能读取本项目
          AGENTS.md 的 AI 工具中发送以下任一指令。
        </p>
        <Prompt text="优化 ShowU 文档结构" />
        <Prompt text="只检查 ShowU 文档结构，不改文件" />
        <p className="help-text">
          <strong>{projectName(project)}</strong> · .{prefix}/{path}
          {exists && (
            <button
              className="text-link"
              onClick={() => {
                close();
                openFile(path);
              }}
            >
              查看技能
            </button>
          )}
        </p>
        <p className="help-text">
          {initialized
            ? "仅为本项目补齐技能，将触发说明追加到根目录 AGENTS.md 末尾，文件缺失时新建。保留自定义内容，不重复登记。安装本身不会整理文档。"
            : "请先初始化项目或补全管理文件，再登记文档优化技能。"}
        </p>
      </div>
      <div className="modal-actions">
        <button className="button" onClick={close}>
          取消
        </button>
        {initialized && (
          <button
            className="button primary"
            onClick={() => {
              close();
              install();
            }}
          >
            {exists ? "确认补登记" : "确认安装并登记"}
          </button>
        )}
      </div>
    </Modal>
  );
}
