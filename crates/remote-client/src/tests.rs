//! Checks the asset boundary and the framing rules at both workspace entry points.
use super::*;
use axum::{body::Body, http::Request};
use tower::ServiceExt;

#[tokio::test]
async fn desktop_agent_loads_its_own_document_and_never_falls_through_to_the_dashboard() {
    let router = Router::new()
        .route("/__byok-api__/{*path}", get(|| async { "dashboard" }))
        .nest("/__byok-api__/api/remote/agent", assets::<()>(true));
    let get = |file: &str| {
        router.clone().oneshot(
            Request::get(format!("/__byok-api__/api/remote/agent/{file}"))
                .body(Body::empty())
                .unwrap(),
        )
    };

    let response = get("index.html?lang=zh-CN").await.unwrap();
    assert_eq!(response.status(), 200);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let html = std::str::from_utf8(&body).unwrap();
    assert!(html.contains("<title>QueryOne Remote</title>"), "{html}");
    for (suffix, mime) in [(".js", "text/javascript"), (".css", "text/css")] {
        let path = html
            .split('"')
            .filter_map(|s| s.strip_prefix("./"))
            .find(|s| s.ends_with(suffix))
            .expect("missing Agent entry asset");
        let response = get(path).await.unwrap();
        assert_eq!(response.status(), 200, "{path}");
        assert!(
            response.headers()["content-type"]
                .to_str()
                .unwrap()
                .starts_with(mime),
            "{path}"
        );
    }
    for path in ["missing.html", "assets/missing.js"] {
        assert_eq!(get(path).await.unwrap().status(), 404, "{path}");
    }
}

#[tokio::test]
async fn every_client_module_is_available_on_both_origins_without_exposing_the_api() {
    for desktop in [true, false] {
        let router = assets::<()>(desktop);
        let get = |path: &str| {
            router
                .clone()
                .oneshot(Request::get(path).body(Body::empty()).unwrap())
        };
        for (name, mime, text) in files() {
            assert!(!text.is_empty());
            let path = if name == "index.html" && !desktop {
                "/".to_owned()
            } else {
                format!("/{name}")
            };
            let response = get(&path).await.unwrap();
            assert_eq!(response.status(), 200, "{path}");
            assert_eq!(response.headers()["content-type"], mime);
            let policy = response.headers()["content-security-policy"]
                .to_str()
                .unwrap();
            assert!(policy.contains(if desktop {
                "frame-ancestors 'self'"
            } else {
                "frame-ancestors 'none'"
            }));
            assert_eq!(policy.contains("frame-src 'self'"), desktop);
            assert!(
                policy.contains("font-src 'self';"),
                "the IDE loads its bundled editor font locally"
            );
            assert!(policy.contains("img-src 'self' blob:"));
            assert_eq!(policy.contains("img-src 'self' blob: https:;"), desktop);
        }
        for path in ["/api/file", "/api/pair", "/ws", "/.env", "/src/lib.rs"] {
            assert_eq!(get(path).await.unwrap().status(), 404);
        }
        assert_eq!(get("/cursor.svg").await.unwrap().status(), 200);
        assert_eq!(get("/antigravity.svg").await.unwrap().status(), 200);
        assert_eq!(get("/jetbrains-mono-OFL.txt").await.unwrap().status(), 200);
        assert!(
            files().any(|(name, mime, _)| name.contains("jetbrains-mono") && mime == "font/woff2")
        );
    }
}

#[tokio::test]
async fn relay_home_has_an_isolated_entry_point_and_no_machine_or_auth_api() {
    let router = cloud::<()>();
    for path in [
        "/",
        "/connect/style.css",
        "/connect/cloud.js",
        "/connect/cloud.css",
        "/connect/icon-256.png",
    ] {
        let response = router
            .clone()
            .oneshot(Request::get(path).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), 200, "{path}");
        assert_eq!(response.headers()["cache-control"], "no-store");
        assert!(response.headers()["content-security-policy"]
            .to_str()
            .unwrap()
            .contains("frame-ancestors 'none'"));
    }
    for path in ["/connect/app.js", "/m/abc/", "/api/cloud/session", "/ws"] {
        let response = router
            .clone()
            .oneshot(Request::get(path).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), 404, "{path}");
    }
}
