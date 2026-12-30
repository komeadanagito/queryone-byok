//! Builds bounded read-only change previews from the tool event, never from the current working tree.
use std::time::Duration;

use serde::Serialize;
use similar::{DiffTag, TextDiff};

use super::ToolView;

const PREVIEW_BYTES: usize = 8 * 1024;
const MAX_FILES: usize = 32;
const MAX_DIFF_INPUT: usize = 256 * 1024;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(in crate::remote) struct FileChange {
    pub path: String,
    diff: String,
    // Replacement snippets have no trustworthy file offsets.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    fragment: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    truncated: bool,
}

impl ToolView {
    pub(in crate::remote) fn patch(&mut self, path: &str, diff: &str) {
        self.preview(path, diff, false, false);
    }

    pub(in crate::remote) fn repeat_preview(&mut self, change: &FileChange) {
        self.preview(
            &change.path,
            &change.diff,
            change.fragment,
            change.truncated,
        );
    }

    pub(in crate::remote) fn compare(
        &mut self,
        path: &str,
        old: &str,
        new: &str,
        fragment: bool,
    ) -> Option<(i32, i32)> {
        if old == new {
            return Some((0, 0));
        }
        if old.len() + new.len() > MAX_DIFF_INPUT || self.remaining() == 0 {
            self.preview(path, "", fragment, true);
            return None;
        }
        let changes = TextDiff::configure()
            .timeout(Duration::from_millis(30))
            .diff_lines(old, new);
        let diff = changes
            .unified_diff()
            .context_radius(2)
            .missing_newline_hint(false)
            .to_string();
        self.preview(path, &diff, fragment, false);
        let mut added = 0;
        let mut removed = 0;
        for op in changes.ops().iter().filter(|op| op.tag() != DiffTag::Equal) {
            added += op.new_range().len() as i32;
            removed += op.old_range().len() as i32;
        }
        Some((added, removed))
    }

    fn remaining(&self) -> usize {
        if self.changes.len() >= MAX_FILES {
            return 0;
        }
        PREVIEW_BYTES.saturating_sub(self.changes.iter().map(|c| c.diff.len()).sum())
    }

    fn preview(&mut self, path: &str, diff: &str, fragment: bool, truncated: bool) {
        if path.is_empty() {
            return;
        }
        if self.changes.len() >= MAX_FILES {
            self.omitted += 1;
            return;
        }
        let end = diff.floor_char_boundary(self.remaining().min(diff.len()));
        self.changes.push(FileChange {
            path: path.into(),
            diff: diff[..end].into(),
            fragment,
            truncated: truncated || end < diff.len(),
        });
    }
}
