# QueryOne 原生界面评估

## 当前运行路径

```text
apps/
├── desktop/src/features/remote/AgentPage.tsx   桌面窗口与 Agent 页之间的系统能力桥接
├── remote-web/src/
│   ├── transport/store.ts                       每个工作区独立管理连接、草稿和会话缓存
│   ├── components/layout/SideWorkspace.tsx      同一文档内的侧边聊天
│   ├── components/chat/MessagesTimeline.tsx     按视口挂载消息，测量可变高度
│   └── lib/timelineCache.ts                     复用未变化轮次的分组
├── gpui/src/
│   ├── main.rs                                  独立桌面评估窗口和虚拟列表
│   ├── session.rs                               当前会话、待确认输入和增量消息
│   └── socket.rs                                后台线程连接已有本机服务
└── mobile/
    ├── ios/App/App/WorkspaceSearch.swift        SwiftUI 搜索列表
    └── android/native/                          Compose 搜索列表
server/src/remote/
├── web.rs                                       验证搜索请求对应当前会话
└── transcript.rs                                在 Rust 中匹配正文、工具命令和输出
```

```text
主聊天、侧边聊天、GPUI 窗口
    │ 各自独立的 WebSocket
    ▼
Rust 服务 → 当前项目和 Agent → 会话历史
    │
    ├─ chat(from, rows) → 保留前缀、替换变化的尾部 → 列表视口
    └─ found(session, query, keys) → 校验会话与查询 → 定位消息组
```

桌面主程序仍用一个 iframe 承载 Agent 页面。侧边聊天与主聊天共用组件和文档，各自保留独立连接。手机端的项目搜索面板接收打开时的列表快照，选择后按原始索引找回稳定 ID，再从最新列表确认目标仍然存在。三端通过服务协议共享 Rust 逻辑，手机端没有嵌入本地 Rust 库。

## GPUI 验证

启动现有 Mac 客户端后，从仓库根目录运行以下命令。

```sh
cargo run --manifest-path apps/gpui/Cargo.toml
cargo test --manifest-path apps/gpui/Cargo.toml
cargo test --manifest-path apps/gpui/Cargo.toml reads_a_real_conversation -- --ignored
```

最后一项读取本机已有会话，需要本机服务监听 127.0.0.1 的 54071 端口且存在非空对话。测试不会发送提示词。手动点击窗口中的发送按钮会调用真实 Agent。断开连接时保留内存草稿，重连后重新订阅当前会话，不自动重发未确认的请求。

GPUI 当前适合验证项目选择、长列表、文本输入和流式更新。IDE、图片、审批、完整 Markdown 和设置仍使用主客户端。评估替换前应在同一台设备上比较相同会话的首屏时间、滚动帧时间和内存占用。
