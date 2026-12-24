//! Determines when new messages can follow the bottom of the conversation.
export function atTimelineEnd(el: Pick<HTMLElement, "scrollHeight" | "clientHeight" | "scrollTop">) {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= 1;
}
