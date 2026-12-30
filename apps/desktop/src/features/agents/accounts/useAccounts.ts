//! Owns a single account dialog's requests and discards late or cancelled responses.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type AccountAction, type AccountTool, type AgentAccount } from "../../../shared/api";

type Operation = AccountAction["action"] | "list";

export function accountError(code: string) {
  switch (code) {
    case "invalid_file": return t("文件格式不匹配，请选择当前工具的登录 JSON 文件。");
    case "oversize": return t("登录文件不能超过 1 MB。");
    case "invalid_live": return t("当前登录文件或配置无法解析，请先检查原文件。");
    case "unsupported_store": return t("当前工具使用系统钥匙串或非文件存储，无法通过登录文件切换账号。");
    case "invalid_name": return t("请输入 1 到 80 个字符的账号名称。");
    case "busy": return t("另一个窗口正在管理账号，请稍后重试。");
    case "missing":
    case "conflict": return t("账号已发生变化，请刷新后重试。");
    case "vault": return t("无法读取本机保存的账号，请检查当前系统用户和文件。");
    case "storage": return t("无法读写本机登录文件，请检查文件权限。");
    case "not_installed": return t("未找到对应的 CLI，请先安装后再登录。");
    case "login_timeout": return t("登录超时，请重新登录。");
    case "login_failed": return t("登录未完成，请检查浏览器中的授权结果，然后重试。");
    case "browser": return t("无法打开浏览器，请检查默认浏览器设置后重试。");
    case "demo": return t("请在桌面应用中管理本机账号。");
    default: return t("账号操作失败，请刷新后重试。");
  }
}

export function useAccounts(tool: AccountTool, onChanged?: () => void) {
  const [rows, setRows] = useState<AgentAccount[]>([]);
  const [pending, setPending] = useState<Operation | null>(null);
  const [error, setError] = useState("");
  const [link, setLink] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [subscription, setSubscription] = useState<{id: string; label: string | null} | null>(null);
  const [notice, setNotice] = useState<Operation | null>(null);
  const request = useRef<AbortController | null>(null);
  const changed = useRef(onChanged);
  changed.current = onChanged;

  const cancel = useCallback(() => {
    request.current?.abort();
    request.current = null;
    setLink("");
    setError("");
    setPending(null);
  }, []);

  const run = useCallback(async (action?: AccountAction, file?: File) => {
    if (request.current) return false;
    const controller = new AbortController();
    request.current = controller;
    setPending(file ? "import" : action?.action ?? "list");
    setError("");
    setNotice(null);
    try {
      if (file) {
        if (file.size > 1024 * 1024) throw new Error("oversize");
        action = { action: "import", json: await file.text() };
      }
      if (controller.signal.aborted) return false;
      const entries = await api.agentAccounts(tool, action, controller.signal, url => {
        if (!controller.signal.aborted) setLink(url);
      });
      if (controller.signal.aborted) return false;
      setRows(entries);
      if (!action || action.action === "login" || action.action === "connect") setRefresh(n => n + 1);
      if (action?.action === "switch" || action?.action === "login" || action?.action === "connect") {
        changed.current?.();
      }
      setNotice(action?.action ?? null);
      return true;
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "storage");
      return false;
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLink("");
        setPending(null);
      }
    }
  }, [tool]);

  useEffect(() => {
    void run();
    return cancel;
  }, [run, cancel]);

  const billable = rows.find(row => row.active && (
    (tool === "grok" && !row.api_key) ||
    (tool === "opencode" && row.provider === "opencode-go" && row.api_key)
  ));
  const activeId = billable?.id;
  const saved = billable?.saved;
  useEffect(() => {
    if (!activeId || (tool !== "grok" && tool !== "opencode")) return;
    const controller = new AbortController();
    void api.accountPlan(tool, activeId, controller.signal).then(({ plan_label, denied }) => {
      if (!controller.signal.aborted && (plan_label || denied)) setSubscription({ id: activeId, label: plan_label });
    }).catch(() => {
      // Keep the last known subscription if the billing service is offline.
    });
    return () => controller.abort();
  }, [tool, activeId, saved, refresh]);

  const openLink = async () => {
    const current = request.current;
    if (!link || !current) return;
    setError("");
    try {
      await api.openExternalUrl(link);
    } catch {
      if (current === request.current) setError("browser");
    }
  };

  const accounts = subscription && subscription.id === activeId
    ? rows.map(row => row.id === activeId ? { ...row, plan_label: subscription.label } : row)
    : rows;
  const deviceCode = tool === "opencode" && link ? new URL(link).searchParams.get("user_code") : null;
  const goDenied = tool === "opencode" && subscription?.id === activeId && subscription?.label === null;
  return { rows: accounts, pending, error, notice, run, cancel, canOpenLink: !!link, openLink, deviceCode, goDenied };
}
