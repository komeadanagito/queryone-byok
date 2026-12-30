//! Edits the launch preference without replacing any running shell.
import { useState } from "react";
import { Dialog, DialogPopup } from "~/components/ui/dialog";
import { profileName, type Preferences, type Profile } from "./profiles";

export function Settings({
  zh,
  profiles,
  value,
  close,
  apply,
}: {
  zh: boolean;
  profiles: Profile[];
  value: Preferences;
  close: () => void;
  apply: (settings: Preferences) => void;
}) {
  const [shell, setShell] = useState(value.shell);
  const [size, setSize] = useState(String(value.size));
  const title = zh ? "终端设置" : "Terminal settings";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup aria-label={title} size="sm" className="terminal-settings-dialog">
        <form
          className="terminal-settings"
          onSubmit={(e) => {
            e.preventDefault();
            apply({ shell, size: Number(size) });
          }}
        >
          <strong>{title}</strong>
          <label>
            {zh ? "默认终端" : "Default shell"}
            <select value={shell} onChange={(e) => setShell(e.target.value)}>
              {profiles.map((profile) => {
                const name = profileName(profile);
                return (
                  <option key={name} value={name}>
                    {name}
                  </option>
                );
              })}
            </select>
          </label>
          <label>
            {zh ? "字号" : "Font size"}
            <input
              type="number"
              min={10}
              max={24}
              required
              value={size}
              onChange={(e) => setSize(e.target.value)}
            />
          </label>
          <div className="flex items-center justify-between gap-2">
            <span
              className="truncate"
              style={{
                fontFamily: '"JetBrains Mono", monospace',
                fontSize: Number(size) >= 10 && Number(size) <= 24 ? Number(size) : 14,
              }}
            >
              JetBrains Mono
            </span>
            <button type="button" className="ml-auto rounded border px-3 py-1" onClick={close}>
              {zh ? "取消" : "Cancel"}
            </button>
            <button type="submit" className="rounded bg-blue-500 px-3 py-1 text-white">
              {zh ? "确定" : "OK"}
            </button>
          </div>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
