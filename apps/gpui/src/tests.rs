use super::*;
#[test]
fn old_chat_cannot_replace_the_selected_conversation() {
    let mut state = Session::default();
    state.select("new");
    state.receive(serde_json::json!({"type":"chat","session":"old","rows":[{"text":"old"}]}));
    assert!(state.rows.is_empty());
}
#[test]
fn refusal_keeps_unsent_text_in_its_original_workspace() {
    let mut state = Session::default();
    state.select("a");
    state.send("hello");
    state.receive(serde_json::json!({"type":"refused","code":"offline"}));
    assert_eq!(state.drafts["a"], "hello");
}
#[test]
fn accepted_draft_follows_the_created_chat() {
    let mut s = Session {
        online: true,
        ..Default::default()
    };
    s.start("/app", "codex");
    s.receive(json!({"type":"chat","draft":"/app","agent":"codex"}));
    assert!(s.send("hi").is_some());
    s.receive(json!({"type":"done","session":"created"}));
    assert_eq!(s.id, "created");
}
#[test]
fn streaming_keeps_the_unchanged_prefix() {
    let mut s = Session::default();
    s.select("a");
    s.receive(json!({"type":"chat","session":"a","rows":[1,2]}));
    s.receive(json!({"type":"chat","session":"a","from":1,"rows":[3]}));
    assert_eq!(s.rows, vec![json!(1), json!(3)]);
}

#[test]
fn another_agents_draft_cannot_enable_sending() {
    let mut state = Session {
        online: true,
        ..Default::default()
    };
    state.start("/repo", "opencode");
    state.receive(json!({"type":"chat","draft":"/repo","agent":"codex"}));
    assert!(state.send("stay here").is_none());
    state.receive(json!({"type":"chat","draft":"/repo","agent":"opencode"}));
    assert!(state.send("stay here").is_some());
}

#[test]
fn disconnect_retains_prompt_without_resending_or_unlocking_stale_chat() {
    let mut state = Session {
        online: true,
        ..Default::default()
    };
    state.select("chat");
    state.receive(json!({"type":"chat","session":"chat"}));
    assert!(state.send("unsent").is_some());
    state.receive(json!({"type":"disconnect"}));
    state.receive(json!({"type":"overview","workspaces":[]}));
    assert!(state.pending.is_none());
    assert_eq!(state.drafts["chat"], "unsent");
    assert!(!state.ready);
}

#[test]
fn approvals_and_stop_are_bound_to_the_active_chat_and_never_repeat() {
    let mut s = Session::default();
    s.select("a");
    s.receive(json!({"type":"overview"}));
    s.receive(json!({"type":"chat","session":"a","running":true,"asked":[{"id":"one","kind":"command","subject":"ls"}]}));
    assert_eq!(
        s.answer(false).unwrap()["command"],
        json!({"type":"answer","id":"one","verdict":"reject"})
    );
    assert!(s.answer(true).is_none());
    s.receive(json!({"type":"done"}));
    assert_eq!(s.stop().unwrap()["command"]["type"], "stop");
    s.receive(json!({"type":"done"}));
    s.select("b");
    assert!(s.stop().is_none() && s.answer(true).is_none());
}

#[test]
fn new_windows_resume_the_last_available_chat_or_the_most_recent() {
    let mut s = Session::default();
    s.receive(json!({"type":"overview","workspaces":[{"id":"/p","chats":[{"id":"a","updatedAt":2},{"id":"b","updatedAt":9}]}]}));
    assert_eq!(s.resume("a").unwrap().1, "a");
    assert_eq!(s.resume("gone").unwrap().1, "b");
}
#[test]
fn a_question_cannot_be_answered_with_an_approval() {
    let mut s = Session::default();
    s.select("a");
    s.receive(json!({"type":"overview"}));
    s.receive(json!({"type":"chat","session":"a","asked":[{"id":"q","kind":"questions"}]}));
    assert!(s.answer(true).is_none());
}
#[test]
fn copying_a_tool_keeps_the_command_and_its_output() {
    let row = json!({"kind":"tool","tool":{"title":"执行","command":"pwd","output":"/repo"}});
    assert_eq!(crate::message::body(&row), "执行\npwd\n/repo");
}
#[test]
fn a_new_folder_opens_a_draft_in_that_folder() {
    let mut s = Session::default();
    assert_eq!(s.start("/new", "codex")["draft"]["workspace"], "/new");
}
