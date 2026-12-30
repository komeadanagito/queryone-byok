//! Checks account management against isolated CLI home directories.
use super::*;
use serde_json::{json, Value};
use std::{fs, path::Path};
use tempfile::{tempdir, TempDir};

fn fixture(tool: Tool) -> (TempDir, Accounts) {
    let dir = tempdir().unwrap();
    let accounts = Accounts::in_home(tool, dir.path(), &dir.path().join("managed"));
    (dir, accounts)
}

fn put(path: &Path, value: Value) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, serde_json::to_vec(&value).unwrap()).unwrap();
}

fn read(path: &Path) -> Value {
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

#[cfg(windows)]
#[tokio::test]
async fn windows_cli_shims_can_finish_provider_login_even_with_spaces_in_paths() {
    for (tool, command, expected) in [
        (
            Tool::ClaudeCode,
            r#"if not "%*"=="auth login" exit /b 21
echo {"claudeAiOauth":{"accessToken":"test-login","subscriptionType":"max"}} > "%CLAUDE_CONFIG_DIR%\.credentials.json"
echo {"oauthAccount":{"emailAddress":"work@example.org","accountUuid":"test"}} > "%CLAUDE_CONFIG_DIR%\.claude.json""#,
            "Claude Max",
        ),
        (
            Tool::Grok,
            r#"if not "%*"=="login --oauth" exit /b 25
echo {"test":{"auth_mode":"oidc","key":"test","user_id":"fixture","create_time":"2026-12-30T00:00:00Z","subscriptionTier":"SuperGrok"}} > "%GROK_AUTH_PATH%""#,
            "SuperGrok",
        ),
    ] {
        let (root, accounts) = fixture(tool);
        let path = root.path().join("Agent Tools");
        fs::create_dir_all(&path).unwrap();
        let exe = path.join("fake login.cmd");
        fs::write(
            &exe,
            format!(
                "@echo off\r\n{}\r\nexit /b 0\r\n",
                command.replace('\n', "\r\n")
            ),
        )
        .unwrap();
        let rows = accounts
            .login_with(&exe, tokio::sync::mpsc::channel(1).0)
            .await
            .unwrap();
        assert_eq!(rows.len(), 1);
        assert!(rows[0].active && rows[0].saved);
        assert_eq!(rows[0].plan_label.as_deref(), Some(expected));
        if tool == Tool::ClaudeCode {
            assert_eq!(rows[0].name, "work@example.org");
        }
    }
}

#[tokio::test]
async fn grok_queries_only_active_first_party_oauth_and_keeps_the_last_plan_when_offline() {
    use axum::{http::HeaderMap, routing::get, Json, Router};
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    let calls = Arc::new(AtomicUsize::new(0));
    let count = calls.clone();
    let app=Router::new().route("/v1/billing",get(move |headers:HeaderMap|async move {
        count.fetch_add(1,Ordering::Relaxed);
        assert_eq!(headers["authorization"],"Bearer local-test");
        assert_eq!(headers["x-xai-token-auth"],"xai-grok-cli");
        Json(json!({"config":{"subscriptionTierDisplay":"SuperGrok Heavy","other":"private","creditUsagePercent":12}}))
    }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!(
        "http://{}/v1/billing?format=credits",
        listener.local_addr().unwrap()
    );
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let (_dir, accounts) = fixture(Tool::Grok);
    let credentials = |key: &str, issuer: &str, mode: &str| json!({"scope":{"auth_mode":mode,"oidc_issuer":issuer,"user_id":key,"key":key,"create_time":"2026-12-30T00:00:00Z"}});
    let real = credentials("local-test", "https://auth.x.ai", "oidc");
    put(&accounts.live, real.clone());
    let id = accounts.run(Action::List).await.unwrap().remove(0).id;
    accounts.run(Action::Save { id: id.clone() }).await.unwrap();
    assert!(accounts
        .grok_plan_from("not-active", &endpoint)
        .await
        .is_none());
    assert_eq!(
        accounts.grok_plan_from(&id, &endpoint).await.as_deref(),
        Some("SuperGrok Heavy")
    );
    assert_eq!(read(&accounts.live), real);
    for (mode, issuer) in [
        ("api_key", "https://auth.x.ai"),
        ("oidc", "https://third-party.example"),
        ("external", "https://auth.x.ai"),
    ] {
        let other = credentials(mode, issuer, mode);
        let rows = accounts.run(import(other)).await.unwrap();
        let next = rows.last().unwrap().id.clone();
        let rows = accounts
            .run(Action::Switch { id: next.clone() })
            .await
            .unwrap();
        assert!(accounts.grok_plan_from(&next, &endpoint).await.is_none());
        assert!(rows[0].plan_label.is_none());
        assert_eq!(
            rows.iter()
                .find(|a| a.id == id)
                .unwrap()
                .plan_label
                .as_deref(),
            Some("SuperGrok Heavy")
        );
        accounts.run(Action::Remove { id: next }).await.unwrap();
        accounts
            .run(Action::Switch { id: id.clone() })
            .await
            .unwrap();
    }
    assert_eq!(calls.load(Ordering::Relaxed), 1);
    server.abort();
    let _ = server.await;
    assert!(accounts.grok_plan_from(&id, &endpoint).await.is_none());
    let rows = accounts.run(Action::List).await.unwrap();
    assert_eq!(rows[0].plan_label.as_deref(), Some("SuperGrok Heavy"));
    assert!(!serde_json::to_string(&rows).unwrap().contains("local-test"));
}

#[test]
fn authorization_prompts_accept_only_the_current_providers_browser_flow() {
    // Claude asks the browser to display a code using a literal Boolean. It is
    // never safe to relay the actual OAuth callback's authorization code.
    let claude = "https://claude.ai/oauth/authorize?code=true&client_id=example&state=test";
    assert_eq!(
        login::authorization_url(Tool::ClaudeCode, claude).as_deref(),
        Some(claude)
    );
    assert_eq!(
        login::authorization_url(
            Tool::ClaudeCode,
            &claude.replace("code=true", "code=private")
        ),
        None
    );
    let device = "https://opencode.ai/console/device?user_code=TEST-1234&client_id=opencode-cli";
    assert_eq!(
        login::authorization_url(Tool::Opencode, &format!("Go to: {device}")),
        Some(device.to_owned())
    );
    for bad in [
        device.replace("opencode.ai", "opencode.ai.example"),
        device.replace("opencode-cli", "other-client"),
        device.replace("TEST-1234", "abc"),
        format!("{device}&access_token=test"),
        device.replace("/device", "/redirect"),
        "https://auth.openai.com/oauth/authorize?client_id=fake&state=test".into(),
    ] {
        assert_eq!(login::authorization_url(Tool::Opencode, &bad), None);
    }
    for (tool, host, path) in [
        (Tool::Codex, "auth.openai.com", "oauth/authorize"),
        (Tool::ClaudeCode, "claude.ai", "oauth/authorize"),
        (Tool::Grok, "auth.x.ai", "oauth2/authorize"),
    ] {
        let url = format!("https://{host}/{path}?state=test&client_id=example&code_challenge=x");
        let line = format!("  \u{1b}[32m{url}\u{1b}[0m  ");
        assert_eq!(login::authorization_url(tool, &line), Some(url.clone()));
        for bad in [
            url.replace("https:", "http:"),
            url.replace(host, "elsewhere.example"),
            url.replace(host, &format!("{host}.example")),
            url.replace(host, &format!("user@{host}")),
            url.replace(path, "auth/callback"),
            format!("{url}&access_token=private"),
            format!("{url}#access_token=private"),
            "http://localhost:1455".into(),
        ] {
            assert_eq!(login::authorization_url(tool, &bad), None);
        }
    }
    assert_eq!(
        login::authorization_url(
            Tool::Grok,
            "https://auth.openai.com/oauth/authorize?client_id=fake&state=test"
        ),
        None
    );
}

#[tokio::test]
async fn cancelling_browser_login_stops_the_cli_tree_releases_its_port_and_keeps_the_active_user() {
    let (dir, accounts) = fixture(Tool::Codex);
    let old = codex("one", "current");
    put(&accounts.live, old.clone());
    let bin = dir
        .path()
        .join(if cfg!(windows) { "login.cmd" } else { "login" });
    #[cfg(windows)]
    {
        fs::write(
            &bin,
            "@echo off\r\npowershell.exe -NoProfile -NonInteractive -File \"%~dp0listen.ps1\"\r\n",
        )
        .unwrap();
        fs::write(dir.path().join("listen.ps1"),r#"
$ErrorActionPreference = 'Stop'
Add-Type -Name Native -Namespace Test -MemberDefinition '[DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow(); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr handle);'
if ([Test.Native]::IsWindowVisible([Test.Native]::GetConsoleWindow())) {exit 21}
$listener=[System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback,0)
$listener.Start()
$port=$listener.LocalEndpoint.Port
[Console]::Error.WriteLine("https://auth.openai.com/oauth/authorize?state=test&client_id=example&port=$port")
Start-Sleep -Seconds 30
"#).unwrap();
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::write(&bin,"#!/bin/sh\necho 'https://auth.openai.com/oauth/authorize?state=test&client_id=example&port=0' >&2\nexec sleep 30\n").unwrap();
        fs::set_permissions(&bin, fs::Permissions::from_mode(0o700)).unwrap();
    }
    let (tx, mut events) = tokio::sync::mpsc::channel(1);
    let mut pending = Box::pin(accounts.login_with(&bin, tx));
    let url = tokio::select! {
        url=events.recv()=>url.expect("login prompt never arrived"),
        result=&mut pending=>panic!("CLI stopped before the browser could answer: {result:?}"),
        _=tokio::time::sleep(std::time::Duration::from_secs(10))=>panic!("browser link not forwarded"),
    };
    let port = url.rsplit('=').next().unwrap().parse::<u16>().unwrap();
    let bind = || std::net::TcpListener::bind(("127.0.0.1", port));
    if cfg!(windows) {
        assert!(bind().is_err())
    }
    let (send, _recv) = tokio::sync::mpsc::channel(1);
    assert_eq!(
        accounts.login_with(&bin, send).await.unwrap_err(),
        Failure::Busy
    );
    drop(pending);
    tokio::time::timeout(std::time::Duration::from_secs(4), async {
        while bind().is_err() {
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
    })
    .await
    .expect("a cancelled login left a child listening");
    assert_eq!(read(&accounts.live), old);
    assert!(storage::lock(&accounts.vault.with_extension("login.lock")).is_ok());
    assert!(!fs::read_dir(accounts.vault.parent().unwrap())
        .unwrap()
        .any(|file| file
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with("sign-in-")));
}

fn synthetic_jwt(payload: Value) -> String {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    format!(
        "header.{}.signature",
        URL_SAFE_NO_PAD.encode(payload.to_string())
    )
}

#[tokio::test]
async fn every_account_has_its_own_plan_including_saved_accounts_after_a_switch() {
    let mut first = codex("work", "initial");
    let jwt = |plan: &str| {
        synthetic_jwt(
            json!({"sub":"work","https://api.openai.com/auth":{"chatgpt_plan_type":plan}}),
        )
    };
    first["tokens"]["access_token"] = json!(jwt("prolite"));
    let mut second = codex("personal", "other");
    second["tokens"]["id_token"] = json!(synthetic_jwt(
        json!({"sub":"personal","https://api.openai.com/auth":{"chatgpt_plan_type":"plus"}})
    ));
    let (_dir, accounts) = fixture(Tool::Codex);
    put(&accounts.live, first.clone());
    let rows = accounts.run(import(second)).await.unwrap();
    let list = serde_json::to_value(&rows).unwrap();
    assert_eq!(list[0]["plan_label"], "ChatGPT Pro Lite");
    assert_eq!(list[1]["plan_label"], "ChatGPT Plus");
    let other = rows[1].id.clone();
    accounts
        .run(Action::Save {
            id: rows[0].id.clone(),
        })
        .await
        .unwrap();
    first["tokens"]["access_token"] = json!(jwt("team"));
    put(&accounts.live, first);
    let list = serde_json::to_value(accounts.run(Action::List).await.unwrap()).unwrap();
    assert_eq!(
        list[0]["plan_label"], "ChatGPT Team",
        "the live login has a newer plan than the saved copy"
    );
    let list =
        serde_json::to_value(accounts.run(Action::Switch { id: other }).await.unwrap()).unwrap();
    assert_eq!(list[0]["plan_label"], "ChatGPT Plus");
    assert_eq!(list[1]["plan_label"], "ChatGPT Team");
}

#[tokio::test]
async fn account_plans_use_the_provider_metadata_and_never_assume_free_or_expose_secrets() {
    let openai = synthetic_jwt(json!({"https://api.openai.com/auth":{"chatgpt_plan_type":"pro"}}));
    let grok = json!({"auth_mode":"oidc","user_id":"user","key":"secret","create_time":"2026-12-30T00:00:00Z","subscriptionTier":"SuperGrokPro"});
    for (tool, data, expected) in [
        (
            Tool::ClaudeCode,
            json!({"claudeAiOauth":{"accessToken":"secret","subscriptionType":"max"}}),
            json!("Claude Max"),
        ),
        (
            Tool::Opencode,
            json!({"openai":{"type":"oauth","access":openai,"refresh":"secret","expires":1899830017111_i64}}),
            json!("ChatGPT Pro"),
        ),
        (
            Tool::Opencode,
            json!({"opencode":{"type":"api","key":"secret","plan":"Zen"}}),
            json!("Zen"),
        ),
        (
            Tool::Grok,
            json!({"https://auth.x.ai::example":grok}),
            json!("SuperGrok Pro"),
        ),
        (Tool::Codex, json!({"OPENAI_API_KEY":"secret"}), Value::Null),
        (
            Tool::Opencode,
            json!({"custom":{"type":"api","key":"secret"}}),
            Value::Null,
        ),
        (
            Tool::ClaudeCode,
            json!({"accessToken":"secret","subscriptionType":"\nsecret"}),
            Value::Null,
        ),
    ] {
        let (_dir, accounts) = fixture(tool);
        accounts.run(import(data)).await.unwrap();
        let row =
            serde_json::to_value(accounts.run(Action::List).await.unwrap()).unwrap()[0].clone();
        assert_eq!(row.get("plan_label"), Some(&expected));
        assert!(!row.to_string().contains("secret"));
    }
}

fn import(data: Value) -> Action {
    Action::Import {
        json: data.to_string(),
    }
}

fn codex(account: &str, suffix: &str) -> Value {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    let claims = URL_SAFE_NO_PAD
        .encode(json!({"email":format!("{account}@example.org"), "sub":account}).to_string());
    json!({"auth_mode":"chatgpt", "OPENAI_API_KEY":null,
        "tokens":{"id_token":format!("header.{claims}.signature"),
            "access_token":format!("private-access-{suffix}"),
            "refresh_token":format!("private-refresh-{suffix}"), "account_id":"shared-workspace"}})
}

#[tokio::test]
async fn imported_accounts_stay_inactive_until_selected_and_the_previous_login_survives_restart() {
    let (_home, accounts) = fixture(Tool::Codex);
    let original = codex("one", "initial");
    let other = codex("two", "next");
    put(&accounts.live, original.clone());
    let rows = accounts.run(import(other.clone())).await.unwrap();
    assert_eq!(rows.len(), 2);
    let first = rows.iter().find(|a| a.active).unwrap();
    let second = rows.iter().find(|a| !a.active).unwrap();
    assert_eq!(first.name, "one@example.org");
    assert_eq!(second.name, "two@example.org");
    assert!(!first.saved && second.saved);
    assert_eq!(read(&accounts.live), original);
    assert_eq!(accounts.run(import(other.clone())).await.unwrap().len(), 2);
    let response = serde_json::to_string(&rows).unwrap();
    for forbidden in [
        "access_token",
        "private-",
        "shared-workspace",
        "header.",
        "refresh_token",
    ] {
        assert!(!response.contains(forbidden));
    }
    #[cfg(windows)]
    assert!(!String::from_utf8_lossy(&fs::read(&accounts.vault).unwrap()).contains("private-"));
    accounts
        .run(Action::Switch {
            id: second.id.clone(),
        })
        .await
        .unwrap();
    assert_eq!(read(&accounts.live), other);
    let reopened = Accounts::in_home(Tool::Codex, _home.path(), &_home.path().join("managed"));
    let rows = reopened.run(Action::List).await.unwrap();
    assert!(rows.iter().all(|entry| entry.saved));
    assert!(rows
        .iter()
        .any(|entry| entry.id == second.id && entry.active));
    reopened
        .run(Action::Switch {
            id: first.id.clone(),
        })
        .await
        .unwrap();
    assert_eq!(read(&accounts.live), original);
}

#[tokio::test]
async fn switching_after_a_cli_refresh_preserves_the_new_tokens_and_the_display_name() {
    let (_dir, accounts) = fixture(Tool::Codex);
    put(&accounts.live, codex("one", "old"));
    let current = accounts.run(Action::List).await.unwrap().remove(0);
    accounts
        .run(Action::Save {
            id: current.id.clone(),
        })
        .await
        .unwrap();
    accounts
        .run(Action::Rename {
            id: current.id.clone(),
            name: "  Work  ".into(),
        })
        .await
        .unwrap();
    let updated = codex("one", "fresh");
    put(&accounts.live, updated.clone());
    let rows = accounts
        .run(import(json!({"OPENAI_API_KEY":"fake-key"})))
        .await
        .unwrap();
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().any(|r| r.active && r.name == "Work"));
    let other = rows.iter().find(|r| !r.active).unwrap();
    accounts
        .run(Action::Switch {
            id: other.id.clone(),
        })
        .await
        .unwrap();
    accounts
        .run(Action::Switch {
            id: current.id.clone(),
        })
        .await
        .unwrap();
    assert_eq!(read(&accounts.live), updated);
    let rows = accounts
        .run(Action::Remove { id: current.id })
        .await
        .unwrap();
    assert_eq!(read(&accounts.live), updated);
    assert!(rows.iter().any(|r| r.active && !r.saved));
    assert!(accounts
        .run(Action::Switch {
            id: "not-an-id".into()
        })
        .await
        .is_err());
    assert_eq!(read(&accounts.live), updated);
}

#[tokio::test]
async fn claude_refresh_retains_a_saved_account_without_losing_its_name_or_profile() {
    let (dir, accounts) = fixture(Tool::ClaudeCode);
    let profile = dir.path().join(".claude.json");
    let identity =
        json!({"accountUuid":"my-id","emailAddress":"old@example.org","organizationUuid":"one"});
    put(&profile, json!({"oauthAccount":identity}));
    put(
        &accounts.live,
        json!({"claudeAiOauth":{"accessToken":"old"}}),
    );
    let me = accounts.run(Action::List).await.unwrap().remove(0);
    accounts
        .run(Action::Save { id: me.id.clone() })
        .await
        .unwrap();
    accounts
        .run(Action::Rename {
            id: me.id.clone(),
            name: "Work".into(),
        })
        .await
        .unwrap();
    let fresh = json!({"claudeAiOauth":{"accessToken":"new"}});
    put(&accounts.live, fresh.clone());
    let rows = accounts.run(import(fresh.clone())).await.unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].id, me.id);
    assert_eq!(rows[0].name, "Work");
    let rows = accounts
        .run(import(json!({"accessToken":"another"})))
        .await
        .unwrap();
    accounts
        .run(Action::Switch {
            id: rows[1].id.clone(),
        })
        .await
        .unwrap();
    accounts.run(Action::Switch { id: me.id }).await.unwrap();
    assert_eq!(read(&accounts.live), fresh);
    assert_eq!(read(&profile)["oauthAccount"], identity);
}

#[tokio::test]
async fn claude_switches_only_its_login_and_restores_the_matching_profile() {
    let (dir, accounts) = fixture(Tool::ClaudeCode);
    let profile = dir.path().join(".claude.json");
    let meta = json!({"accountUuid":"uuid-one","emailAddress":"old@example.org"});
    put(
        &profile,
        json!({"oauthAccount":meta,"projects":{"demo":true}}),
    );
    let old = json!({"claudeAiOauth":{"accessToken":"secret-old","refreshToken":"refresh","expiresAt":1999000000000_i64},"mcpOAuth":{"project":"keep"}});
    put(&accounts.live, old.clone());
    let new = json!({"claudeAiOauth":{"accessToken":"secret-new","refreshToken":"refresh-new","expiresAt":1999000000000_i64},"mcpOAuth":{"project":"replace"}});
    let rows = accounts.run(import(new)).await.unwrap();
    let old_id = rows.iter().find(|r| r.active).unwrap().id.clone();
    let id = rows.iter().find(|r| !r.active).unwrap().id.clone();
    accounts.run(Action::Switch { id }).await.unwrap();
    let switched = read(&accounts.live);
    assert_eq!(switched["mcpOAuth"]["project"], "keep");
    assert_eq!(switched["claudeAiOauth"]["accessToken"], "secret-new");
    assert!(read(&profile).get("oauthAccount").is_none());
    assert_eq!(read(&profile)["projects"]["demo"], true);
    accounts.run(Action::Switch { id: old_id }).await.unwrap();
    assert_eq!(read(&accounts.live), old);
    assert_eq!(read(&profile)["oauthAccount"], meta);
}

#[tokio::test]
async fn opencode_imports_each_provider_and_switches_only_the_chosen_one() {
    let (dir, accounts) = fixture(Tool::Opencode);
    let file = dir.path().join(".local/share/opencode/auth.json");
    let old = json!({"openai":{"type":"api","key":"secret-old"},"custom":{"type":"api","key":"secret-other"}});
    put(&file, old.clone());
    let openai = json!({"type":"oauth","access":"secret-next","refresh":"secret-refresh","expires":1999999999999_i64,"accountId":"workspace"});
    let imported = json!({"openai":openai,"anthropic":{"type":"api","key":"other-fake"}});
    let rows = accounts.run(import(imported)).await.unwrap();
    assert_eq!(rows.len(), 4);
    assert_eq!(read(&file), old);
    let next = rows
        .iter()
        .find(|r| r.provider == "openai" && !r.active)
        .unwrap();
    let all = accounts
        .run(Action::Switch {
            id: next.id.clone(),
        })
        .await
        .unwrap();
    assert_eq!(read(&file), json!({"openai":openai,"custom":old["custom"]}));
    assert_eq!(all.iter().filter(|a| a.active).count(), 2);
    let previous = all
        .iter()
        .find(|a| a.provider == "openai" && !a.active)
        .unwrap();
    accounts
        .run(Action::Switch {
            id: previous.id.clone(),
        })
        .await
        .unwrap();
    assert_eq!(read(&file), old);
}

#[tokio::test]
async fn grok_uses_its_own_scoped_auth_file_independently_of_cursor() {
    let (dir, accounts) = fixture(Tool::Grok);
    let data = json!({"xai::api_key":{"key":"fake-grok-secret","user_id":"sample","auth_mode":"api_key","create_time":"2026-12-30T00:00:00Z"}});
    let entry = accounts.run(import(data.clone())).await.unwrap().remove(0);
    assert!(!entry.active);
    accounts.run(Action::Switch { id: entry.id }).await.unwrap();
    assert_eq!(read(&dir.path().join(".grok/auth.json")), data);
    assert!(!dir.path().join(".cursor").exists());
}

#[tokio::test]
async fn invalid_or_cross_tool_imports_never_leave_a_partial_account_or_echo_a_secret() {
    for (tool, data) in [
        (
            Tool::Codex,
            json!({"claudeAiOauth":{"accessToken":"secret"}}),
        ),
        (Tool::Codex, json!({"tokens":{"access_token":"  "}})),
        (Tool::Codex, json!({"tokens":{"access_token":"secret"}})),
        (
            Tool::Codex,
            json!({"tokens":{"access_token":"secret","refresh_token":"secret","id_token":"bad"}}),
        ),
        (
            Tool::Codex,
            json!({"tokens":{"access_token":"secret","id_token":"header.e30.signature"}}),
        ),
        (
            Tool::Codex,
            json!({"auth_mode":false,"OPENAI_API_KEY":"secret"}),
        ),
        (Tool::ClaudeCode, codex("secret", "secret")),
        (
            Tool::Opencode,
            json!({"a":{"type":"api","key":"secret"},"z":{"type":"wellknown","token":"secret","key":"secret"}}),
        ),
        (
            Tool::Opencode,
            json!({"__proto__":{"type":"api","key":"secret"}}),
        ),
        (Tool::Grok, json!({"openai":{"type":"api","key":"secret"}})),
    ] {
        let (_dir, accounts) = fixture(tool);
        for action in [
            import(data),
            Action::Import {
                json: "{\"secret\"".into(),
            },
            Action::Import {
                json: " ".repeat(1024 * 1024 + 1),
            },
        ] {
            let err = accounts.run(action).await.unwrap_err();
            assert!(!format!("{err:?}").contains("secret"));
            assert!(!accounts.live.exists());
            assert!(accounts.run(Action::List).await.unwrap().is_empty());
        }
    }
}

#[tokio::test]
async fn a_broken_live_file_or_vault_aborts_the_switch_before_any_login_is_lost() {
    let (_dir, accounts) = fixture(Tool::Codex);
    let id = accounts.run(import(codex("new", "two"))).await.unwrap()[0]
        .id
        .clone();
    fs::create_dir_all(accounts.live.parent().unwrap()).unwrap();
    fs::write(&accounts.live, b"{bad").unwrap();
    assert!(accounts
        .run(Action::Switch { id: id.clone() })
        .await
        .is_err());
    assert_eq!(fs::read(&accounts.live).unwrap(), b"{bad");
    let old = codex("old", "one");
    put(&accounts.live, old.clone());
    fs::write(&accounts.vault, b"corrupted").unwrap();
    assert!(accounts.run(Action::Switch { id }).await.is_err());
    assert_eq!(read(&accounts.live), old);
    assert_eq!(fs::read(&accounts.vault).unwrap(), b"corrupted");
}

#[tokio::test]
async fn codex_keyring_profiles_are_never_reported_as_switched_by_writing_an_ignored_file() {
    let (_dir, accounts) = fixture(Tool::Codex);
    let id = accounts
        .run(import(codex("two", "next")))
        .await
        .unwrap()
        .remove(0)
        .id;
    let config = accounts.live.with_file_name("config.toml");
    fs::create_dir_all(config.parent().unwrap()).unwrap();
    fs::write(
        &config,
        "cli_auth_credentials_store = 'keyring' # managed\n",
    )
    .unwrap();
    assert_eq!(
        accounts
            .run(Action::Switch { id: id.clone() })
            .await
            .unwrap_err(),
        Failure::UnsupportedStore
    );
    assert!(!accounts.live.exists());
    fs::write(config, "cli_auth_credentials_store = 'file'\n").unwrap();
    accounts.run(Action::Switch { id }).await.unwrap();
    assert_eq!(read(&accounts.live), codex("two", "next"));
}

#[tokio::test]
async fn an_interrupted_claude_switch_repairs_only_the_profile_matching_the_committed_login() {
    let (dir, accounts) = fixture(Tool::ClaudeCode);
    let profile = dir.path().join(".claude.json");
    put(
        &profile,
        json!({"oauthAccount":{"emailAddress":"old@example.org"},"projects":{"a":true}}),
    );
    let original = json!({"claudeAiOauth":{"accessToken":"original"}});
    let fresh = json!({"claudeAiOauth":{"accessToken":"other"}});
    put(&accounts.live, original.clone());
    let rows = accounts.run(import(fresh.clone())).await.unwrap();
    let id = rows.iter().find(|e| !e.active).unwrap().id.clone();
    let pending = accounts.vault.with_extension("pending");
    fs::write(&pending, &id).unwrap();
    accounts.run(Action::List).await.unwrap();
    assert_eq!(read(&accounts.live), original);
    assert_eq!(
        read(&profile)["oauthAccount"]["emailAddress"],
        "old@example.org"
    );
    fs::write(&pending, &id).unwrap();
    put(&accounts.live, fresh);
    accounts.run(Action::List).await.unwrap();
    assert_eq!(read(&profile), json!({"projects":{"a":true}}));
    assert!(!pending.exists());
}

#[tokio::test]
async fn concurrent_mutations_do_not_overwrite_the_cli_or_a_newer_account_collection() {
    let (_dir, accounts) = fixture(Tool::Codex);
    let _guard = storage::lock(&accounts.vault.with_extension("lock")).unwrap();
    assert_eq!(
        accounts
            .run(import(codex("one", "first")))
            .await
            .unwrap_err(),
        Failure::Busy
    );
    assert!(!accounts.vault.exists());
    let snapshot = Snapshot::read(&accounts).unwrap();
    let outside = codex("external", "other");
    put(&accounts.live, outside.clone());
    let entry = format::entries(Tool::Codex, &codex("new", "next"), None, true)
        .unwrap()
        .remove(0);
    assert_eq!(
        snapshot.activate(&accounts, &entry).unwrap_err(),
        Failure::Conflict
    );
    assert_eq!(read(&accounts.live), outside);
}

fn fake_login(parent: &Path, success: bool) -> std::path::PathBuf {
    let path = parent.join(if cfg!(windows) { "codex.cmd" } else { "codex" });
    let code = if success { 0 } else { 1 };
    if cfg!(windows) {
        fs::write(&path, format!("@echo off\r\nif not \"%1\"==\"login\" exit /b 12\r\nif \"%CODEX_HOME%\"==\"\" exit /b 13\r\necho {{\"OPENAI_API_KEY\":\"synthetic-login-key\"}} > \"%CODEX_HOME%\\auth.json\"\r\nexit /b {code}\r\n")).unwrap();
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::write(&path,format!("#!/bin/sh\nset -eu\ntest \"$1\" = login\necho '{{\"OPENAI_API_KEY\":\"synthetic-login-key\"}}' > \"$CODEX_HOME/auth.json\"\nexit {code}\n")).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
    }
    path
}

#[tokio::test]
async fn failed_or_missing_login_does_not_replace_an_existing_session_even_if_a_file_was_written() {
    let (dir, accounts) = fixture(Tool::Codex);
    let old = codex("one", "old");
    put(&accounts.live, old.clone());
    let missing = dir.path().join("no-such-login");
    assert!(accounts
        .login_with(&missing, tokio::sync::mpsc::channel(1).0)
        .await
        .is_err());
    let bad = fake_login(dir.path(), false);
    assert_eq!(
        accounts
            .login_with(&bad, tokio::sync::mpsc::channel(1).0)
            .await
            .unwrap_err(),
        Failure::LoginFailed
    );
    assert_eq!(read(&accounts.live), old);
    let rows = accounts.run(Action::List).await.unwrap();
    assert_eq!(rows.len(), 1);
    assert!(!rows[0].saved);
}

#[tokio::test]
async fn completing_official_login_selects_the_new_session_and_keeps_the_previous_one() {
    let (dir, accounts) = fixture(Tool::Codex);
    let old = codex("one", "old");
    put(&accounts.live, old.clone());
    let ok = fake_login(dir.path(), true);
    let rows = accounts
        .login_with(&ok, tokio::sync::mpsc::channel(1).0)
        .await
        .unwrap();
    assert_eq!(rows.len(), 2);
    assert!(rows[0].active && rows[0].api_key && rows[0].saved);
    assert_eq!(
        read(&accounts.live)["OPENAI_API_KEY"],
        "synthetic-login-key"
    );
    assert!(!serde_json::to_string(&rows)
        .unwrap()
        .contains("synthetic-login-key"));
    accounts
        .run(Action::Switch {
            id: rows[1].id.clone(),
        })
        .await
        .unwrap();
    assert_eq!(read(&accounts.live), old);
}

#[test]
fn the_management_api_accepts_only_account_operations_and_never_a_server_side_path() {
    assert!(serde_json::from_value::<Tool>(json!("cursor")).is_err());
    assert!(
        serde_json::from_value::<Action>(json!({"action":"import","path":"some-file.json"}))
            .is_err()
    );
    assert!(
        serde_json::from_value::<Action>(json!({"action":"login","command":"anything"})).is_err()
    );
    assert!(serde_json::from_value::<Action>(json!({"action":"login"})).is_ok());
}

#[cfg(unix)]
#[tokio::test]
async fn account_and_cli_files_are_private_on_unix() {
    use std::os::unix::fs::PermissionsExt;
    let (_home, accounts) = fixture(Tool::Codex);
    let id = accounts.run(import(codex("new", "one"))).await.unwrap()[0]
        .id
        .clone();
    accounts.run(Action::Switch { id }).await.unwrap();
    for path in [&accounts.vault, &accounts.live] {
        assert_eq!(
            fs::metadata(path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
}

#[tokio::test]
async fn go_keys_connect_immediately_and_never_replace_other_opencode_providers() {
    let (_other, codex) = fixture(Tool::Codex);
    let (_root, accounts) = fixture(Tool::Opencode);
    let other = json!({"type":"api","key":"original"});
    put(
        &accounts.live,
        json!({"openai": other, "opencode-go":{"type":"api","key":"old-go"}}),
    );
    let connect = |provider: &str, key: &str| {
        serde_json::from_value::<Action>(json!({"action":"connect","provider":provider,"key":key}))
            .expect("OpenCode should accept the Go key directly")
    };
    let rows = accounts
        .run(connect("opencode-go", "synthetic-go"))
        .await
        .unwrap();
    let selected = rows
        .iter()
        .find(|row| row.provider == "opencode-go" && row.active)
        .unwrap();
    assert!(selected.saved && selected.api_key);
    assert_eq!(
        selected.plan_label, None,
        "a raw key does not prove the subscription tier"
    );
    let previous = rows.iter().find(|row| !row.active).unwrap().id.clone();
    let live = read(&accounts.live);
    assert_eq!(live["openai"], other);
    assert_eq!(
        live["opencode-go"],
        json!({"type":"api","key":"synthetic-go"})
    );
    assert!(!serde_json::to_string(&rows)
        .unwrap()
        .contains("synthetic-go"));
    assert!(codex
        .run(connect("opencode-go", "synthetic-go"))
        .await
        .is_err());
    for (provider, key) in [
        ("invalid/provider", "test"),
        ("opencode-go", "invalid key"),
        ("opencode-go", ""),
    ] {
        assert!(accounts.run(connect(provider, key)).await.is_err());
        assert_eq!(read(&accounts.live), live);
    }
    accounts.run(Action::Switch { id: previous }).await.unwrap();
    assert_eq!(read(&accounts.live)["opencode-go"]["key"], "old-go");
    let imported = accounts
        .run(import(
            json!({"opencode-go":{"type":"api","key":"pro","metadata":{"plan":"go_plus"}}}),
        ))
        .await
        .unwrap();
    assert!(imported
        .iter()
        .any(|row| row.plan_label.as_deref() == Some("OpenCode Go Plus")));
}

#[tokio::test]
async fn opencode_console_switches_workspaces_without_copying_tokens_or_changing_auth_json() {
    use sqlx::{sqlite::SqliteConnectOptions, Connection, SqliteConnection};
    let (_root, accounts) = fixture(Tool::Opencode);
    let providers = json!({"opencode-go":{"type":"api","key":"saved-go"}});
    put(&accounts.live, providers.clone());
    let db = accounts.live.with_file_name("opencode.db");
    let mut conn = SqliteConnection::connect_with(
        &SqliteConnectOptions::new()
            .filename(&db)
            .create_if_missing(true),
    )
    .await
    .unwrap();
    sqlx::raw_sql("
        CREATE TABLE account(id TEXT PRIMARY KEY, email TEXT NOT NULL, url TEXT NOT NULL, access_token TEXT NOT NULL, refresh_token TEXT NOT NULL, token_expiry INTEGER, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);
        CREATE TABLE account_state(id INTEGER PRIMARY KEY, active_account_id TEXT REFERENCES account(id) ON DELETE SET NULL, active_org_id TEXT);
        INSERT INTO account VALUES('a','one@example.org','https://opencode.ai/console','private-one','refresh-a',123,1,2),('b','two@example.org','https://opencode.ai/console','private-two','refresh-b',124,1,2);
        INSERT INTO account_state VALUES(1,'a','org-one');").execute(&mut conn).await.unwrap();
    let rows = accounts.run(Action::List).await.unwrap();
    let first = rows
        .iter()
        .find(|r| r.name == "one@example.org")
        .expect("show the current OpenCode account");
    assert!(first.active && !first.api_key);
    let id = first.id.clone();
    accounts.run(Action::Save { id: id.clone() }).await.unwrap();
    sqlx::query(
        "UPDATE account_state SET active_account_id='b', active_org_id='org-two' WHERE id=1",
    )
    .execute(&mut conn)
    .await
    .unwrap();
    let rows = accounts
        .run(Action::Switch { id: id.clone() })
        .await
        .unwrap();
    let old = rows.iter().find(|r| r.name == "two@example.org").unwrap();
    assert!(old.saved && !old.active);
    let state = sqlx::query_as::<_, (String, String)>(
        "SELECT active_account_id,active_org_id FROM account_state WHERE id=1",
    )
    .fetch_one(&mut conn)
    .await
    .unwrap();
    assert_eq!(state, ("a".into(), "org-one".into()));
    assert_eq!(read(&accounts.live), providers);
    let saved = serde_json::to_string(&storage::load(&accounts.vault).unwrap()).unwrap();
    assert!(!saved.contains("private-") && !saved.contains("refresh-"));
    sqlx::query("DELETE FROM account WHERE id='b'")
        .execute(&mut conn)
        .await
        .unwrap();
    assert!(
        accounts
            .run(Action::Switch { id: old.id.clone() })
            .await
            .is_err(),
        "a logged-out account cannot be revived"
    );
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT active_account_id FROM account_state WHERE id=1")
            .fetch_one(&mut conn)
            .await
            .unwrap(),
        "a"
    );
    assert_eq!(read(&accounts.live), providers);
}

#[cfg(windows)]
#[tokio::test]
async fn opencode_sign_in_uses_the_official_console_and_requires_a_completed_login() {
    use sqlx::{sqlite::SqliteConnectOptions, Connection, SqliteConnection};
    let (root, accounts) = fixture(Tool::Opencode);
    let db = root.path().join("mock login.db");
    let mut conn = SqliteConnection::connect_with(
        &SqliteConnectOptions::new()
            .filename(&db)
            .create_if_missing(true),
    )
    .await
    .unwrap();
    sqlx::raw_sql("
      CREATE TABLE account(id TEXT PRIMARY KEY, email TEXT NOT NULL, url TEXT NOT NULL, access_token TEXT NOT NULL, refresh_token TEXT NOT NULL, token_expiry INTEGER, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);
      CREATE TABLE account_state(id INTEGER PRIMARY KEY, active_account_id TEXT REFERENCES account(id) ON DELETE SET NULL, active_org_id TEXT);
      INSERT INTO account VALUES('test','test@example.org','https://opencode.ai/console','private-oauth','private-refresh',123,1,2);
      INSERT INTO account_state VALUES(1,'test','org1');").execute(&mut conn).await.unwrap();
    conn.close().await.unwrap();
    let go = json!({"opencode-go":{"type":"api","key":"keep"}});
    put(&accounts.live, go.clone());
    let cmd = root.path().join("OpenCode CLI.cmd");
    let run = |write: bool| {
        let update = if write {
            format!(
                "copy /y \"{}\" \"%XDG_DATA_HOME%\\opencode\\opencode.db\" >nul\r\n",
                db.display()
            )
        } else {
            String::new()
        };
        fs::write(&cmd,format!("@echo off\r\nif not \"%*\"==\"console login\" exit /b 23\r\nif \"%XDG_DATA_HOME%\"==\"\" exit /b 21\r\necho Go to: https://opencode.ai/console/device?user_code=TEST-1234^&client_id=opencode-cli\r\n{update}exit /b 0\r\n")).unwrap();
    };
    run(true);
    let (tx, mut rx) = tokio::sync::mpsc::channel(1);
    let rows = accounts.login_with(&cmd, tx).await.unwrap();
    assert!(rows
        .iter()
        .any(|r| r.active && r.saved && r.name == "test@example.org"));
    assert_eq!(
        rx.try_recv().unwrap(),
        "https://opencode.ai/console/device?user_code=TEST-1234&client_id=opencode-cli"
    );
    assert_eq!(read(&accounts.live), go);
    run(false);
    let (tx, _rx) = tokio::sync::mpsc::channel(1);
    assert_eq!(
        accounts.login_with(&cmd, tx).await.unwrap_err(),
        Failure::LoginFailed
    );
    assert_eq!(read(&accounts.live), go);
}

#[tokio::test]
async fn only_the_active_go_key_can_confirm_its_plan_and_three_usage_windows() {
    use axum::{
        http::{HeaderMap, StatusCode},
        routing::get,
        Json, Router,
    };
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    let calls = Arc::new(AtomicUsize::new(0));
    let count = calls.clone();
    let app=Router::new().route("/usage",get(move |headers:HeaderMap|async move {
        count.fetch_add(1,Ordering::Relaxed);
        assert_eq!(headers["authorization"],"Bearer go-test-only");
        Json(json!({"usage":{
            "rolling":{"status":"ok","percent":18,"resetsAt":"2027-01-01T00:00:00Z"},
            "weekly":{"status":"rate-limited","percent":100,"resetsAt":"2027-01-05T00:00:00Z"},
            "monthly":{"status":"ok","percent":35,"resetsAt":"2027-01-30T00:00:00Z"}
        }}))
    })).route("/deny",get(||async{ StatusCode::FORBIDDEN }))
        .route("/invalid",get(||async{ Json(json!({"usage":{"weekly":{"percent":-1}}})) }))
        .route("/redirect",get(||async{ axum::response::Redirect::temporary("/usage") }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let (_dir, accounts) = fixture(Tool::Opencode);
    let live = json!({"opencode-go":{"type":"api","key":"go-test-only"},"openai":{"type":"api","key":"private-other"}});
    put(&accounts.live, live.clone());
    let rows = accounts.run(Action::List).await.unwrap();
    let id = rows
        .iter()
        .find(|r| r.provider == "opencode-go")
        .unwrap()
        .id
        .clone();
    let other = &rows.iter().find(|r| r.provider == "openai").unwrap().id;
    accounts.run(Action::Save { id: id.clone() }).await.unwrap();
    let url = format!("{base}/usage");
    assert!(accounts
        .go_usage_from("official", Some(other), &url)
        .await
        .is_none());
    let quota = accounts
        .go_usage_from("official", Some(&id), &url)
        .await
        .unwrap();
    assert_eq!(quota.plan_label.as_deref(), Some("OpenCode Go"));
    assert_eq!(
        quota
            .windows
            .iter()
            .map(|w| (w.label.as_str(), w.remaining_percent as i32))
            .collect::<Vec<_>>(),
        vec![("5h", 82), ("weekly", 0), ("monthly", 65)]
    );
    assert_eq!(
        quota.windows[0].reset_at.as_deref(),
        Some("2027-01-01T00:00:00Z")
    );
    assert_eq!(
        accounts
            .run(Action::List)
            .await
            .unwrap()
            .iter()
            .find(|r| r.id == id)
            .unwrap()
            .plan_label
            .as_deref(),
        Some("OpenCode Go")
    );
    for path in ["redirect", "invalid", "deny"] {
        let rejected = accounts
            .go_usage_from("official", Some(&id), &format!("{base}/{path}"))
            .await
            .unwrap();
        assert!(rejected.plan_label.is_none() && rejected.windows.is_empty());
        assert!(!serde_json::to_string(&rejected)
            .unwrap()
            .contains("go-test-only"));
    }
    assert_eq!(read(&accounts.live), live);
    assert!(
        accounts
            .run(Action::List)
            .await
            .unwrap()
            .iter()
            .all(|row| row.plan_label.is_none()),
        "a denied key must lose its cached paid status"
    );
    put(
        &accounts.live,
        json!({"opencode":{"type":"api","key":"not-go"}}),
    );
    assert!(accounts
        .go_usage_from("official", None, &url)
        .await
        .is_none());
    assert_eq!(calls.load(Ordering::Relaxed), 1);
    server.abort();
}
