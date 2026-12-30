//! Bilingual Chinese / English copy catalog for the QueryOne T3 Code Agent Web UI.

import { workspaceShortcut } from "./platform";

export type Locale = "zh" | "en";

const LOCALE_STORAGE_KEY = "cursor-byok-remote-locale";

export function detectLocale(): Locale {
  if (typeof window !== "undefined") {
    const param = new URLSearchParams(window.location.search).get("lang");
    if (param) {
      return /^zh/i.test(param) ? "zh" : "en";
    }
  }
  try {
    const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (saved === "zh" || saved === "en") return saved;
  } catch {
    // Ignore storage errors.
  }
  if (typeof navigator !== "undefined" && /^zh/i.test(navigator.language || "")) {
    return "zh";
  }
  return "en";
}

export function saveLocale(locale: Locale) {
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Ignore storage errors.
  }
}

export function getCopy(locale: Locale) {
  const zh = locale === "zh";
  return {
    zh,
    appTitle: "QueryOne Remote",
    searchPlaceholder: zh ? "搜索项目、对话或快捷操作…" : "Search projects, threads, or actions…",
    searchShort: zh ? "搜索" : "Search",
    newThread: zh ? "新建对话" : "New thread",
    addProject: zh ? "添加项目" : "Add project",
    startWithoutProject: zh ? "无项目直接开始" : "Start without a project",
    heroTitle: zh ? "今天想一起做什么？" : "What should we work on?",
    heroDesc: zh
      ? "添加一个项目目录开始对话，或直接开启临时会话。"
      : "Add a project to start your first thread, or start without one.",
    selectThreadTitle: zh ? "选择一个对话或新建线程" : "Select a thread or start a new one",
    selectThreadTouch: zh
      ? "轻点「搜索」查找对话，或打开左上角的侧边栏选择项目。"
      : "Tap Search to find a thread, or open the sidebar to choose a project.",
    selectThreadDesc: zh
      ? `从左侧工作区选择已有会话，或按 ${workspaceShortcut("K")} 快速跳转。`
      : `Pick a conversation from the sidebar or press ${workspaceShortcut("K")} to jump anywhere.`,
    draftSubtitle: zh ? "选择 Agent 与工作区设置后直接输入指令" : "Choose an agent and start typing below",
    allMachines: zh ? "所有电脑" : "All machines",
    toggleSidebar: zh ? "切换侧边栏" : "Toggle sidebar",
    settings: zh ? "设置" : "Settings",
    pinned: zh ? "置顶对话" : "Pinned",
    projects: zh ? "项目" : "Projects",
    untitled: zh ? "未命名对话" : "Untitled thread",
    noThreadsInProject: zh ? "暂无对话" : "No threads yet",
    newThreadInProject: zh ? "在此项目新建对话" : "New thread in project",
    pin: zh ? "置顶" : "Pin",
    unpin: zh ? "取消置顶" : "Unpin",
    groupBy: {
      label: zh ? "分组方式" : "Group by",
      project: zh ? "按项目" : "Project",
      status: zh ? "按状态" : "Status",
      date: zh ? "按时间" : "Recent",
    },
    status: {
      online: zh ? "已连接" : "Connected",
      connecting: zh ? "连接中…" : "Connecting…",
      slow: zh ? "响应较慢…" : "Slow connection…",
      offline: zh ? "离线重连中…" : "Reconnecting…",
      cursorOffline: zh ? "Cursor 未连接（本地 Agent 可用）" : "Cursor offline (local agents ready)",
      running: zh ? "运行中" : "Working",
      waiting: zh ? "待确认" : "Needs approval",
      idle: zh ? "空闲" : "Idle",
      done: zh ? "已完成" : "Done",
      failed: zh ? "出错" : "Failed",
    },
    composer: {
      placeholder: zh ? "输入消息、指令或问题…" : "Ask anything…",
      queuePlaceholder: zh ? "Agent 运行中，可继续补充指令…" : "Agent is working — send a follow-up…",
      sshHistory: zh ? "当前仅有历史记录，请在 Cursor 中打开原 SSH 会话，等待连接后再发送。" : "History only. Open the original SSH chat in Cursor and wait for it to connect before sending.",
      sshText: zh ? "向 Cursor SSH 会话发送文字…" : "Send text to Cursor SSH…",
      send: zh ? "发送" : "Send",
      stop: zh ? "停止生成" : "Stop",
      slash: zh ? "斜杠指令" : "Slash commands",
      sessionStatus: zh ? "会话状态" : "Session status",
      permissions: zh ? "审批权限" : "Permissions",
      terminal: zh ? "查看原终端" : "View original terminal",
      originalTerminal: zh ? "原终端" : "Terminal",
      workspace: zh ? "工作区" : "Workspace",
      close: zh ? "关闭" : "Close",
      tools: zh ? "MCP 工具" : "MCP tools",
      skills: zh ? "可用技能" : "Available skills",
      noCatalog: zh ? "当前 Agent 暂未提供清单" : "The agent has not provided a list yet",
      emptyCatalog: zh ? "暂无可用项" : "No items available",
      model: zh ? "模型" : "Model",
      mode: zh ? "模式" : "Mode",
      effort: zh ? "思考深度" : "Effort",
      context: zh ? "上下文" : "Context",
      worktree: zh ? "独立 Worktree" : "Worktree",
      worktreeBranch: zh ? "分支名（可选，自动生成）" : "Branch name (optional)",
      loadingMenu: zh ? "加载选项中…" : "Loading options…",
      noOptions: zh ? "暂无可选项" : "No options available",
      searchModels: zh ? "搜索模型…" : "Filter models…",
      agentDefault: zh ? "Agent 默认模型" : "Agent default",
      attachImages: zh ? "添加图片" : "Attach images",
      removeImage: zh ? "移除图片" : "Remove image",
      previewImage: zh ? "查看图片" : "View image",
      dropImages: zh ? "松开以添加图片" : "Drop images to attach",
      mentionFile: zh ? "引用项目文件 (@)" : "Mention project file (@)",
      searchingFiles: zh ? "搜索项目中…" : "Searching files…",
      noFilesFound: zh ? "未找到匹配文件" : "No matching files",
    },
    queue: {
      heading: (n: number) => (zh ? `排队中 (${n})` : `Queued (${n})`),
      paused: zh ? "队列已暂停" : "Queue paused",
      resume: zh ? "继续队列" : "Resume queue",
      edit: zh ? "编辑" : "Edit",
      save: zh ? "保存" : "Save",
      cancel: zh ? "取消" : "Cancel",
      moveUp: zh ? "上移" : "Move up",
      moveDown: zh ? "下移" : "Move down",
      remove: zh ? "移除" : "Remove",
      showMore: (n: number) => (zh ? `展开其余 ${n} 条` : `Show ${n} more`),
      showLess: zh ? "收起" : "Show less",
      imagesCount: (n: number) => (zh ? `${n} 张图片` : `${n} image${n > 1 ? "s" : ""}`),
    },
    find: {
      placeholder: zh ? "在当前对话中查找…" : "Find in thread…",
      noMatches: zh ? "无匹配" : "No matches",
      open: zh ? `会话内查找 (${workspaceShortcut("F")})` : `Find in thread (${workspaceShortcut("F")})`,
    },
    approval: {
      approve: zh ? "允许" : "Approve",
      approveAlways: zh ? "本会话始终允许" : "Always allow",
      reject: zh ? "拒绝" : "Decline",
      answer: zh ? "提交回答" : "Submit answer",
      skip: zh ? "跳过" : "Skip",
      freeform: zh ? "补充说明…" : "Add custom input…",
      more: (n: number) => (zh ? `还有 ${n} 项待处理请求` : `${n} more pending request${n > 1 ? "s" : ""}`),
      kinds: {
        command: zh ? "请求执行命令" : "wants to run a command",
        write: zh ? "请求修改文件" : "wants to edit a file",
        delete: zh ? "请求删除文件" : "wants to delete a file",
        read: zh ? "请求读取文件" : "wants to read a file",
        mcp: zh ? "请求调用 MCP 工具" : "wants to call an MCP tool",
        web_search: zh ? "请求搜索网页" : "wants to search the web",
        web_fetch: zh ? "请求抓取网页" : "wants to fetch a web page",
        plan: zh ? "请求确认执行计划" : "wants plan approval",
        switch_mode: zh ? "请求切换模式" : "wants to switch mode",
        questions: zh ? "需要你的确认" : "has a question for you",
        unknown: zh ? "请求你的确认" : "needs your approval",
      } as Record<string, string>,
    },
    timeline: {
      copy: zh ? "复制" : "Copy",
      copied: zh ? "已复制" : "Copied",
      thinking: zh ? "思考中…" : "Thinking…",
      thoughtBriefly: zh ? "短暂思考" : "Thought briefly",
      worked: (sec: number) => zh ? "本轮用时 " + sec + "s" : "Worked for " + sec + "s",
      failed: zh ? "执行失败" : "Failed",
      running: zh ? "运行中" : "Running",
      moreChanges: (count: number) => zh ? "另有 " + count + " 个文件未显示" : count + " more files omitted",
      expandDiff: zh ? "展开差异" : "Expand diff",
      collapseDiff: zh ? "收起差异" : "Collapse diff",
      openFile: zh ? "打开文件" : "Open file",
      tools: {
        mcp: "MCP",
        read: zh ? "读取文件" : "Read file",
        edit: zh ? "编辑文件" : "Edit file",
        remove: zh ? "删除文件" : "Delete file",
        list: zh ? "列出文件" : "List files",
        terminal: zh ? "终端" : "Terminal",
        search: zh ? "搜索" : "Search",
        web: zh ? "访问网页" : "Web",
        browser: zh ? "浏览器" : "Browser",
        agent: zh ? "子 Agent" : "Subagent",
        plan: zh ? "计划" : "Plan",
        question: zh ? "询问" : "Question",
        thinking: zh ? "思考" : "Thinking",
        image: zh ? "图片" : "Image",
        git: "Git",
        skill: zh ? "技能" : "Skill",
        diagnostics: zh ? "代码检查" : "Diagnostics",
        tool: zh ? "工具" : "Tool",
      },
      explored: (files: number, searches: number) => [
        files && (zh ? "读取 " + files + " 个文件" : "Read " + files + (files === 1 ? " file" : " files")),
        searches && (zh ? "搜索 " + searches + " 次" : searches + (searches === 1 ? " search" : " searches")),
      ].filter(Boolean).join(zh ? "，" : ", "),
      thought: (sec: number) => (zh ? `已思考 ${sec}s` : `Thought for ${sec}s`),
      working: (sec?: number) =>
        sec !== undefined
          ? zh
            ? `正在处理 · ${sec}s`
            : `Working for ${sec}s`
          : zh
            ? "正在处理…"
            : "Working…",
      stepsSummary: (count: number) => (zh ? `${count} 个执行步骤` : count === 1 ? "1 tool step" : `${count} tool steps`),
      previewFile: zh ? "预览文件" : "Preview file",
      latest: zh ? "回到底部" : "Jump to latest",
      loadingThread: zh ? "正在加载会话记录…" : "Loading conversation…",
      loadEarlier: (count: number) =>
        zh ? `加载更早的 ${count} 条记录` : `Load ${count} earlier messages`,
      todos: (done: number, total: number) => (zh ? `任务清单 (${done}/${total})` : `Tasks (${done}/${total})`),
      emptyConversation: zh ? "发送第一条消息开始这段对话" : "Send a message to start this conversation",
    },
    diff: {
      title: zh ? "变更与检查点" : "Changes & Checkpoints",
      changesTab: zh ? "文件变更" : "Changes",
      checkpointsTab: zh ? "检查点" : "Checkpoints",
      refresh: zh ? "刷新" : "Refresh",
      notRepo: zh ? "当前工作区不是 Git 仓库" : "Not a Git repository",
      clean: zh ? "工作区干净，暂无未提交改动" : "Working tree clean",
      allFiles: zh ? "全部变更" : "All changes",
      commitPlaceholder: zh ? "输入提交信息…" : "Commit message…",
      commit: zh ? "提交" : "Commit",
      commitPush: zh ? "提交并推送" : "Commit & Push",
      removeWorktree: zh ? "移除 Worktree" : "Remove worktree",
      truncated: zh ? "Diff 较长，已截断显示" : "Diff truncated for length",
      emptyDiff: zh ? "没有可展示的差异内容" : "No diff to display",
      committed: (hash: string) => (zh ? `已提交 ${hash}` : `Committed ${hash}`),
      pushFailed: (hash: string) => (zh ? `已在本地提交 ${hash}，推送失败。请检查远端后重新推送。` : `Committed ${hash} locally. Push failed. Check the remote and retry the push.`),
      committedPushed: (hash: string) => (zh ? `已提交并推送 ${hash}` : `Committed & pushed ${hash}`),
      worktreeRemoved: zh ? "已移除 Worktree" : "Worktree removed",
    },
    checkpoints: {
      empty: zh ? "暂无检查点记录" : "No checkpoints recorded yet",
      turn: (seq: number) => (zh ? `第 ${seq} 轮` : `Turn #${seq}`),
      inProgress: zh ? "进行中…" : "In progress…",
      noChanges: zh ? "无文件变更" : "No file changes",
      stats: (files: number, add: number, del: number) =>
        zh ? `${files} 文件 · +${add} -${del}` : `${files} files · +${add} -${del}`,
      viewDiff: zh ? "查看差异" : "View diff",
      revert: zh ? "回滚" : "Revert",
      confirmTitle: (seq: number) => (zh ? `回滚第 ${seq} 轮检查点` : `Revert turn #${seq}`),
      confirmNote: zh
        ? "将文件和对话恢复到本轮开始前或结束后。继续发送时会在新会话中接续保留的对话。"
        : "Restore files and conversation to before or after this turn. Your next message starts a new session with the retained conversation.",
      revertBefore: zh ? "恢复到本轮开始前" : "Restore before turn",
      revertAndEdit: zh ? "恢复并重新编辑提示词" : "Restore & edit prompt",
      revertAfter: zh ? "恢复到本轮结束后" : "Restore after turn",
      reverted: (seq: number) => (zh ? `已回滚至第 ${seq} 轮之前` : `Reverted to before turn #${seq}`),
      restoredAfter: (seq: number) => (zh ? `已恢复至第 ${seq} 轮之后` : `Restored to after turn #${seq}`),
    },
    handoff: {
      title: zh ? "切换 Agent 接力" : "Handoff to another agent",
      desc: zh
        ? "将当前对话上下文整理并移交给另一个 Agent 继续执行。"
        : "Summarize current context and hand off this thread to another agent.",
      notePlaceholder: zh ? "可选：给下一位 Agent 的补充说明…" : "Optional note for the next agent…",
      runNow: zh ? "立即接力执行" : "Handoff & run",
      prepareDraft: zh ? "仅生成草稿" : "Prepare draft",
      noTargets: zh ? "当前工作区没有其他可用 Agent" : "No other agents available",
      started: (agent: string) => (zh ? `已交由 ${agent} 接力执行` : `Handed off to ${agent}`),
      prepared: (agent: string) => (zh ? `已为 ${agent} 准备接力草稿` : `Draft prepared for ${agent}`),
    },
    addProjectDialog: {
      title: zh ? "添加项目目录" : "Add project directory",
      desc: zh ? "浏览已连接电脑上的文件夹，或输入绝对路径。" : "Browse folders on the connected computer or enter an absolute path.",
      drive: zh ? "磁盘" : "Drive",
      home: zh ? "主目录" : "Home folder",
      parent: zh ? "上一级" : "Parent folder",
      path: zh ? "目录路径" : "Folder path",
      go: zh ? "前往" : "Go",
      empty: zh ? "没有子文件夹" : "No subfolders",
      more: zh ? "加载更多文件夹" : "Load more folders",
      unavailable: zh ? "无法列出子文件夹，请检查路径和访问权限。" : "Cannot list folders. Check the path and permissions.",
      placeholder: zh ? "/Users/you/projects/my-app" : "/Users/you/projects/my-app",
      submit: zh ? "添加项目" : "Add project",
      cancel: zh ? "取消" : "Cancel",
      added: zh ? "已添加项目" : "Project added",
    },
    settingsDialog: {
      title: zh ? "工作区设置" : "Workspace Settings",
      appearance: zh ? "外观主题" : "Appearance",
      themeAuto: zh ? "跟随系统" : "System",
      themeLight: zh ? "静谧浅色" : "Light",
      themeDark: zh ? "纯碳深色" : "Dark",
      language: zh ? "界面语言" : "Language",
      connection: zh ? "连接状态" : "Connection",
      computer: zh ? "当前主机" : "Computer",
      unpair: zh ? "取消配对" : "Unpair device",
      reconnect: zh ? "重新连接" : "Reconnect",
    },
    gate: {
      connecting: zh ? "正在安全连接你的电脑…" : "Connecting securely to your computer…",
      waitingTitle: zh ? "等待电脑批准访问" : "Waiting for desktop approval",
      waitingHint: zh
        ? "请在电脑的「手机遥控」页面核对下方验证码并点击批准。"
        : "Verify the code below in Remote Control on your computer and click Approve.",
      denied: zh ? "访问请求已被电脑拒绝。" : "Access request was denied on the computer.",
      limited: zh ? "请求过于频繁，请稍后再试。" : "Too many approval requests. Please try again shortly.",
      expired: zh ? "配对链接或验证码已失效，请重新发起连接。" : "Pairing link or verification code expired. Try again.",
      relayUnsupported: zh
        ? "无法访问该中继的移动端接口（/mobile/m/）。请先将中继服务端（remote-relay）升级部署到最新版本，并确认电脑在线。"
        : "This relay does not expose the mobile endpoint (/mobile/m/) yet, or is unreachable. Deploy the updated remote-relay server and keep the computer online.",
      unpaired: zh ? "当前浏览器尚未配对，请从远程控制台或桌面端链接打开。" : "This browser is not paired. Open from the relay dashboard or pairing link.",
      retry: zh ? "重新连接" : "Retry connection",
      cancelRequest: zh ? "取消申请" : "Cancel request",
      backDashboard: zh ? "返回设备列表" : "Back to dashboard",
    },
    agents: {
      cursor: "Grok Build",
      claude_code: "Claude Code",
      codex: "Codex",
      antigravity: "Antigravity",
      opencode: "OpenCode",
    } as Record<string, string>,
    modes: {
      agent: "Agent",
      plan: "Plan",
      ask: "Ask",
      debug: "Debug",
      multitask: "Multitask",
      "on-request": zh ? "按需确认" : "On-request",
      never: zh ? "自动执行" : "Auto-approve",
      auto: zh ? "自动" : "Auto",
      default: zh ? "默认" : "Default",
    } as Record<string, string>,
    moreReasoning: zh ? "更多思考…" : "More reasoning…",
    advancedReasoning: zh ? "高级思考" : "Advanced reasoning",
    reasoningCost: zh ? "消耗额度更快" : "Consumes usage limits faster",
    reasoningDefault: zh ? "默认" : "Default",
    efforts: {
      none: zh ? "关闭" : "None",
      minimal: zh ? "极低" : "Minimal",
      persistent: zh ? "持续" : "Persistent",
      ultra: zh ? "超强" : "Ultra",
      low: zh ? "低" : "Low",
      medium: zh ? "中" : "Medium",
      high: zh ? "高" : "High",
      xhigh: zh ? "极高" : "Extra high",
      max: zh ? "最高" : "Max",
    } as Record<string, string>,
    refused: {
      invalid_project: zh ? "目录不存在或无法访问" : "Directory not found or inaccessible",
      offline: zh ? "连接已断开，请稍后重试" : "Disconnected — please retry",
      image_invalid: zh ? "无法读取图片，请检查文件后重试" : "Could not read the image. Check the file and try again.",
      image_busy: zh ? "图片处理繁忙，请稍后重试" : "Image processing is busy. Please retry shortly.",
      image_too_large: zh ? "每条消息最多 4 张图片，压缩后合计不超过 4 MiB" : "Attach up to 4 images, up to 4 MiB in total after compression.",
      image_unsupported: zh ? "当前会话不支持发送图片" : "This conversation does not support image uploads.",
      gone: zh ? "该请求已在其他位置处理或失效" : "Request already handled or expired",
      interrupt_unavailable: zh ? "无法中断原 Codex 会话，请在原窗口停止当前任务。" : "Could not interrupt the original Codex session. Stop this task in its original window.",
      no_model: zh ? "当前没有可用模型" : "No model available",
      read_only: zh ? "当前会话为只读，无法发送" : "Session is read-only",
      checkpoint_unsupported: zh ? "无法验证此检查点的对话记录，未执行回滚" : "Could not verify the conversation at this checkpoint. Nothing was reverted.",
      checkpoint_busy: zh ? "请等当前对话和排队的消息处理完毕后再回滚" : "Wait for the current turn and queued messages to finish before reverting.",
      failed: zh ? "操作执行失败" : "Operation failed",
    } as Record<string, string>,
    mobile: {
      subtitle: zh ? "连接你的私有中继与电脑工作区" : "Connect to your self-hosted relay & computers",
      relayUrl: zh ? "中继服务器地址" : "Relay server URL",
      email: zh ? "QueryOne 邮箱" : "QueryOne email",
      password: zh ? "密码" : "Password",
      totpCode: zh ? "6 位两步验证码" : "6-digit 2FA code",
      signIn: zh ? "登录账号" : "Sign in",
      verify: zh ? "验证登录" : "Verify",
      scanQr: zh ? "扫码连接电脑" : "Scan pairing QR",
      pasteLink: zh ? "或粘贴电脑配对链接" : "Or paste pairing link",
      connectLink: zh ? "立即连接" : "Connect",
      invalidRelay: zh ? "请输入有效的 HTTPS 中继地址（本机调试可用 http://127.0.0.1）" : "Enter a valid HTTPS relay URL",
      invalidQr: zh ? "未识别到有效的 QueryOne 配对链接" : "Unrecognized QueryOne pairing link",
      machines: zh ? "我的电脑" : "My computers",
      directMachines: zh ? "已扫码直连" : "QR-paired computers",
      noMachines: zh ? "还没有绑定电脑" : "No linked computers",
      noMachinesHint: zh ? "在电脑端打开 QueryOne「手机遥控」登录同一账号，或直接扫码配对。" : "Sign into Remote Control on your computer or scan a pairing QR code.",
      hostRequests: zh ? "待批准电脑绑定" : "Computer link requests",
      approveHost: zh ? "允许绑定" : "Approve",
      rejectHost: zh ? "拒绝" : "Reject",
      matchCodeHint: zh ? "核对电脑端显示的 8 位匹配码一致后再批准" : "Approve only if the 8-character code matches your computer",
      online: zh ? "在线" : "Online",
      offline: zh ? "离线" : "Offline",
      pushSettings: zh ? "通知与实况提醒" : "Notifications & Live Updates",
      liveUpdates: zh ? "实况状态条 / 灵动岛" : "Live status card / Dynamic Island",
      liveUpdatesDesc: zh ? "在通知栏与锁屏实时显示运行中与待审批 Agent" : "Show active and waiting agents on lock screen & status bar",
      openLiveUpdateSettings: zh ? "打开 Android 16 实况胶囊设置" : "Open Android 16 Live Update settings",
      alerts: zh ? "任务与审批锁屏提醒" : "Approval & completion alerts",
      onlyWhenNeeded: zh ? "仅在需要处理时提醒" : "Only alert when attention is needed",
      hideTitles: zh ? "锁屏隐藏会话与项目标题（隐私模式）" : "Hide thread & project titles on lock screen",
      keepAlive: zh ? "无 Google 服务轻量保活（SSE 后台通道）" : "No-GMS background keep-alive (SSE)",
      keepAliveDesc: zh ? "国内无 FCM 手机开启后可在后台持续推送实况条与审批通知" : "Use a lightweight relay SSE foreground service when FCM is unavailable",
      signedInDevices: zh ? "已登录设备" : "Signed-in devices",
      signOut: zh ? "退出账号" : "Sign out",
      removeDevice: zh ? "退出" : "Remove",
      moreActions: zh ? "更多操作" : "More actions",
      switchComputer: zh ? "切换电脑" : "Switch computer",
    },
    inbox: {
      label: zh ? "待确认" : "Needs input",
      count: (n: number) =>
        zh ? `${n} 个会话等待确认` : n === 1 ? "1 thread awaiting input" : `${n} threads awaiting input`,
      jump: zh ? "跳转" : "Open",
      current: zh ? "当前" : "Here",
    },
    sideChat: {
      title: zh ? "侧边问答" : "Side Q&A",
      subtitle: zh ? "不污染主对话上下文的快速提问" : "Quick Q&A without polluting the main thread",
      selectionLabel: zh ? "引用片段" : "Selected context",
      selectionPlaceholder: zh ? "粘贴或选中代码片段（可选）…" : "Paste or select code/text (optional)…",
      useSelection: zh ? "抓取选中" : "Use selection",
      clearSelection: zh ? "清除" : "Clear",
      questionPlaceholder: zh ? "针对当前会话或代码快速提问…" : "Ask a quick question about this thread or snippet…",
      send: zh ? "提问" : "Ask",
      asking: zh ? "思考中…" : "Thinking…",
      clearHistory: zh ? "清空" : "Clear",
      empty: zh
        ? "在此快速提问不会写入主对话历史或破坏上下文前缀缓存。"
        : "Questions asked here stay isolated and never mutate main chat history or prefix cache.",
      noSession: zh ? "请先打开一个会话再发起侧边问答。" : "Open an active session to use Side Q&A.",
      close: zh ? "关闭侧边问答" : "Close Side Q&A",
    },
    workbench: {
      fork: zh ? "分支" : "Fork",
      forkTitle: zh ? "分支当前会话" : "Fork session",
      forked: zh ? "已创建会话分支" : "Session forked",
      worktree: "Worktree",
      worktrees: zh ? "Git Worktree 管理" : "Git Worktrees",
      worktreeCreate: zh ? "新建 Worktree" : "Create worktree",
      worktreeBranchPlaceholder: zh ? "新分支名（例如 feat/ui）" : "Branch name (e.g. feat/ui)",
      worktreePathPlaceholder: zh ? "目标路径（可选，自动分配）" : "Path (optional, auto-assigned)",
      worktreeEmpty: zh ? "当前仓库暂无 Worktree 列表" : "No worktrees found",
      worktreeMain: zh ? "主工作区" : "Main",
      worktreeRemove: zh ? "移除" : "Remove",
      worktreeCreated: (branch: string) => (zh ? `已创建 Worktree (${branch})` : `Created worktree (${branch})`),
      worktreeRefresh: zh ? "刷新" : "Refresh",
      worktreeStartThread: zh ? "新建对话" : "New thread",
      loading: zh ? "加载中…" : "Loading…",
    },
    artifacts: {
      tab: zh ? "预览" : "Artifacts",
      title: zh ? "成果预览" : "Artifacts",
      emptyTitle: zh ? "当前对话暂无可预览成果" : "No previewable artifacts yet",
      emptyDesc: zh
        ? "当 Agent 输出 HTML、SVG、Markdown 或代码块时，会自动提取到这里供实时预览与评审。"
        : "HTML, SVG, Markdown, and code blocks from this thread appear here for live preview and review.",
      previewMode: zh ? "预览" : "Preview",
      sourceMode: zh ? "源码" : "Source",
      copy: zh ? "复制" : "Copy",
      copied: zh ? "已复制" : "Copied",
      count: (n: number) => (zh ? `${n} 项成果` : n === 1 ? "1 artifact" : `${n} artifacts`),
      feedbackPlaceholder: zh ? "针对该成果输入评审意见并发送给 Agent…" : "Send review notes about this artifact to the agent…",
      sendFeedback: zh ? "发送反馈" : "Send notes",
      feedbackSent: zh ? "已将评审意见发送给 Agent" : "Review notes sent to agent",
      kinds: {
        html: "HTML",
        svg: "SVG",
        markdown: "Markdown",
        code: zh ? "代码" : "Code",
      } as Record<string, string>,
    },
  };
}

export type Copy = ReturnType<typeof getCopy>;
