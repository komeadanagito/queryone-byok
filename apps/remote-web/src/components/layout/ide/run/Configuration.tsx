//! Edits explicit executable, working directory, argument and debugger choices per project.
import { useRef, useState } from "react";
import { ToolDialog } from "../project/ToolDialog";
import type { Adapter, Profile } from "./profiles";

export function Configuration({
  zh,
  profile,
  save,
  close,
  remove,
}: {
  zh: boolean;
  profile?: Profile;
  save: (profile: Profile) => void;
  close: () => void;
  remove: () => void;
}) {
  const [name, setName] = useState(profile?.name ?? "");
  const [program, setProgram] = useState(profile?.program ?? "");
  const [args, setArgs] = useState(profile?.args.join("\n") ?? "");
  const [cwd, setCwd] = useState(profile?.cwd ?? "");
  const [adapter, setAdapter] = useState(profile?.adapter ?? "");
  const [script, setScript] = useState(profile?.script ?? "");
  const [test, setTest] = useState(profile?.kind === "test");
  const focus = useRef<HTMLInputElement>(null);
  return (
    <ToolDialog title={zh ? "编辑运行配置" : "Edit run configuration"} zh={zh} close={close} focus={focus}>
      <div className="ide-config overflow-auto">
        <label>
          {zh ? "配置名称" : "Configuration name"}
          <input value={name} ref={focus} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          {zh ? "可执行文件" : "Executable"}
          <input value={program} placeholder="node" onChange={(e) => setProgram(e.target.value)} />
        </label>
        <label>
          {zh ? "参数，每行一个" : "Arguments, one per line"}
          <textarea value={args} rows={3} placeholder="$FILE$" onChange={(e) => setArgs(e.target.value)} />
        </label>
        <label>
          {zh ? "工作目录" : "Working directory"}
          <input
            value={cwd}
            placeholder={zh ? "相对于项目目录" : "Relative to project root"}
            onChange={(e) => setCwd(e.target.value)}
          />
        </label>
        <label>
          {zh ? "调试器" : "Debugger"}
          <select value={adapter} onChange={(e) => setAdapter(e.target.value)}>
            <option value="">{zh ? "无" : "None"}</option>
            <option value="node">Node.js</option>
            <option value="python">Python · debugpy</option>
            <option value="lldb">C/C++ · Rust · LLDB</option>
            <option value="go">Go · Delve</option>
          </select>
        </label>
        {adapter && (
          <label>
            {zh ? "调试入口" : "Debug target"}
            <input value={script} placeholder="$FILE$" onChange={(e) => setScript(e.target.value)} />
          </label>
        )}
        <label>
          <span>{zh ? "测试配置" : "Test configuration"}</span>
          <input
            type="checkbox"
            className="justify-self-start"
            checked={test}
            onChange={(event) => setTest(event.target.checked)}
          />
        </label>
        <small>
          {zh
            ? "可在参数里使用 $FILE$ 表示当前文件，$PROJECT_DIR$ 表示项目目录。配置仅保存在本机，请勿填写密钥。"
            : "Arguments support $FILE$ and $PROJECT_DIR$. Configurations are local. Keep secrets out of them."}
        </small>
      </div>
      <footer>
        {profile && <button onClick={remove}>{zh ? "删除配置" : "Delete configuration"}</button>}
        <button className="ml-auto" onClick={close}>
          {zh ? "取消" : "Cancel"}
        </button>
        <button
          data-primary
          disabled={!name.trim() || !program.trim()}
          onClick={() =>
            save({
              name: name.trim(),
              program: program.trim(),
              args: args ? args.split("\n") : [],
              cwd: cwd.trim(),
              kind: test ? "test" : "run",
              custom: true,
              adapter: (adapter as Adapter) || undefined,
              script: adapter ? script.trim() || "$FILE$" : undefined,
            })
          }
        >
          {zh ? "保存配置" : "Save configuration"}
        </button>
      </footer>
    </ToolDialog>
  );
}
