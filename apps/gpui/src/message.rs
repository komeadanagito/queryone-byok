//! Renders the visible transcript and copies complete tool results.
use gpui::*;
use gpui_component::text::TextView;
use serde_json::Value;

pub fn body(row: &Value) -> String {
    if let Some(tool) = row["tool"].as_object() {
        return ["title", "command", "detail", "output"]
            .iter()
            .filter_map(|k| tool.get(*k)?.as_str())
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
    }
    row["text"].as_str().unwrap_or("附件").to_owned()
}

pub fn render(
    text: String,
    human: bool,
    tool: bool,
    ix: usize,
    w: &mut Window,
    cx: &mut App,
) -> AnyElement {
    let content = if tool {
        div()
            .text_xs()
            .text_color(rgb(0x657187))
            .child(text.lines().take(3).collect::<Vec<_>>().join("\n"))
            .into_any_element()
    } else if human || text.contains("![") || text.contains("<img") {
        div().child(text.clone()).into_any_element()
    } else {
        TextView::markdown(("message", ix), text.clone(), w, cx)
            .selectable(true)
            .into_any_element()
    };
    div()
        .px_6()
        .py_1()
        .child(
            div()
                .p_3()
                .rounded_xl()
                .bg(rgb(if human {
                    0xeaf2ff
                } else if tool {
                    0xf6f8fa
                } else {
                    0xffffff
                }))
                .child(content)
                .child(
                    div().flex().justify_end().child(
                        div()
                            .id(("copy", ix))
                            .cursor_pointer()
                            .text_xs()
                            .text_color(rgb(0x718096))
                            .hover(|s| s.text_color(rgb(0x307aff)))
                            .child(if tool { "复制完整步骤" } else { "复制" })
                            .on_click(move |_, _, cx| {
                                cx.write_to_clipboard(ClipboardItem::new_string(text.clone()))
                            }),
                    ),
                ),
        )
        .into_any_element()
}
