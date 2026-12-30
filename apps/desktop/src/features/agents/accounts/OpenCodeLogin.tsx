//! Connects a Go workspace key or an explicitly named OpenCode provider.
import { useState } from "react";
import { Button } from "../../../shared/ui/Button";
import { SecretTextInput, TextInput } from "../../../shared/ui/FormControls";
import { Icon } from "../../../shared/ui/Icon";
import { keyRoundIcon } from "../../../shared/ui/icons";
import styles from "./AccountManager.module.scss";

interface Props {
  disabled: boolean;
  onConnect: (provider: string, key: string) => void;
}

export function OpenCodeLogin({ disabled, onConnect }: Props) {
  const [other, setOther] = useState(false);
  const [provider, setProvider] = useState("");
  const [key, setKey] = useState("");
  const id = other ? provider.trim() : "opencode-go";
  const valid = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id)
    && !["constructor", "prototype"].includes(id) && /^\S+$/.test(key.trim());

  return <div className={styles.providers}>
    <div className={styles.bar}>
      <Icon icon={keyRoundIcon} size="1.1em" />
      <strong>{other ? t("其他服务商") : "OpenCode Go"}</strong>
      <Button size="small" disabled={disabled} onClick={() => {
        setKey("");
        setOther(!other);
      }}>{other ? "OpenCode Go" : t("其他服务商")}</Button>
    </div>
    <small>{other ? t("输入服务商 ID 和对应的 API Key，例如 anthropic 或 openrouter。")
      : t("粘贴已订阅 Go 的 OpenCode 工作区 API Key。")}</small>
    <form className={styles.providerFields} data-other={other} onSubmit={e => {
      e.preventDefault();
      if (valid && !disabled) onConnect(id, key.trim());
    }}>
      {other && <TextInput placeholder={t("服务商 ID")} aria-label={t("服务商 ID")} maxLength={128}
        value={provider} autoComplete="off" spellCheck={false} disabled={disabled}
        onChange={e => setProvider(e.currentTarget.value)} />}
      <SecretTextInput autoFocus placeholder="API Key" aria-label="API Key" spellCheck={false}
        autoComplete="new-password" value={key} disabled={disabled}
        onChange={e => setKey(e.currentTarget.value)} />
      <Button variant="primary" type="submit" disabled={disabled || !valid}>{t("连接并使用")}</Button>
    </form>
  </div>;
}
