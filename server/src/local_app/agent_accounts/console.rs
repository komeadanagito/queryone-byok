//! Tracks OpenCode Console workspace selections without reading or duplicating its tokens.
use super::{Accounts, Entry, Failure, Result, Tool};
use serde_json::json;
use sqlx::{sqlite::SqliteConnectOptions, Connection, SqliteConnection};
use std::time::Duration;

const SERVER: &str = "https://opencode.ai/console";
const PROVIDER: &str = "OpenCode Console";

pub(super) fn is_console(entry: &Entry) -> bool {
    // OpenCode auth.json provider ids cannot contain spaces.
    entry.provider == PROVIDER
}

impl Accounts {
    async fn console_db(&self, read_only: bool) -> Result<SqliteConnection> {
        let options = SqliteConnectOptions::new()
            .filename(self.live.with_file_name("opencode.db"))
            .create_if_missing(false)
            .read_only(read_only)
            .busy_timeout(Duration::from_secs(2));
        SqliteConnection::connect_with(&options)
            .await
            .map_err(|_| Failure::Storage)
    }

    pub(super) async fn console_account(&self) -> Result<Option<Entry>> {
        if self.tool != Tool::Opencode || !self.live.with_file_name("opencode.db").try_exists()? {
            return Ok(None);
        }
        let mut db = self.console_db(true).await?;
        // OpenCode initializes the schema itself. Do not create or migrate its DB.
        let tables: i64=sqlx::query_scalar("SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('account','account_state')")
            .fetch_one(&mut db).await.map_err(|_|Failure::InvalidLive)?;
        if tables != 2 {
            return Ok(None);
        }
        let state = sqlx::query_as::<_, (String, String, Option<String>, i64, Option<i64>)>(
            "SELECT a.id, a.email, s.active_org_id, a.time_updated, a.token_expiry
               FROM account_state s JOIN account a ON a.id = s.active_account_id
              WHERE s.id = 1 AND a.url = ?",
        )
        .bind(SERVER)
        .fetch_optional(&mut db)
        .await
        .map_err(|_| Failure::InvalidLive)?;
        Ok(state.map(|(account, email, org, updated, expiry)| {
            let identity = format!("{account}\0{}", org.as_deref().unwrap_or_default());
            Entry::new(
                PROVIDER,
                json!({"account":account,"org":org,"updated":updated,"expiry":expiry}),
                false,
                &identity,
                Some(&email),
            )
        }))
    }

    pub(super) async fn select_console(
        &self,
        current: Option<&Entry>,
        target: &Entry,
    ) -> Result<()> {
        let mut db = self.console_db(false).await?;
        // A single conditional update retains any CLI refresh and cannot restore a
        // removed login or overwrite an intervening workspace switch.
        let account = target.data["account"].as_str().ok_or(Failure::Vault)?;
        let result = sqlx::query(
            "UPDATE account_state SET active_account_id=?, active_org_id=?
               WHERE id=1 AND active_account_id IS ? AND active_org_id IS ?
                 AND EXISTS(SELECT 1 FROM account WHERE id=? AND url=?)",
        )
        .bind(account)
        .bind(target.data["org"].as_str())
        .bind(current.and_then(|e| e.data["account"].as_str()))
        .bind(current.and_then(|e| e.data["org"].as_str()))
        .bind(account)
        .bind(SERVER)
        .execute(&mut db)
        .await
        .map_err(|_| Failure::Storage)?;
        if result.rows_affected() != 1 {
            return Err(Failure::Conflict);
        }
        Ok(())
    }
}
