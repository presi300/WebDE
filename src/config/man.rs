//! The manual page, webde(1): written from the options themselves
//! (`Cli`, with what `--help` says), and the sections below. Packages make
//! the file with `webde --man`. Also what `--help` ends with, and its lines'
//! length.

use std::fmt::Write;

use clap::{Arg, Command};

/// The end of `--help`.
pub const AFTER_HELP: &str = "\
Options that take a BOOL turn a feature on or off: --tls=false turns off HTTPS.

Settings can also come from config.toml, environment variables and a file with
the system's defaults. The manual page explains which one takes precedence.

Examples:
  webde                                  Start WebDE at http://127.0.0.1:8080
  webde foot                             Open the terminal foot in new sessions
  webde --menuconfig                     Set WebDE up in a menu
  webde --login-link                     Log in with a browser on the server
  webde --login-link --device Laptop     Log in on another device
  webde --listen 0.0.0.0:8080            Serve WebDE on every network

For more, see the manual page: man webde";

/// How wide `--help`'s texts are. (clap wraps them itself only with another
/// dependency.)
const HELP_WIDTH: usize = 78;

const DESCRIPTION: &str = r"WebDE runs Linux apps on this computer, the server, and shows them in a web browser on any device. The whole desktop, with its windows, taskbar and menus, is a web page.
.PP
Without a command,
.B webde
starts the server, which runs until it is stopped. On its first start it prints a link for logging in. Each
.I APP
is a shell command that runs whenever a new session starts.
.PP
A session is a desktop with its own apps. Sessions keep running when the browser is closed and when WebDE restarts.";

/// After the options: (heading, text).
const SECTIONS: &[(&str, &str)] = &[
    ("SETTINGS", r"Settings come from the following places. Each one takes precedence over those before it:
.IP 1. 4
The built-in defaults.
.IP 2. 4
The system's defaults file
.RB ( \-\-defaults ).
.IP 3. 4
Environment variables.
.IP 4. 4
Your own settings in
.IR config.toml ,
which Settings in WebDE writes to.
.IP 5. 4
The command line, for one run.
.PP
The address, HTTPS and its certificate, the password file or hash and the shell's folder are an exception: if the defaults file or an environment variable sets them,
.I config.toml
can't change them.
.PP
Changes apply to new sessions. The address, HTTPS and the certificate change when WebDE restarts."),
    ("ENVIRONMENT", r"Most options can also be set with the environment variable named in their description. Any other setting can be set by its name in
.IR config.toml ,
in capitals and with two underscores between its parts:
.B WEBDE__STREAM__MAX_FPS=30
sets
.BR stream.max_fps .
WebDE also reads these variables:
.TP
.B WEBDE_PASSWORD
The WebDE password. WebDE removes it from the environment, so apps can't read it.
.TP
.B WEBDE_LOG_DIR
The folder for logs.
.TP
.B RUST_LOG
A detailed log filter, which replaces
.BR \-\-log\-level .
.TP
.B WEBDE_KIOSK_BROWSER
The browser that shows WebDE on the server's own screen, when WebDE is chosen on the login screen. The default is the first Chromium-based browser found.
.TP
.B WEBDE_HEADLESS
Set to 1 to start WebDE from the login screen without showing it on the server's own screen."),
    ("FILES", r".TP
.I ~/.config/webde/config.toml
Your own settings. Only settings that differ from the defaults are listed.
.TP
.I ~/.config/webde/shell.json
The desktop's appearance and layout.
.TP
.I ~/.config/webde/devices.json
The devices that are logged in. Deleting this file logs out every device.
.TP
.I ~/.local/state/webde/logs/
Logs and crash reports.
.TP
.I $XDG_RUNTIME_DIR/webde/
Sockets of the running sessions.
.PP
.I XDG_CONFIG_HOME
and
.I XDG_STATE_HOME
replace
.I ~/.config
and
.I ~/.local/state
if they are set."),
    ("EXIT STATUS", r".TP
.B 0
The command succeeded.
.TP
.B 1
WebDE or the command failed.
.TP
.B 2
An option or a setting is invalid."),
    ("EXAMPLES", r"Start WebDE for browsers on this computer:
.PP
.RS 4
.EX
webde
.EE
.RE
.PP
Serve WebDE on every network, and open a terminal in each new session:
.PP
.RS 4
.EX
webde \-\-listen 0.0.0.0:8080 foot
.EE
.RE
.PP
Log in on another device. This prints a link and a pairing code:
.PP
.RS 4
.EX
webde \-\-login\-link \-\-device Laptop
.EE
.RE
.PP
Limit the frame rate for one run:
.PP
.RS 4
.EX
webde \-\-set stream.max_fps=30
.EE
.RE"),
    ("SEE ALSO", r"The documentation and the source code:
.UR https://github.com/presi300/WebDE
.UE"),
];

/// `text` for roff: its special characters as themselves, hyphens as the
/// ASCII ones that options are typed with.
fn escape(text: &str) -> String {
    let text = text.replace('\\', "\\e").replace('-', "\\-").replace('~', "\\(ti").replace('^', "\\(ha").replace('’', "\\(cq");
    // (A line that begins with one of these would be a request.)
    if text.starts_with(['.', '\'']) { format!("\\&{text}") } else { text }
}

/// The options shown in help, by heading, in their order.
fn by_heading(cmd: &Command) -> Vec<(&str, Vec<&Arg>)> {
    let mut out: Vec<(&str, Vec<&Arg>)> = Vec::new();
    for arg in cmd.get_arguments().filter(|a| !a.is_hide_set() && !a.is_positional()) {
        let heading = arg.get_help_heading().unwrap_or("Options");
        match out.iter_mut().find(|(h, _)| *h == heading) {
            Some((_, args)) => args.push(arg),
            None => out.push((heading, vec![arg])),
        }
    }
    out
}

/// `-l, --listen ADDR:PORT`, in bold and italics.
fn usage(arg: &Arg) -> String {
    let names: Vec<String> = arg.get_short().map(|s| format!("\\-{s}")).into_iter()
        .chain(arg.get_long().map(|l| format!("\\-\\-{}", escape(l))))
        .map(|n| format!("\\fB{n}\\fR"))
        .collect();
    let mut out = names.join(", ");
    if arg.get_action().takes_values() {
        let value = arg.get_value_names().map(|v| v.join(" ")).unwrap_or_default();
        // A value that can be left out has to be joined on.
        let optional = arg.get_num_args().is_some_and(|n| n.min_values() == 0);
        let _ = if optional { write!(out, "[=\\fI{value}\\fR]") } else { write!(out, " \\fI{value}\\fR") };
    }
    out
}

/// What an option does, in a line, and its default.
fn summary(arg: &Arg) -> (String, Option<String>) {
    let help = arg.get_help().map(|h| h.to_string()).unwrap_or_default();
    match help.split_once(" [default: ") {
        Some((what, default)) => (what.into(), Some(default.trim_end_matches(']').into())),
        None => (help, None),
    }
}

/// An option: what it's called, does, takes and defaults to.
fn option(out: &mut String, arg: &Arg) {
    let (what, default) = summary(arg);
    let _ = writeln!(out, ".TP\n{}\n{}.", usage(arg), escape(&what));
    // (Its first paragraph is the summary again.)
    let long = arg.get_long_help().map(|h| h.to_string()).unwrap_or_default();
    for more in long.split("\n\n").skip(1) {
        let _ = writeln!(out, "{}", escape(&more.replace('\n', " ")));
    }
    if arg.get_action().takes_values() {
        let values: Vec<_> = arg.get_possible_values().into_iter().filter(|v| !v.is_hide_set()).collect();
        if values.iter().any(|v| v.get_help().is_some()) {
            let _ = writeln!(out, ".RS");
            for v in &values {
                let help = v.get_help().map(|h| format!("{}.", h.to_string().trim_end_matches('.'))).unwrap_or_default();
                let _ = writeln!(out, ".TP 12\n.B {}\n{}", escape(v.get_name()), escape(&help));
            }
            let _ = writeln!(out, ".RE\n.IP");
        } else if !values.is_empty() {
            let names: Vec<_> = values.iter().map(|v| format!("\\fB{}\\fR", escape(v.get_name()))).collect();
            let _ = writeln!(out, "One of {}.", names.join(", "));
        }
    }
    if let Some(d) = default {
        let _ = writeln!(out, ".br\nDefault: {}.", escape(&d));
    }
    if let Some(env) = arg.get_env() {
        let _ = writeln!(out, ".br\nEnvironment variable: \\fB{}\\fR.", env.to_string_lossy());
    }
}

/// The whole page, in roff.
pub fn page(cmd: &Command) -> String {
    let about = cmd.get_about().map(|a| a.to_string()).unwrap_or_default();
    let mut out = format!(".\\\" Made by webde --man.\n.TH WEBDE 1 \"\" \"WebDE {}\" \"WebDE\"\n", env!("CARGO_PKG_VERSION"));
    let _ = writeln!(out, ".SH NAME\nwebde \\- {}", escape(&about));
    let _ = writeln!(out, ".SH SYNOPSIS\n.B webde\n[\\fIOPTION\\fR]...\n[\\fIAPP\\fR]...\n.br\n.B webde\n\\fICOMMAND\\fR");
    let _ = writeln!(out, ".SH DESCRIPTION\n{DESCRIPTION}");
    let _ = writeln!(out, ".SH OPTIONS\nOptions that take a \\fIBOOL\\fR turn a feature on or off: \\fB\\-\\-tls=false\\fR turns off HTTPS. Without a value, they turn it on.");
    for (heading, args) in by_heading(cmd) {
        let _ = writeln!(out, ".SS {}", escape(heading));
        for arg in args {
            option(&mut out, arg);
        }
    }
    for (heading, text) in SECTIONS {
        let _ = writeln!(out, ".SH {heading}\n{text}");
    }
    out
}

/// `text` with its paragraphs broken into lines of up to `width`.
fn wrap(text: &str, width: usize) -> String {
    let paragraph = |p: &str| {
        let (mut out, mut len) = (String::new(), 0);
        for word in p.split_whitespace() {
            let n = word.chars().count();
            if len > 0 {
                let fits = len + 1 + n <= width;
                out.push(if fits { ' ' } else { '\n' });
                len = if fits { len + 1 } else { 0 };
            }
            out.push_str(word);
            len += n;
        }
        out
    };
    text.split("\n\n").map(paragraph).collect::<Vec<_>>().join("\n\n")
}

/// The options for a terminal. `-h` keeps to a line for each; `--help` has
/// the details in lines of a readable length, then the default and the
/// variable (its name only: a value can be long, or a secret).
pub fn for_terminal(cmd: Command) -> Command {
    cmd.mut_args(|a| {
        let (what, default) = summary(&a);
        // (Its first paragraph is the summary again.)
        let long = a.get_long_help().map(|h| h.to_string()).unwrap_or_default();
        let details = long.split_once("\n\n").map(|(_, rest)| format!("\n\n{rest}")).unwrap_or_default();
        // (Texts are indented by 10.)
        let mut text = wrap(&format!("{what}{details}"), HELP_WIDTH - 10);
        let facts: Vec<String> = default.map(|d| format!("Default: {d}")).into_iter()
            .chain(a.get_env().map(|e| format!("Environment variable: {}", e.to_string_lossy())))
            .collect();
        if !facts.is_empty() {
            let _ = write!(text, "\n\n{}", facts.join("\n"));
        }
        a.long_help(text).hide_env(true)
    })
}
