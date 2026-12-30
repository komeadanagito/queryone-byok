//! Displays a bounded, read-only diff before staging edits in the affected tabs.
import { useMemo, useState } from "react";
import { Chunk } from "@codemirror/merge";
import { FileDiff } from "lucide-react";
import { ToolDialog } from "./ToolDialog";
import type { Patch } from "./edits";

export type Preview = {
  title: string;
  patches: Patch[];
  after?: (applied: boolean) => void;
};

function FileDiffView({ patch }: { patch: Patch }) {
  const { before, next, path } = patch;
  const chunks = useMemo(() => Chunk.build(before, next), [before, next]);
  return (
    <details open>
      <summary>
        <FileDiff size={14} />
        <span className="truncate">{path}</span> <small>{patch.edits.length}</small>
      </summary>
      {chunks.map(({ fromA, fromB, endA, endB }, i) => (
        <div key={i} className="ide-patch-lines">
          {fromA < endA && (
            <pre data-old>
              <span>{before.lineAt(fromA).number}</span>
              {before.sliceString(fromA, endA)}
            </pre>
          )}
          {fromB < endB && (
            <pre data-new>
              <span>{next.lineAt(fromB).number}</span>
              {next.sliceString(fromB, endB)}
            </pre>
          )}
        </div>
      ))}
    </details>
  );
}

export function PreviewEdits({
  preview,
  apply,
  close,
  zh,
}: {
  preview: Preview;
  apply: (patches: Patch[]) => Promise<void>;
  close: (applied: boolean) => void;
  zh: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { title, patches } = preview;
  async function stage() {
    setBusy(true);
    try {
      await apply(patches);
      close(true);
    } catch (err) {
      setError(
        (zh ? "文件已更改或无法编辑，请重新预览 " : "File changed or unavailable. Preview again. ") +
          String(err),
      );
      setBusy(false);
    }
  }
  return (
    <ToolDialog wide title={title} zh={zh} close={() => !busy && close(false)}>
      <div className="ide-patches overflow-auto">
        {patches.map((p) => (
          <FileDiffView key={p.path} patch={p} />
        ))}
        {!patches.length && <p className="p-4">{zh ? "没有需要修改的内容" : "No changes needed"}</p>}
      </div>
      {error && <p role="alert">{error}</p>}
      <footer>
        <span className="flex-1 text-muted-foreground">
          {patches.length}
          {zh ? " 个文件 · 应用后可撤销，保存后写入磁盘" : " files · Undoable until saved to disk"}
        </span>
        <button onClick={() => close(false)} disabled={busy}>
          {zh ? "取消" : "Cancel"}
        </button>
        <button data-primary disabled={!patches.length || busy || !!error} onClick={stage}>
          {zh ? "应用到编辑器" : "Apply to editors"}
        </button>
      </footer>
    </ToolDialog>
  );
}
