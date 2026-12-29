//! Runs the native GPUI workspace without an HTML renderer.
mod message;
mod session;
use gpui::prelude::FluentBuilder;
fn selection_file() -> std::path::PathBuf {
    std::path::PathBuf::from(std::env::var_os("HOME").unwrap_or_default())
        .join("Library/Application Support/QueryOne GPUI/selection")
}
fn action(id: &'static str, label: &'static str) -> Stateful<Div> {
    div()
        .id(id)
        .cursor_pointer()
        .rounded_md()
        .px_2()
        .py_1()
        .text_color(rgb(0x345785))
        .hover(|s| s.bg(rgb(0xe6eaf1)))
        .child(label)
}
mod socket;
use gpui::*;
use gpui_component::{
    Root,
    input::{Input, InputState},
};
use serde_json::Value;
use session::Session;
use std::sync::mpsc::Sender;

const AGENTS: [(&str, &str); 5] = [
    ("claude_code", "Claude Code"),
    ("codex", "Codex"),
    ("cursor", "Cursor"),
    ("antigravity", "Antigravity"),
    ("opencode", "OpenCode"),
];

struct Workspace {
    state: Session,
    tx: Sender<Value>,
    input: Entity<InputState>,
    search: Entity<InputState>,
    list: ListState,
    title: String,
    project: String,
    agent: usize,
    hidden: bool,
}
impl Workspace {
    fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let (tx, events) = socket::connect();
        let input = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder("输入消息，⌘ Enter 发送")
                .auto_grow(1, 6)
        });
        let search = cx.new(|cx| InputState::new(window, cx).placeholder("搜索项目和对话"));
        cx.observe(&search, |_, _, cx| cx.notify()).detach();
        cx.spawn_in(window, async move |view, cx| {
            while let Ok(msg) = events.recv().await {
                if cx
                    .update(|window, cx| {
                        view.update(cx, |ui, cx| {
                            let old = ui.state.rows.len();
                            let first = !ui.state.online && msg["type"] == "overview";
                            let accepted = msg["type"] == "done" && ui.state.pending.is_some();
                            let from = msg["from"].as_u64().unwrap_or(0) as usize;
                            let rows = msg["rows"].is_array();
                            ui.state.receive(msg);
                            if first && ui.state.id.is_empty() {
                                let last =
                                    std::fs::read_to_string(selection_file()).unwrap_or_default();
                                if let Some((path, id, title)) = ui.state.resume(&last) {
                                    ui.open(path, Some(id), title, window, cx);
                                }
                            } else if first && !ui.state.id.is_empty() {
                                let cmd = if let Some(d) = &ui.state.draft {
                                    serde_json::json!({"draft":d})
                                } else {
                                    serde_json::json!({"attach":ui.state.id})
                                };
                                let _ = ui.tx.send(cmd);
                            }
                            if accepted {
                                ui.input.update(cx, |i, cx| i.set_value("", window, cx));
                            }
                            let len = ui.state.rows.len();
                            if rows || len != old {
                                let start = from.min(old).min(len);
                                ui.list.splice(start..old, len - start);
                            }
                            cx.notify();
                        })
                    })
                    .is_err()
                {
                    break;
                }
            }
        })
        .detach();
        Self {
            state: Session::default(),
            tx,
            input,
            search,
            list: ListState::new(0, ListAlignment::Bottom, px(450.)),
            title: "选择一个对话".into(),
            project: String::new(),
            agent: 1,
            hidden: false,
        }
    }
    fn send(&mut self, cx: &mut Context<Self>) {
        let text = self.input.read(cx).value();
        if let Some(cmd) = self.state.send(&text) {
            let _ = self.tx.send(cmd);
            cx.notify();
        }
    }
    fn folder(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let paths = cx.prompt_for_paths(PathPromptOptions {
            files: false,
            directories: true,
            multiple: false,
            prompt: None,
        });
        cx.spawn_in(w, async move |ui, cx| {
            if let Ok(Ok(Some(paths))) = paths.await
                && let Some(path) = paths.first().and_then(|p| p.to_str())
            {
                let _ = cx.update(|w, cx| {
                    ui.update(cx, |ui, cx| {
                        ui.open(path.to_owned(), None, "新建对话".into(), w, cx)
                    })
                });
            }
        })
        .detach();
    }
    fn open(
        &mut self,
        path: String,
        id: Option<String>,
        label: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.state.available() {
            return;
        }
        self.state.drafts.insert(
            self.state.id.clone(),
            self.input.read(cx).value().to_string(),
        );
        self.project = path;
        self.title = label;
        let cmd = match id {
            Some(id) => {
                let file = selection_file();
                if let Some(dir) = file.parent() {
                    let _ = std::fs::create_dir_all(dir);
                }
                let _ = std::fs::write(file, &id);
                self.state.select(&id)
            }
            None => self.state.start(&self.project, AGENTS[self.agent].0),
        };
        let value = self
            .state
            .drafts
            .get(&self.state.id)
            .cloned()
            .unwrap_or_default();
        self.input
            .update(cx, |i, cx| i.set_value(value, window, cx));
        self.list.reset(0);
        let _ = self.tx.send(cmd);
        cx.notify();
    }
}
impl Render for Workspace {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let filter = self.search.read(cx).value().to_lowercase();
        let mut side = div().id("projects").flex_1().overflow_y_scroll().p_2();
        let mut index = 0usize;
        for project in &self.state.projects {
            let path = project["id"].as_str().unwrap_or_default().to_owned();
            let name = project["title"]
                .as_str()
                .unwrap_or_else(|| path.rsplit('/').next().unwrap_or(""))
                .to_owned();
            let all = name.to_lowercase().contains(&filter);
            let chats = project["chats"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|chat| {
                    all || chat["label"]
                        .as_str()
                        .unwrap_or("")
                        .to_lowercase()
                        .contains(&filter)
                })
                .collect::<Vec<_>>();
            if !all && chats.is_empty() {
                continue;
            }
            let root = path.clone();
            side = side.child(
                div()
                    .id(("project", index))
                    .flex()
                    .justify_between()
                    .mt_3()
                    .p_2()
                    .rounded_md()
                    .hover(|s| s.bg(rgb(0xe6eaf1)))
                    .cursor_pointer()
                    .child(div().truncate().child(name))
                    .child("＋")
                    .on_click(cx.listener(move |ui, _, w, cx| {
                        ui.open(root.clone(), None, "新建对话".into(), w, cx)
                    })),
            );
            index += 1;
            for chat in chats {
                let Some(id) = chat["id"].as_str().map(str::to_owned) else {
                    continue;
                };
                let label = chat["label"].as_str().unwrap_or("新对话").to_owned();
                let root = path.clone();
                let agent = chat["agent"].as_str().unwrap_or("cursor");
                let Some((_, agent_name)) = AGENTS.iter().find(|(a, _)| *a == agent) else {
                    continue;
                };
                side = side.child(
                    div()
                        .id(("chat", index))
                        .px_3()
                        .py_2()
                        .rounded_lg()
                        .cursor_pointer()
                        .bg(rgb(if self.state.id == id {
                            0xdceaff
                        } else {
                            0xf5f6f9
                        }))
                        .hover(|s| s.bg(rgb(0xe6eaf1)))
                        .child(div().truncate().child(label.clone()))
                        .child(div().text_xs().text_color(rgb(0x657187)).child(*agent_name))
                        .on_click(cx.listener(move |ui, _, w, cx| {
                            ui.open(root.clone(), Some(id.clone()), label.clone(), w, cx)
                        })),
                );
                index += 1;
            }
        }
        let view = cx.entity();
        let messages = list(self.list.clone(), move |ix, w, cx| {
            let row = &view.read(cx).state.rows[ix];
            message::render(
                message::body(row),
                row["kind"] == "human",
                row["tool"].is_object(),
                ix,
                w,
                cx,
            )
        })
        .flex_1()
        .w_full();
        let enabled = self.state.available() && self.state.ready;
        let mut agents = div().flex().gap_1().text_xs();
        if self.state.draft.is_some() {
            for (ix, (_, name)) in AGENTS.iter().enumerate() {
                agents = agents.child(
                    div()
                        .id(("agent", ix))
                        .rounded_md()
                        .p_2()
                        .cursor_pointer()
                        .bg(rgb(if self.agent == ix { 0xdceaff } else { 0xf5f6f9 }))
                        .child(*name)
                        .on_click(cx.listener(move |ui, _, w, cx| {
                            if ui.state.available() {
                                ui.agent = ix;
                                ui.open(ui.project.clone(), None, "新建对话".into(), w, cx);
                            }
                        })),
                );
            }
        }
        div()
            .size_full()
            .flex()
            .text_sm()
            .text_color(rgb(0x192333))
            .bg(rgb(0xffffff))
            .when(!self.hidden, |el| {
                el.child(
                    div()
                        .flex()
                        .flex_col()
                        .w(px(270.))
                        .flex_shrink_0()
                        .bg(rgb(0xf5f6f9))
                        .child(div().p_3().child(Input::new(&self.search)))
                        .child(side),
                )
            })
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .child(
                        div()
                            .flex()
                            .gap_2()
                            .items_center()
                            .p_3()
                            .child(action("sidebar", "◧").on_click(cx.listener(|ui, _, _, cx| {
                                ui.hidden = !ui.hidden;
                                cx.notify();
                            })))
                            .child(
                                action("folder", "打开项目")
                                    .on_click(cx.listener(|ui, _, w, cx| ui.folder(w, cx))),
                            )
                            .when(!self.project.is_empty(), |el| {
                                el.child(action("new", "＋ 新对话").on_click(cx.listener(
                                    |ui, _, w, cx| {
                                        ui.open(ui.project.clone(), None, "新建对话".into(), w, cx)
                                    },
                                )))
                            })
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .border_b_1()
                                    .border_color(rgb(0xe6eaf1))
                                    .truncate()
                                    .child(format!(
                                        "{}   /   {}",
                                        self.project
                                            .rsplit('/')
                                            .next()
                                            .filter(|s| !s.is_empty())
                                            .unwrap_or("QueryOne"),
                                        self.title
                                    )),
                            ),
                    )
                    .child(messages)
                    .child(
                        div()
                            .px_5()
                            .pb_4()
                            .flex()
                            .flex_col()
                            .gap_2()
                            .child(agents)
                            .when(!self.state.request.is_null(), |el| {
                                el.child(
                                    div()
                                        .p_2()
                                        .bg(rgb(0xfff6de))
                                        .rounded_md()
                                        .child(format!(
                                            "{}  {}",
                                            self.state.request["subject"]
                                                .as_str()
                                                .unwrap_or("等待确认"),
                                            self.state.request["why"].as_str().unwrap_or("")
                                        ))
                                        .when(self.state.can_answer(), |el| {
                                            el.children([false, true].map(|yes| {
                                                action(
                                                    if yes { "yes" } else { "no" },
                                                    if yes { "允许一次" } else { "拒绝" },
                                                )
                                                .on_click(cx.listener(move |ui, _, _, cx| {
                                                    if let Some(cmd) = ui.state.answer(yes) {
                                                        let _ = ui.tx.send(cmd);
                                                        cx.notify();
                                                    }
                                                }))
                                            }))
                                        }),
                                )
                            })
                            .when(self.state.running, |el| {
                                el.child(action("stop", "停止生成").on_click(cx.listener(
                                    |ui, _, _, cx| {
                                        if let Some(cmd) = ui.state.stop() {
                                            let _ = ui.tx.send(cmd);
                                            cx.notify();
                                        }
                                    },
                                )))
                            })
                            .child(div().text_xs().text_color(rgb(0x657187)).child(
                                if !self.state.online {
                                    "正在连接本机服务…".to_string()
                                } else {
                                    self.state.status.clone()
                                },
                            ))
                            .child(
                                div()
                                    .flex()
                                    .gap_2()
                                    .items_center()
                                    .child(
                                        div()
                                            .flex_1()
                                            .capture_key_down(cx.listener(
                                                |ui, e: &KeyDownEvent, _, cx| {
                                                    if e.keystroke.modifiers.platform
                                                        && e.keystroke.key == "enter"
                                                    {
                                                        cx.stop_propagation();
                                                        ui.send(cx);
                                                    }
                                                },
                                            ))
                                            .child(Input::new(&self.input).disabled(!enabled)),
                                    )
                                    .child(
                                        div()
                                            .id("send")
                                            .rounded_xl()
                                            .px_4()
                                            .py_2()
                                            .cursor_pointer()
                                            .text_color(rgb(0xffffff))
                                            .bg(rgb(if enabled { 0x307aff } else { 0xb7c0d0 }))
                                            .child("发送 ↑")
                                            .on_click(cx.listener(|ui, _, _, cx| {
                                                ui.send(cx);
                                            })),
                                    ),
                            ),
                    ),
            )
    }
}
fn main() {
    Application::new().run(|cx| {
        gpui_component::init(cx);
        cx.open_window(
            WindowOptions {
                titlebar: Some(TitlebarOptions {
                    title: Some("QueryOne · Native".into()),
                    ..Default::default()
                }),
                ..Default::default()
            },
            |w, cx| {
                let view = cx.new(|cx| Workspace::new(w, cx));
                cx.new(|cx| Root::new(view, w, cx))
            },
        )
        .unwrap();
        cx.activate(true);
        cx.on_window_closed(|cx| {
            if cx.windows().is_empty() {
                cx.quit()
            }
        })
        .detach();
    });
}
