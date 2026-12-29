//! Opens Codeup merge requests or filters GitHub pull requests for the selected project.
import { useCallback, useEffect, useState } from "react";
import { ChevronDown, Filter, GitMerge, GitPullRequest, Plus, RefreshCw, Search, X } from "lucide-react";
import type { CommandReply } from "~/lib/protocol";
import { useWorkspaceApi } from "~/transport/store";
import { GitHubLogin } from "./GitHubLogin";
import { ToolButton, ToolHeader } from "./ToolHeader";

type Reply = Extract<CommandReply, { type: "git_pull_requests" }>;

function FilterBy({
  label,
  value,
  options,
  set,
}: {
  label: string;
  value: string;
  options: string[][];
  set: (next: string) => void;
}) {
  return (
    <label className="ide-pr-filter">
      <span className="truncate">{options.find(([key]) => key === value)?.[1] || label}</span>
      <ChevronDown size={12} />
      <select aria-label={label} value={value} onChange={(e) => set(e.target.value)}>
        {options.map(([key, text]) => (
          <option value={key} key={key}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

export function PullRequests({
  name,
  zh,
  hide,
  native,
}: {
  name: string;
  zh: boolean;
  hide: () => void;
  native: boolean;
}) {
  const [reply, setReply] = useState<Reply>();
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((r) => r + 1), []);
  const [state, setState] = useState("open");
  const [query, setQuery] = useState("");
  const [author, setAuthor] = useState("");
  const [label, setLabel] = useState("");
  const [review, setReview] = useState("");
  const [authorizing, setAuthorizing] = useState(false);
  const workspace = useWorkspaceApi();
  useEffect(() => {
    if (!native || authorizing) return;
    return workspace.subscribe((next, previous) => {
      if (next.online && !previous.online) refresh();
    });
  }, [native, authorizing, workspace, refresh]);
  useEffect(() => {
    if (!native) return;
    let live = true;
    setReply(undefined);
    void workspace
      .getState()
      .sendCommand({ type: "git_pull_requests", state })
      .then((result) => {
        if (live)
          setReply(
            result.type === "git_pull_requests" ? result : { type: "git_pull_requests", problem: "failed" },
          );
      });
    return () => {
      live = false;
    };
  }, [native, state, revision, workspace]);

  const items = reply?.items ?? [];
  const needle = query.trim().toLowerCase();
  const results = items.filter(
    (item) =>
      (!author || item.author === author) &&
      (!label || item.labels.includes(label)) &&
      (!review || item.review === review) &&
      [item.title, item.author, "#" + item.number, ...item.labels].some((field) =>
        field.toLowerCase().includes(needle),
      ),
  );
  const messages = {
    no_remote: zh ? "当前项目未配置 Git 远端" : "No Git remote configured for this project",
    unsupported_remote: zh
      ? "当前远端暂不支持，支持 GitHub 和阿里云 Codeup"
      : "This remote is unsupported. Connect GitHub or Alibaba Cloud Codeup.",
    missing_cli: zh ? "安装 GitHub CLI 后可查看拉取请求" : "Install GitHub CLI to view pull requests",
    failed: zh
      ? "无法获取拉取请求，请检查网络或仓库权限"
      : "Could not load pull requests. Check your connection and repository access.",
  };
  const unique = (values: string[]) => [...new Set(values.filter(Boolean))].sort().map((v) => [v, v]);
  function clear() {
    setQuery("");
    setAuthor("");
    setLabel("");
    setReview("");
  }
  const codeup = reply?.provider === "codeup";
  function openLink(url: string) {
    window.dispatchEvent(new CustomEvent("workspace-link", { detail: { url } }));
  }
  function browse(suffix: string) {
    if (!reply?.repo) return;
    const url = (codeup ? "https://codeup.aliyun.com/" : "https://github.com/") + reply.repo + suffix;
    openLink(url);
  }
  const header = (
    <ToolHeader title={<span className="ide-pr-title">{name}</span>} zh={zh} hide={hide}>
      <ToolButton
        icon={Plus}
        title={
          codeup ? (zh ? "新建合并请求" : "New merge request") : zh ? "新建拉取请求" : "New pull request"
        }
        disabled={!reply?.repo}
        run={() => browse(codeup ? "/merge_requests/new" : "/compare")}
      />
      <ToolButton
        icon={RefreshCw}
        title={zh ? "刷新拉取请求" : "Refresh pull requests"}
        disabled={!reply || authorizing}
        run={refresh}
      />
    </ToolHeader>
  );
  if (codeup) {
    return (
      <>
        {header}
        <div className="ide-empty ide-codeup">
          <GitPullRequest size={22} />
          <strong>{zh ? "阿里云 Codeup" : "Alibaba Cloud Codeup"}</strong>
          <button onClick={() => browse("")} title={reply.repo}>
            {reply.repo}
          </button>
          <button className="ide-open-requests" onClick={() => browse("/merge_requests")}>
            {zh ? "查看合并请求" : "View merge requests"}
          </button>
        </div>
      </>
    );
  }
  if (reply?.problem === "login") {
    return (
      <>
        {header}
        <GitHubLogin
          zh={zh}
          refresh={refresh}
          browse={() => browse("/pulls")}
          working={authorizing}
          setWorking={setAuthorizing}
        />
      </>
    );
  }
  if (!native || !reply || reply.problem) {
    const status = !native
      ? zh
        ? "请在桌面端查看拉取请求"
        : "Open the desktop app to view pull requests"
      : reply?.problem
        ? messages[reply.problem]
        : zh
          ? "正在加载拉取请求…"
          : "Loading pull requests…";
    return (
      <>
        {header}
        <div className="ide-empty" role="status">
          {status}
          {reply?.problem === "missing_cli" && (
            <button onClick={() => openLink("https://cli.github.com/")}>
              {zh ? "下载 GitHub CLI" : "Download GitHub CLI"}
            </button>
          )}
          {reply?.problem && <button onClick={refresh}>{zh ? "重试" : "Retry"}</button>}
          {reply?.repo && (
            <button onClick={() => browse("/pulls")}>{zh ? "在 GitHub 中查看" : "View on GitHub"}</button>
          )}
        </div>
      </>
    );
  }
  return (
    <>
      {header}
      <label className="ide-pr-search">
        <Search size={15} />
        <input
          autoFocus
          type="search"
          aria-label={zh ? "搜索拉取请求" : "Search pull requests"}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query && (
          <button aria-label={zh ? "清除搜索" : "Clear search"} onClick={() => setQuery("")}>
            <X size={14} />
          </button>
        )}
      </label>
      <div className="ide-pr-filters">
        <Filter size={14} />
        <FilterBy
          label={zh ? "状态" : "State"}
          value={state}
          set={(value) => {
            clear();
            setState(value);
          }}
          options={[
            ["open", zh ? "开放" : "Open"],
            ["closed", zh ? "已关闭" : "Closed"],
            ["merged", zh ? "已合并" : "Merged"],
            ["all", zh ? "全部" : "All"],
          ]}
        />
        <FilterBy
          label={zh ? "作者" : "Author"}
          value={author}
          set={setAuthor}
          options={[["", zh ? "作者" : "Author"], ...unique(items.map((item) => item.author))]}
        />
        <FilterBy
          label={zh ? "标签" : "Label"}
          value={label}
          set={setLabel}
          options={[["", zh ? "标签" : "Label"], ...unique(items.flatMap((item) => item.labels))]}
        />
        <FilterBy
          label={zh ? "审查" : "Review"}
          value={review}
          set={setReview}
          options={[
            ["", zh ? "审查" : "Review"],
            ["APPROVED", zh ? "已批准" : "Approved"],
            ["CHANGES_REQUESTED", zh ? "请求更改" : "Changes requested"],
            ["REVIEW_REQUIRED", zh ? "需要审查" : "Review required"],
          ]}
        />
      </div>
      {!results.length ? (
        <div className="ide-empty" role="status">
          {zh ? "没有与筛选器匹配的拉取请求。" : "No pull requests match the filters."}
          <button
            onClick={() => {
              clear();
              setState("all");
            }}
          >
            {zh ? "清除筛选器" : "Clear filters"}
          </button>
          {reply.repo && (
            <button onClick={() => browse("/pulls")}>{zh ? "在 GitHub 中查看" : "View on GitHub"}</button>
          )}
        </div>
      ) : (
        <div className="ide-pr-results">
          {results.map((item) => {
            const Icon = item.state === "MERGED" ? GitMerge : GitPullRequest;
            return (
              <button key={item.number} onClick={() => browse("/pull/" + item.number)}>
                <Icon size={16} data-state={item.draft ? "DRAFT" : item.state} />
                <span className="min-w-0">
                  <span className="block truncate">{item.title}</span>
                  <small className="block truncate">
                    #{item.number} · {item.author}
                    {item.labels.map((v) => " · " + v)}
                  </small>
                </span>
              </button>
            );
          })}
          {items.length >= 100 && (
            <button onClick={() => browse("/pulls")}>
              {zh ? "在 GitHub 中查看全部" : "See all on GitHub"}
            </button>
          )}
        </div>
      )}
    </>
  );
}
