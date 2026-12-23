//! The agent programs the chat knows by name, and where they're looked for.
//! Any other that speaks the Agent Client Protocol can be given as a command.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use super::install;

pub(super) struct Known {
    /// What the list of programs calls it (install.rs).
    pub id: &'static str,
    pub name: &'static str,
    /// What speaks the protocol, and with which arguments.
    pub program: &'static str,
    args: &'static str,
    /// The program itself, where another one speaks the protocol for it.
    speaks_for: Option<&'static str>,
    /// What logs in to it, in a terminal.
    login: (&'static str, &'static str),
}

pub(super) const KNOWN: &[Known] = &[
    Known { id: "claude-acp", name: "Claude Code", program: "claude-agent-acp", args: "", speaks_for: Some("claude"), login: ("claude", "auth login") },
    Known { id: "codex-acp", name: "Codex", program: "codex-acp", args: "", speaks_for: Some("codex"), login: ("codex", "login") },
    // (These two ask by themselves when they're started.)
    Known { id: "github-copilot-cli", name: "Copilot CLI", program: "copilot", args: "--acp --stdio", speaks_for: None, login: ("copilot", "") },
    Known { id: "gemini", name: "Gemini CLI", program: "gemini", args: "--acp", speaks_for: None, login: ("gemini", "") },
    Known { id: "goose", name: "Goose", program: "goose", args: "acp", speaks_for: None, login: ("goose", "configure") },
    Known { id: "opencode", name: "OpenCode", program: "opencode", args: "acp", speaks_for: None, login: ("opencode", "auth login") },
];

/// Where these programs' installers put them, in the home folder. A server
/// started by systemd or a login screen often doesn't have them in its PATH.
const HOME_BINS: &[&str] = &[".local/bin", ".npm-global/bin", ".bun/bin", ".opencode/bin", ".cargo/bin"];

/// The server's PATH, and those.
fn own_path() -> Vec<PathBuf> {
    let own = std::env::var_os("PATH").unwrap_or_default();
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let more = home.iter().flat_map(|h| HOME_BINS.iter().map(move |b| h.join(b)));
    std::env::split_paths(&own).chain(more).collect()
}

/// The PATH programs are looked for in, and get: also those WebDE installed,
/// after the user's own.
pub(super) fn path() -> OsString {
    std::env::join_paths(own_path().into_iter().chain(install::bins())).unwrap_or_else(|_| std::env::var_os("PATH").unwrap_or_default())
}

/// Whether a file is a program.
pub(super) fn runs(file: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    file.metadata().is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

fn find_in(folders: impl IntoIterator<Item = PathBuf>, program: &str) -> Option<PathBuf> {
    folders.into_iter().map(|d| d.join(program)).find(|p| runs(p))
}

/// Where a program is.
pub(super) fn find(program: &str) -> Option<PathBuf> {
    find_in(std::env::split_paths(&path()), program)
}

/// Whether it's on the machine without WebDE having installed it.
pub(super) fn elsewhere(k: &Known) -> bool {
    find_in(own_path(), k.program).is_some()
}

impl Known {
    pub fn command(&self) -> String {
        format!("{} {}", self.program, self.args).trim_end().into()
    }
}

/// What a command is called in the chat's words.
pub(super) fn name_of(command: &str) -> String {
    KNOWN.iter().find(|k| k.command() == command.trim()).map_or_else(|| "The program".into(), |k| k.name.into())
}

/// The programs there are, and those that lack what speaks the protocol for
/// them.
pub(in crate::server) fn found() -> Value {
    let (there, not): (Vec<&Known>, Vec<&Known>) = KNOWN.iter().partition(|k| find(k.program).is_some());
    let missing = not.iter().filter(|k| k.speaks_for.is_some_and(|p| find(p).is_some()));
    // (Its whole path: a session's PATH may not have it.)
    let login = |k: &Known| find(k.login.0).map(|p| format!("'{}' {}", p.to_string_lossy().replace('\'', r"'\''"), k.login.1).trim_end().to_string());
    json!({
        "found": there.iter().map(|k| json!({
            "name": k.name, "command": k.command(), "login": login(k),
            "installed": install::installed(k).filter(|_| !elsewhere(k)).map(|(version, _)| json!({"id": k.id, "version": version})),
        })).collect::<Vec<_>>(),
        "missing": missing.map(|k| json!({"name": k.name, "needs": k.program})).collect::<Vec<_>>(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commands_and_names() {
        assert_eq!(name_of("gemini --acp"), "Gemini CLI");
        assert_eq!(name_of("claude-agent-acp"), "Claude Code");
        assert_eq!(name_of("my-agent --acp"), "The program");
    }
}
