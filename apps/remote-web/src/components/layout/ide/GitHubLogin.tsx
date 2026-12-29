//! Keeps browser authorization and its one-time code local to the active pull request panel.
import { ArrowUpRight, Copy, Github } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

type Verification = {
  code: string;
  copied?: boolean;
  browser?: "manual" | "opened" | "failed";
  copy: () => Promise<void>;
  open: () => Promise<void>;
};
type LoginError = "failed" | "invalid_challenge" | "timeout";
type Result = "success" | "missing_cli" | LoginError;

export function GitHubLogin({
  zh,
  refresh,
  browse,
  working,
  setWorking,
}: {
  zh: boolean;
  refresh: () => void;
  browse: () => void;
  working: boolean;
  setWorking: (value: boolean) => void;
}) {
  const attempt = useRef<AbortController | null>(null);
  const [error, setError] = useState<LoginError>();
  const [step, setStep] = useState<Verification>();
  const cancel = useCallback(() => {
    attempt.current?.abort();
    attempt.current = null;
    setStep(undefined);
    setWorking(false);
  }, [setWorking]);

  useEffect(() => {
    const owner = window.parent;
    const resume = () => {
      if (!attempt.current) refresh();
    };
    owner.addEventListener("focus", resume);
    window.addEventListener("pagehide", cancel);
    return () => {
      owner.removeEventListener("focus", resume);
      window.removeEventListener("pagehide", cancel);
      attempt.current?.abort();
    };
  }, [refresh, cancel]);

  function signIn() {
    const host = window.frameElement;
    if (!host || attempt.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    attempt.current = controller;
    setError(undefined);
    setWorking(true);
    host.dispatchEvent(
      new CustomEvent("workspace-tool", {
        detail: {
          action: "github-login",
          value: {
            signal,
            verify: (data: Verification) => {
              if (!signal.aborted) setStep(data);
            },
            resolve: (result: Result) => {
              if (signal.aborted) return;
              attempt.current = null;
              setStep(undefined);
              setWorking(false);
              if (result === "success" || result === "missing_cli") refresh();
              else setError(result);
            },
          },
        },
      }),
    );
  }

  async function retry(action: "copy" | "open") {
    if (!step) return;
    if (action === "open") setStep({ ...step, browser: undefined });
    const ok = await step[action]().then(
      () => true,
      () => false,
    );
    setStep((current) => {
      if (current?.code !== step.code) return current;
      return action === "copy"
        ? { ...current, copied: ok }
        : { ...current, browser: ok ? "opened" : "failed" };
    });
  }

  const copy = zh ? "复制验证码" : "Copy code";
  const instruction =
    step?.copied === undefined
      ? zh
        ? "正在复制验证码，可手动选取下方内容。"
        : "Copying the code. You can also select it below."
      : step.copied
        ? zh
          ? "验证码已复制。请在 GitHub 粘贴验证码并确认授权。"
          : "Code copied. Paste it on GitHub and confirm."
        : zh
          ? "请复制下方验证码，在 GitHub 授权页粘贴并确认。"
          : "Copy the code below, then paste it on GitHub and confirm.";
  return (
    <div className="ide-empty ide-github-login" role="status">
      <Github size={24} aria-hidden />
      <strong>
        {working
          ? zh
            ? "等待 GitHub 授权"
            : "Waiting for GitHub"
          : zh
            ? "GitHub 拉取请求"
            : "GitHub pull requests"}
      </strong>
      {working ? (
        <>
          {step ? (
            <>
              <p>{instruction}</p>
              <div className="ide-device-code">
                <code>{step.code}</code>
                <button
                  disabled={step.copied === undefined}
                  aria-label={copy}
                  title={copy}
                  onClick={() => void retry("copy")}
                >
                  <Copy size={15} />
                </button>
              </div>
              {step.browser === "failed" && (
                <p>
                  {zh
                    ? "无法打开浏览器，请手动访问下方网址。"
                    : "Could not open your browser. Visit this address manually."}
                </p>
              )}
              {step.browser !== "opened" && <span className="ide-device-url">github.com/login/device</span>}
              {step.browser !== undefined && (
                <button onClick={() => void retry("open")}>
                  {step.browser === "opened"
                    ? zh
                      ? "重新打开授权页"
                      : "Reopen GitHub"
                    : zh
                      ? "打开授权页"
                      : "Open GitHub"}
                  <ArrowUpRight size={14} />
                </button>
              )}
            </>
          ) : (
            <p>{zh ? "正在获取一次性验证码…" : "Getting a one-time code…"}</p>
          )}
          <button className="ide-login-cancel" onClick={cancel}>
            {zh ? "取消授权" : "Cancel sign-in"}
          </button>
        </>
      ) : (
        <>
          {error === "invalid_challenge" && (
            <p>
              {zh
                ? "无法识别 GitHub 验证码，请重新登录。"
                : "Could not read the GitHub verification code. Please try again."}
            </p>
          )}
          {error === "timeout" && (
            <p>{zh ? "授权超时，请重新登录。" : "Sign-in timed out. Please try again."}</p>
          )}
          {error === "failed" && (
            <p>
              {zh
                ? "授权未完成，请检查网络后重试。"
                : "Sign-in did not finish. Check your connection and try again."}
            </p>
          )}
          <p>
            {zh
              ? "将复制验证码并打开浏览器。授权后自动刷新拉取请求。"
              : "We’ll copy a one-time code and open your browser. The list refreshes after sign-in."}
          </p>
          <button className="ide-login-start" onClick={signIn}>
            {zh ? "登录 GitHub" : "Sign in to GitHub"}
            <ArrowUpRight size={14} />
          </button>
          <button onClick={browse}>{zh ? "在 GitHub 中查看" : "View on GitHub"}</button>
        </>
      )}
    </div>
  );
}
