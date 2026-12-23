//! The agent programs the chat knows by name, and where they're looked for.
//! Any other that speaks the Agent Client Protocol can be given as a command.

use std::ffi::OsString;
use std::path::PathBuf;

use serde_json::{Value, json};

struct Known {
    name: &'static str,
    /// What speaks the protocol, and with which arguments.
    program: &'static str,
    args: &'static str,
    /// The program itself, where another one speaks the protocol for it.
    speaks_for: Option<&'static str>,
}

const KNOWN: &[Known] = &[
    Known { name: "Claude Code", program: "claude-agent-acp", args: "", speaks_for: Some("claude") },
    Known { name: "Codex", program: "codex-acp", args: "", speaks_for: Some("codex") },
    Known { name: "Copilot CLI", program: "copilot", args: "--acp --stdio", speaks_for: None },
    Known { name: "Gemini CLI", program: "gemini", args: "--acp", speaks_for: None },
    Known { name: "Goose", program: "goose", args: "acp", speaks_for: None },
    Known { name: "OpenCode", program: "opencode", args: "acp", speaks_for: None },
];

/// Where these programs' installers put them, in the home folder. A server
/// started by systemd or a login screen often doesn't have them in its PATH.
const HOME_BINS: &[&str] = &[".local/bin", ".npm-global/bin", ".bun/bin", ".opencode/bin", ".cargo/bin"];

/// The PATH programs are looked for in, and get: the server's, and those.
pub(super) fn path() -> OsString {
    let own = std::env::var_os("PATH").unwrap_or_default();
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let more = home.iter().flat_map(|h| HOME_BINS.iter().map(move |b| h.join(b)));
    std::env::join_paths(std::env::split_paths(&own).chain(more)).unwrap_or(own)
}

impl Known {
    fn command(&self) -> String {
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
    let path = path();
    let is_there = |program: &str| {
        use std::os::unix::fs::PermissionsExt;
        std::env::split_paths(&path).any(|d| d.join(program).metadata().is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0))
    };
    let (there, not): (Vec<&Known>, Vec<&Known>) = KNOWN.iter().partition(|k| is_there(k.program));
    let missing = not.iter().filter(|k| k.speaks_for.is_some_and(is_there));
    json!({
        "found": there.iter().map(|k| json!({"name": k.name, "command": k.command()})).collect::<Vec<_>>(),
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
