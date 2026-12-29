//! Checks that image uploads preserve bytes and never submit a partial prompt on failure.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { CommandReply } from "~/lib/protocol";
import { useRemoteStore } from "~/transport/store";

vi.mock("~/lib/theme", () => ({ readStoredTheme: () => "auto", applyThemeToDom: () => "light" }));

const send = vi.fn<(cmd: Record<string, unknown>) => Promise<CommandReply>>();
const toast = vi.fn();
const photo = () => new File(["test"], "photo.png", { type: "image/png" });
const decode = vi.fn(async () => ({ width: 300, height: 600, close: vi.fn() }));
const draft = { "session:codex:one": "look" };

beforeEach(() => {
  vi.stubGlobal("createImageBitmap", decode);
  send.mockResolvedValue({ type: "done" });
  useRemoteStore.setState({
    ...useRemoteStore.getInitialState(),
    place: { kind: "session", session: "codex:one", agent: "codex" },
    draftTextByKey: draft,
    sendCommand: send,
    toast,
    locale: "en",
  });
});

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("preserves original bytes across chunk boundaries and sends image IDs in selection order", async () => {
  const chunk = 96 * 1024;
  const bytes = new Uint8Array(chunk + 1);
  bytes.set([254, 255], chunk - 1);
  const file = new File([bytes], "screen.png", { type: "image/png" });
  expect(await useRemoteStore.getState().sendPrompt("look", [file, photo()])).toBe(true);
  const [first, last, next, prompt] = send.mock.calls.map(([cmd]) => cmd);
  expect(last).toMatchObject({ id: first.id, offset: chunk, final: true });
  expect(atob(String(first.data)).charCodeAt(chunk - 1)).toBe(254);
  expect(atob(String(last.data)).charCodeAt(0)).toBe(255);
  expect(next.id).not.toBe(first.id);
  expect(prompt).toEqual({ type: "send", session:"codex:one", text: "look", images: [first.id, next.id] });
});

it("keeps the draft and uploads nothing when the second image cannot be decoded", async () => {
  decode.mockResolvedValueOnce({ width: 10, height: 10, close: vi.fn() }).mockRejectedValueOnce(new Error("bad image"));
  expect(await useRemoteStore.getState().sendPrompt("look", [photo(), photo()])).toBe(false);
  expect(send).not.toHaveBeenCalled();
  expect(toast).toHaveBeenCalledWith(expect.stringMatching(/image/i), "error");
  expect(useRemoteStore.getState().draftTextByKey).toEqual(draft);
});

it("cancels all staged uploads after a rejected chunk and leaves the draft intact", async () => {
  send.mockResolvedValueOnce({ type: "done" }).mockResolvedValueOnce({ type: "refused", code: "image_busy" });
  expect(await useRemoteStore.getState().sendPrompt("look", [photo(), photo()])).toBe(false);
  const commands = send.mock.calls.map(([cmd]) => cmd);
  expect(commands.slice(2)).toEqual(commands.slice(0, 2).map(({ id }) => ({ type: "image_cancel", id })));
  expect(useRemoteStore.getState().draftTextByKey).toEqual(draft);
});

it("a writer error never tells the user to close or fork a synchronized Codex thread", () => {
  vi.stubGlobal("window", { setTimeout: vi.fn() });
  const store = useRemoteStore.getInitialState();
  useRemoteStore.setState({ locale: "zh", toasts: [] });
  for (let i = 0; i < 2; i++) store.toast("provider error: codex: thread abc already has an active writer", "error");
  const notices = useRemoteStore.getState().toasts;
  expect(notices).toHaveLength(1);
  expect(notices[0].text).toContain("原会话");
  expect(notices[0].text).not.toMatch(/关闭|分支/);
});

it("a native queue receipt replaces the sending preview until the original Codex echo", async () => {
  send.mockResolvedValueOnce({type: "done", queued: true});
  expect(await useRemoteStore.getState().sendPrompt("look")).toBe(true);
  expect(useRemoteStore.getState().rows).toEqual([]);
  expect(send).toHaveBeenCalledExactlyOnceWith({type:"send",session:"codex:one",text:"look"});
});

it("an uncertain queue receipt asks the user to check the original session before resending", () => {
  vi.stubGlobal("window", { setTimeout: vi.fn() });
  useRemoteStore.setState({ locale: "zh", toasts: [] });
  useRemoteStore.getInitialState().toast("provider error: codex: thread/queue/add did not confirm this message", "error");
  expect(useRemoteStore.getState().toasts[0].text).toMatch(/核对原会话/);
});

it("binds ordinary sends to the original agent session and keeps rejected drafts", async () => {
 send.mockResolvedValueOnce({type:"refused"});
 expect(await useRemoteStore.getState().sendPrompt("look")).toBe(false);
 expect(send).toHaveBeenCalledExactlyOnceWith({type:"send",session:"codex:one",text:"look"});
 expect(useRemoteStore.getState().draftTextByKey).toEqual(draft);
});

it("keeps edits made during photo upload while sending only the original caption", async () => {
  send.mockImplementationOnce(async () => {
    useRemoteStore.getState().setDraftText("session:codex:one", "next question");
    return { type: "done" };
  });
  expect(await useRemoteStore.getState().sendPrompt("look", [photo()])).toBe(true);
  expect(send.mock.calls[1][0]).toMatchObject({ type: "send", text: "look" });
  expect(useRemoteStore.getState().draftTextByKey["session:codex:one"]).toBe("next question");
});

it("restores a refused message before the next draft typed while waiting for delivery", async () => {
  send.mockImplementationOnce(async () => {
    useRemoteStore.getState().setDraftText("session:codex:one", "next question");
    return { type: "refused" };
  });
  expect(await useRemoteStore.getState().sendPrompt("look")).toBe(false);
  expect(useRemoteStore.getState().draftTextByKey["session:codex:one"]).toBe("look\n\nnext question");
});

it("keeps an edited caption exactly once if sending a photo fails", async () => {
  send.mockImplementationOnce(async () => {
    useRemoteStore.getState().setDraftText("session:codex:one", "look again");
    return { type: "done" };
  }).mockResolvedValueOnce({type: "refused"});
  expect(await useRemoteStore.getState().sendPrompt("look", [photo()])).toBe(false);
  expect(useRemoteStore.getState().draftTextByKey["session:codex:one"]).toBe("look again");
});

it.each(["zh", "en"] as const)("explains how to sign into Antigravity on the host in %s", async (locale) => {
  vi.stubGlobal("window", { setTimeout: vi.fn() });
  const message = "provider error: antigravity: Authentication required";
  useRemoteStore.setState({ locale, toasts: [], toast: useRemoteStore.getInitialState().toast });
  send.mockImplementationOnce(async () => {
    useRemoteStore.getState().toast(message, "error");
    return { type: "refused", message };
  });
  expect(await useRemoteStore.getState().sendPrompt("look")).toBe(false);
  expect(useRemoteStore.getState().draftTextByKey).toEqual(draft);
  expect(useRemoteStore.getState().toasts[0].text).toContain(locale === "zh" ? "电脑上运行 agy login" : "agy login on the host");
});

it("an external stop names the displayed turn without sending or discarding the draft", async () => {
  useRemoteStore.setState({
    chat: {type:"chat", session:"codex:one", agent:"codex", running:true, externalRunning:true, externalTurnId:"live"},
  });
  const { chat, stopGeneration } = useRemoteStore.getState();
  await stopGeneration(chat);
  expect(send).toHaveBeenCalledExactlyOnceWith({type:"stop",session:"codex:one",turnId:"live"});
  expect(useRemoteStore.getState().draftTextByKey).toEqual(draft);
  expect(useRemoteStore.getState().chat?.running).toBe(true);
});

it("a late stop click cannot interrupt the next turn or a newly managed session", async () => {
  const displayed = {
    type: "chat", session: "codex:one", agent: "codex", running: true,
    externalRunning: true, externalTurnId: "previous",
  } as const;
  for (const next of [{ externalTurnId: "next" }, { externalRunning: false, externalTurnId: undefined }]) {
    useRemoteStore.setState({ chat: { ...displayed, ...next } });
    await useRemoteStore.getState().stopGeneration(displayed);
    expect(send).not.toHaveBeenCalled();
  }
});

it("never resends a terminal command as a model prompt after losing the terminal", async () => {
  send.mockResolvedValueOnce({type:"refused",message:"cmux no unique terminal"});
  useRemoteStore.getState().setDraftText("session:codex:one","/review ",true);
  useRemoteStore.getState().setDraftText("session:codex:one","/review HEAD");
  expect(await useRemoteStore.getState().sendPrompt("/review HEAD")).toBe(false);
  expect(send).toHaveBeenCalledExactlyOnceWith({type:"send",session:"codex:one",text:"/review HEAD",terminalOnly:true});
  expect(useRemoteStore.getState().draftTextByKey["session:codex:one"]).toBe("/review HEAD");
});

it("opens the original screen for slash results even if submission was not confirmed", async () => {
  send.mockResolvedValueOnce({type:"refused",message:"cmux did not confirm message delivery"});
  useRemoteStore.getState().setDraftText("session:codex:one","/status ",true);
  await useRemoteStore.getState().sendPrompt("/status ");
  expect(useRemoteStore.getState().terminalView).toMatchObject({session:"codex:one", command:"/status"});
  expect(send).toHaveBeenCalledTimes(1);
});

it("shows a terminal refusal inline without a duplicate red toast",async()=>{
  send.mockResolvedValueOnce({type:"refused",message:"cmux did not confirm message delivery"});
  await useRemoteStore.getState().sendPrompt("/status");
  expect(useRemoteStore.getState().terminalView).toMatchObject({unconfirmed:true});
});

it("adopting a terminal draft preserves its attachments and never falls back to another session", async () => {
  const key = "session:codex:one";
  const state = useRemoteStore.getState();
  state.setDraftText(key,"");
  state.adoptTerminalDraft(key,"[Image #1] hello");
  expect(useRemoteStore.getState().draftTextByKey[key]).toBe("[Image #1] hello");
  state.setDraftText(key,"[Image #1] hello world");
  state.adoptTerminalDraft(key,"other");
  send.mockResolvedValueOnce({type:"refused"});
  await state.sendPrompt("[Image #1] hello world");
  expect(send).toHaveBeenCalledExactlyOnceWith({type:"send",session:"codex:one",text:"[Image #1] hello world",terminalOnly:true,terminalDraft:"[Image #1] hello"});
  expect(useRemoteStore.getState().draftTextByKey[key]).toBe("[Image #1] hello world");
});

it("follows terminal changes after focus until the first local edit",()=>{
  const key="session:codex:one";
  const state=useRemoteStore.getState();
  state.setDraftText(key,"");
  state.adoptTerminalDraft(key,"hello");
  state.syncTerminalDraft(key,"hello world");
  expect(useRemoteStore.getState().draftTextByKey[key]).toBe("hello world");
  state.setDraftText(key,"hello world!");
  state.syncTerminalDraft(key,"new text");
  expect(useRemoteStore.getState().draftTextByKey[key]).toBe("hello world!");
});

it("distinguishes an unverified paste from an unavailable terminal", async () => {
  const { terminalWarning } = await import("./store");
  expect(terminalWarning("cmux edited draft could not be verified")).toContain("核对");
  expect(terminalWarning("cmux no unique terminal")).toContain("唯一");
  expect(terminalWarning("cmux terminal draft changed")).toContain("草稿");
});

it.each([false,true])("keeps terminal messages visible without a toast, running=%s",async running=>{
  useRemoteStore.setState({chat:{running} as import("~/lib/protocol").ChatPayload});
  send.mockResolvedValueOnce({type:"done",terminal:true,session:"codex:one"});
  await useRemoteStore.getState().sendPrompt("look");
  expect(toast).not.toHaveBeenCalled();
  expect(useRemoteStore.getState().rows.map(r=>r.text)).toEqual(["look"]);
});
it("a terminal echo survives stale frames and is replaced only once even for repeated prompts",async()=>{
  const {spliceRows}=await import("~/lib/protocol");
  const first={key:"1",kind:"human",text:"look"};
  useRemoteStore.setState({rows:[first]});
  send.mockResolvedValueOnce({type:"done",terminal:true,session:"codex:one"});
  await useRemoteStore.getState().sendPrompt("look");
  const stale=spliceRows(useRemoteStore.getState().rows,0,[first]);
  expect(stale).toHaveLength(2);
  const second={...first,key:"2"};
  expect(spliceRows(stale,1,[second])).toEqual([first,second]);
});
