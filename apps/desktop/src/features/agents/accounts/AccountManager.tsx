//! Places the official account switcher beside an agent's refresh action.
import { useId, useRef, useState } from "react";
import type { AccountTool, AgentAccount } from "../../../shared/api";
import { Button } from "../../../shared/ui/Button";
import controls from "../../../shared/ui/Controls.module.scss";
import { TextInput } from "../../../shared/ui/FormControls";
import { Icon } from "../../../shared/ui/Icon";
import {
  accountsIcon, editIcon, importFileIcon, keyRoundIcon, refreshIcon, signInIcon, trashIcon,
} from "../../../shared/ui/icons";
import { Modal } from "../../../shared/ui/Modal";
import { TooltipTrigger } from "../../../shared/ui/TooltipTrigger";
import { VirtualList } from "../../../shared/virtual/VirtualList";
import { accountError, useAccounts } from "./useAccounts";
import { OpenCodeLogin } from "./OpenCodeLogin";
import styles from "./AccountManager.module.scss";

interface Props {
  tool: AccountTool;
  label: string;
  disabled?: boolean;
  onChanged?: () => void;
}

export function AccountManager({ disabled, ...props }: Props) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const title = t("登录与账号管理");
  return <>
    <TooltipTrigger label={title}>
      <button type="button" className={`${controls.iconButton} ${styles.trigger}`}
        aria-label={title} aria-haspopup="dialog" aria-expanded={open}
        aria-controls={open ? id : undefined} disabled={disabled}
        onClick={() => setOpen(true)}>
        <Icon icon={accountsIcon} size="1.12em" />
      </button>
    </TooltipTrigger>
    {open && <AccountDialog {...props} id={id} onClose={() => setOpen(false)} />}
  </>;
}

function AccountDialog({ id, tool, label, onChanged, onClose }: Props & {id: string; onClose: () => void}) {
  const { rows, pending, notice, error, run, cancel, canOpenLink, openLink, deviceCode, goDenied } = useAccounts(tool, onChanged);
  const [choosing, setChoosing] = useState(false);
  const [editing, setEditing] = useState<{ id: string; mode: "remove" | "rename" } | null>(null);
  const [name, setName] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const busy = pending !== null;
  const signingIn = pending === "login";
  const changed = notice === "switch" || notice === "login";
  const formats = tool === "claude_code" ? t("支持 .credentials.json 或包含 Claude Code 登录信息的 auth.json。")
    : tool === "opencode" ? t("使用 OpenCode 账号登录，或连接已订阅 OpenCode Go 的工作区。支持导入 auth.json。")
    : t("支持 {tool} 的 auth.json。", {tool: label});
  const submitEdit = async () => {
    if (!editing || busy) return;
    const ok = await run(editing.mode === "rename"
      ? { action: "rename", id: editing.id, name: name.trim() }
      : { action: "remove", id: editing.id });
    if (ok) setEditing(null);
  };
  const close = () => {
    if (signingIn) cancel();
    else if (choosing) setChoosing(false);
    else if (editing) setEditing(null);
    else onClose();
  };
  const login = () => {
    setChoosing(false);
    void run({ action: "login" });
  };

  function actions(row: AgentAccount) {
    if (editing?.id === row.id) return <>
      <Button size="small" disabled={busy} onClick={() => setEditing(null)}>{t("取消")}</Button>
      <Button size="small" variant="primary" disabled={busy || (editing.mode === "rename" && !name.trim())}
        onClick={() => void submitEdit()}>{editing.mode === "remove" ? t("确认移除") : t("保存")}</Button>
    </>;
    if (!row.saved) return <Button size="small" disabled={busy || !!editing}
      onClick={() => void run({action:"save", id:row.id})}>{t("保存当前账号")}</Button>;
    return <>
      <TooltipTrigger label={t("重命名")}>
        <button type="button" className={controls.iconButton} aria-label={t("重命名 {name}",{name:row.name})}
          disabled={busy || !!editing} onClick={() => { setName(row.name); setEditing({id:row.id,mode:"rename"}); }}>
          <Icon icon={editIcon} />
        </button>
      </TooltipTrigger>
      <TooltipTrigger label={t("移除保存的账号")}>
        <button type="button" className={controls.iconButton} aria-label={t("移除 {name}",{name:row.name})}
          disabled={busy || !!editing} onClick={() => setEditing({id:row.id,mode:"remove"})}>
          <Icon icon={trashIcon} />
        </button>
      </TooltipTrigger>
      {!row.active && <Button size="small" disabled={busy || !!editing}
        onClick={() => void run({action:"switch",id:row.id})}>{t("切换")}</Button>}
    </>;
  }

  return <Modal id={id} open compact title={t("{tool} · 账号管理", { tool: label })}
    busy={busy && !signingIn && pending !== "list"} onClose={close}
    closeLabel={signingIn || choosing ? t("取消登录") : editing ? t("取消编辑") : t("关闭")}>
    <div className={styles.body}>
      {!choosing && <div className={styles.bar}>
        <Button variant="primary" disabled={busy || !!editing} onClick={login}>
          <Icon icon={signInIcon} size="1.1em" />{tool === "opencode" ? t("登录 OpenCode") : t("登录新账号")}
        </Button>
        {tool === "opencode" && <Button disabled={busy || !!editing} onClick={() => { cancel(); setChoosing(true); }}>
          <Icon icon={keyRoundIcon} size="1.1em" />Go API Key
        </Button>}
        <Button disabled={busy || !!editing} onClick={() => picker.current?.click()}>
          <Icon icon={importFileIcon} size="1.1em" />{t("导入 auth.json")}
        </Button>
        <input type="file" hidden ref={picker} accept=".json,application/json"
          onChange={e => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (file) void run(undefined, file);
          }} />
        <TooltipTrigger label={t("刷新")}>
          <button type="button" className={controls.iconButton} aria-label={t("刷新账号")}
            disabled={busy || !!editing} onClick={() => void run()}>
            <Icon icon={refreshIcon} className={pending === "list" ? controls.spin : ""} />
          </button>
        </TooltipTrigger>
      </div>}
      {choosing && <OpenCodeLogin disabled={busy} onConnect={async (provider, key) => {
        if (await run({ action: "connect", provider, key })) setChoosing(false);
      }} />}
      <div className={styles.hint} aria-live="polite">
        {error ? <span role="alert">{accountError(error)}</span>
          : signingIn && deviceCode ? t("在 OpenCode 页面确认验证码 {code}。", { code: deviceCode })
          : signingIn ? t("请在浏览器中完成授权，成功后自动切换账号。")
          : busy ? t("处理中…")
          : choosing ? null
          : goDenied ? <span role="alert">{t("密钥无效或工作区未开通 OpenCode Go，请检查密钥和订阅。")}</span>
          : notice === "connect" ? t("已保存并启用 API Key。已打开的 CLI 会话可能需要重启。")
          : changed ? t("已切换登录账号。已打开的 CLI 会话可能需要重启。")
          : notice === "import" ? t("已导入，点击「切换」即可使用。")
          : notice === "remove" ? t("已移除保存的副本，当前登录不受影响。")
          : formats}
        {signingIn && canOpenLink && <Button size="small" onClick={() => void openLink()}>{t("打开授权页面")}</Button>}
      </div>
      {!choosing && (rows.length > 0 ? <VirtualList items={rows} itemKey="id" itemGap={6} estimatedItemHeight={62}
        className={styles.list} style={{height: Math.min(rows.length, 5) * 68 - 6}}>
        {row => <div className={styles.row} data-active={row.active}>
          <span className={styles.avatar} aria-hidden="true">
            {row.api_key ? <Icon icon={keyRoundIcon} size="1.1em" /> : row.name.slice(0,1).toUpperCase()}
          </span>
          <div className={styles.identity}>
            {editing?.id === row.id && editing.mode === "rename"
              ? <TextInput autoFocus value={name} maxLength={80} aria-label={t("账号名称")}
                  onChange={e => setName(e.currentTarget.value)}
                  onKeyDown={e => {
                    if (e.key === "Enter" && name.trim() && !e.nativeEvent.isComposing) void submitEdit();
                  }} />
              : <>
                <div className={styles.line}>
                  <strong title={row.name}>{row.name}</strong>
                  {row.active && <span className={styles.active}>{t("当前登录")}</span>}
                  <span className={styles.plan} data-known={!!row.plan_label}
                    title={row.plan_label ?? t("此账号未提供订阅方案信息。")}>
                    {row.plan_label || t("方案未知")}
                  </span>
                </div>
                <small>{editing?.id === row.id ? t("仅移除本机副本，保留 CLI 登录。")
                  : `${row.provider === "opencode-go" ? "OpenCode Go" : row.provider} · ${row.api_key ? "API Key" : "OAuth"}`}</small>
              </>}
          </div>
          <div className={styles.actions}>{actions(row)}</div>
        </div>}
      </VirtualList> : !busy && !error && <div className={styles.empty}>{t("暂无账号，可登录或导入登录文件。")}</div>)}
      <small className={styles.note}>{t("账号仅保存在本机。切换前自动保存当前账号，不更改模型和路由。")}</small>
    </div>
  </Modal>;
}
