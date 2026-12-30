# QueryOne 桌面 IDE

在 Agent 里选择本机项目，点右上角的 **打开 IDE**。当前项目的对话默认展开，历史列表默认收起。顶栏可以切换本机项目、运行配置、终端和对话栏。

## 第一次跑通

1. 打开一个自己信任的项目和其中的源文件。点底部 **语言服务**，核对路径，选择 **信任项目并启用**。语言服务和运行配置都可能执行项目代码。撤销信任会结束该项目的语言服务、运行和调试任务。
2. 如果缺少工具，在同一窗口的 **安装本地工具** 中选择需要的项，也可以指定自己的语言服务可执行文件、启动参数，再点 **保存并重启**。
3. 以 Python 为例，准备好 Python 解释器，安装含 Pyright 的工具组和含 debugpy 的工具组。在测试项目中新建 `score.py`，输入以下三行。

```python
score = 41
score += 1
print(score)
```

4. 在第二行的行号左侧点一下，按 `F5`。停住后可检查变量 `score` 为 41。在 **监视** 中输入 `score + 1` 并回车。按 `F10` 后变量变为 42，再按 `F5` 运行至结束，在调试控制台查看输出。
5. 想让 Agent 解释这段代码时，选中代码按 `Ctrl+L`，在保留原草稿的同时添加文件名、位置、片段和相关诊断。确认内容后再发送。

## 本机工具

| 项目 | 代码分析 | 运行与测试 | 调试 |
| --- | --- | --- | --- |
| JavaScript、TypeScript | typescript-language-server、TypeScript、Prettier | Node.js、tsx、包管理器脚本或 `node --test` | JavaScript Debugger |
| Python | Pyright、Ruff | 项目虚拟环境或本机 Python、pytest | debugpy |
| Rust | rust-analyzer、rustfmt | rustc 或 Cargo，支持多二进制目标 | LLDB 的 `lldb-dap` |
| Go | gopls | Go 模块、`go test ./...` | Delve |
| C、C++ | clangd | Clang 单文件编译，CMake 工程可选构建和 CTest | `lldb-dap` |

- 编译器、运行时、SDK 和包管理器需要先在本机准备好。Pyright 随 Node.js 工具组安装，需要 Node.js 和 npm。Rust 组件通过 rustup 安装到当前工具链。C/C++ 依赖本机 LLVM。在 Windows 上还需要可用的系统头文件和链接器。
- 其他内置安装项下载到 QueryOne 的工具目录。**项目依赖** 里的安装、添加和移除会调用包管理器，可能执行安装脚本并修改清单、锁文件或当前 Python 环境。先核对项目路径、命令和虚拟环境。
- 工具根据当前文件所在目录向上查找项目清单。多包仓库可先打开子项目的源文件，再选运行配置。JS/TS 当前文件按 Node.js 脚本运行，网页和游戏工程请选项目自己的开发或构建脚本。单个 C/C++ 源文件使用 Clang，已有构建系统的工程可自定义执行命令和调试入口。
- **编辑运行配置** 支持按项目保存配置。可执行文件单独填，参数每行一个，工作目录填写项目内相对路径。`$FILE$` 表示当前文件，`$PROJECT_DIR$` 表示项目目录。例子是 `node` 配合两行参数 `--enable-source-maps` 和 `$FILE$`，调试器选 Node.js，调试入口填 `$FILE$`。配置会保存在此设备，请勿填写密钥。
- 运行、测试和调试前会保存当前项目中的修改，保存失败时取消启动。底部运行窗口显示输出和退出码，支持向运行中的进程提交一行输入。需要交互式 Shell 时使用顶栏终端。
- 调试时，空心断点表示调试器还未确认该位置，可悬停查看原因。进入其他源文件后，顶栏仍显示启动时的运行配置。调试结束后，点调试窗口的 **重新调试** 可从同一入口再次启动，无需切回入口文件。

## 常用操作（Windows）

| 操作 | 快捷键 |
| --- | --- |
| 搜索文件、符号和操作 | 连按两次 `Shift` |
| 转到文件、最近文件、项目视图 | `Ctrl+Shift+N`、`Ctrl+E`、`Alt+1` |
| 在项目树里新建、重命名、删除 | `Alt+Insert`、`F2`、`Delete` |
| 当前文件查找、替换、转到行列 | `Ctrl+F`、`Ctrl+R`、`Ctrl+G` |
| 源码中的下一个问题、上一个问题 | `F2`、`Shift+F2` |
| 确认补全、取消补全 | `Enter` 或 `Tab`、`Esc` |
| 撤销、重做 | `Ctrl+Z`、`Ctrl+Shift+Z` |
| 项目内查找、替换、保存全部 | `Ctrl+Shift+F`、`Ctrl+Shift+R`、`Ctrl+Shift+S` |
| 转到定义、查找引用、文件结构 | `F12` 或 `Ctrl+单击`、`Alt+F7`、`Ctrl+F12` |
| 快速修复、重命名符号、格式化 | `Alt+Enter`、`Shift+F6`、`Ctrl+Alt+L` |
| 运行、运行测试、停止 | `Shift+F10`、`Ctrl+Shift+F10`、`Ctrl+F2` |
| 切换断点、启动或继续调试 | `F9`、`F5` |
| 单步跳过、进入、跳出 | `F10`、`F11`、`Shift+F11` |
| 添加到 Agent、请求 AI 行内补全 | `Ctrl+L`、`Alt+\` |

语言服务支持的动作取决于实际服务器和项目配置。打开已配好类型信息的文件，输入对象名和点号可查看成员补全。悬停查看文档，输入左括号查看参数提示。点状态栏的 **问题** 跳到诊断位置。**保存时格式化** 默认关闭。

### 新建和定位

- 在项目树选中目标目录，点上方的 **+** 或按 `Alt+Insert`，选 **Python 文件**。输入名称，用上下方向键选择普通文件、单元测试或存根，按回车创建。单元测试包含一条标注为 TODO 的跳过用例，写好断言后请替换它。存根使用 `.pyi` 后缀。
- 在代码中按 `Ctrl+G`，也可以点状态栏中的行列号。输入 `23:4` 到第 23 行第 4 列，`+3` 向下三行，`50%` 到文件中部。行和列从 1 开始。
- 打开 `Cargo.toml`，在 `[profile.release]` 下另起一行输入 `s`，可以选择尚未配置的 `split-debuginfo`、`strip` 等字段。TOML、JSON 和 JSONC 的语法检查在本地执行，超过 524,288 个 UTF-16 代码单元的文件会跳过整篇检查。点击右上角的问题计数查看详情，或点击右侧彩色标记直接定位。

## 变更、恢复与模型使用

- 项目查找包括未保存内容，遵守忽略规则并跳过常见构建目录。原生文本读取上限为单文件 4 MiB，结果最多 2,000 项。结果不全时请缩小搜索范围。跨文件替换和重命名先显示预览，应用后可以在各文件内撤销，保存后写入磁盘。
- Agent 或其他程序在磁盘上修改已打开文件时，未改动的编辑器会加载新内容并展示差异。可以逐处接受或拒绝。拒绝后保存，才会把恢复的内容写回磁盘。未保存的编辑与磁盘冲突时，需明确选择 **保留我的修改** 或 **使用磁盘版本**。
- 项目分别记住已打开的标签、光标位置、断点、监视表达式与配置。恢复标签时从磁盘读取内容，退出应用前请保存草稿。
- 本地语言补全不调用 AI。按 `Alt+\` 才会请求模型，首次需选择已配置的补全模型。请求包括相对文件名和光标前后最多 6,000 和 2,000 个 UTF-16 代码单元，可能包含未保存代码。按 `Tab` 接受或 `Esc` 取消。双击 Shift 搜索 **补全模型** 可以更换。调用使用 QueryOne 的模型通道，计入调用记录，可能产生费用，不会加入当前对话。
- 点 **发送给 Agent 修复** 会发送诊断或失败命令及其输出摘要。若已有草稿，入口变为 **添加到 Agent**，仅插入引用。处理包含凭证的日志前请先检查输出。

## 代码与验证

```text
apps/
├─ remote-web/src/components/layout/ide/       编辑器与项目交互
│  ├─ project/                                文件同步、搜索、修改预览、信任
│  ├─ language/                               语言服务器、补全、诊断与重构
│  ├─ run/                                    运行配置、依赖与测试控制台
│  ├─ debug/                                  调试协议、断点、调用栈和变量
│  └─ agent/                                  代码引用、修复请求和行内建议
└─ desktop/
   ├─ src/features/remote/                    嵌入页通信与模型选择
   └─ src-tauri/src/workspace/ide.rs          桌面主窗口的原生命令入口
crates/ide/                                   文件、子进程、工具安装与协议传输
server/src/local_app/inline.rs                独立的补全请求与取消
```

在仓库根目录运行以下检查。

```sh
cargo test --locked -p queryone-ide
cargo test --locked -p cursor-server --lib local_app::inline
npm --prefix apps/remote-web run check
npm --prefix apps/desktop run check
```

完整桌面场景测试使用临时项目、本机 Rust 测试宿主和模拟 Agent 会话。需要上表中的运行时与工具、Playwright 及其 Chromium 和 WebKit 浏览器。PowerShell 示例将测试工具装入 `target` 目录。下载步骤需要网络。执行前先确保已分别安装两个前端的 npm 依赖，且 PATH 中可用 rust-analyzer、rustfmt、gopls 和 LLVM。

```powershell
$env:QUERYONE_IDE_HOME = Join-Path $PWD 'target/ide-runtime'
$env:QUERYONE_IDE_INSTALL_TEST = $env:QUERYONE_IDE_HOME
$env:NODE_PATH = Join-Path $PWD 'target/win-ui-tests/node_modules'
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $PWD 'target/win-ui-tests/browsers'
npm install --prefix target/win-ui-tests playwright@1.66.1
node target/win-ui-tests/node_modules/playwright/cli.js install chromium webkit
cargo test -p queryone-ide managed_tools_install -- --ignored
cargo test -p queryone-ide managed_debuggers_install -- --ignored
cargo test -p queryone-ide -- --include-ignored --skip browser_channel --skip managed_debuggers_install --skip managed_tools_install
npm --prefix apps/remote-web run test:ide
```
