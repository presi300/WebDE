//! The user's folders, and that the help and the manual page are whole.

use super::*;

#[test]
fn user_dirs() {
    let home = Path::new("/home/ana");
    let text = "# made by xdg-user-dirs\nXDG_MUSIC_DIR=\"$HOME/\"\nXDG_PICTURES_DIR=\"$HOME/Снимки\"\nXDG_VIDEOS_DIR=\"/data/video\"\n";
    assert_eq!(user_dir(text, "XDG_PICTURES_DIR", home), Some(home.join("Снимки")));
    assert_eq!(user_dir(text, "XDG_VIDEOS_DIR", home), Some("/data/video".into()));
    assert_eq!(user_dir(text, "XDG_MUSIC_DIR", home), None, "off: the home folder itself");
    assert_eq!(user_dir(text, "XDG_DESKTOP_DIR", home), None);
}

/// Every option is under a heading and in the manual page, with its variable.
#[test]
fn the_manual_page_has_every_option() {
    let cmd = Cli::command();
    let page = man::page(&cmd);
    for arg in cmd.get_arguments().filter(|a| !a.is_hide_set() && !a.is_positional()) {
        let long = arg.get_long().unwrap();
        assert!(arg.get_help_heading().is_some(), "--{long} has no heading");
        assert!(page.contains(&format!("\\fB\\-\\-{}\\fR", long.replace('-', "\\-"))), "--{long} is missing");
        if let Some(env) = arg.get_env() {
            assert!(page.contains(env.to_str().unwrap()), "{env:?} is missing");
        }
    }
    assert!(!page.contains("kiosk\\-token"), "hidden options stay hidden");
    assert!(page.contains("Default: 127.0.0.1:8080.") && !page.contains("[default:"));
}

/// The guide's tables have every option, too, and so does the manual's page.
#[test]
fn the_guide_has_every_option() {
    let pages = [
        ("docs/guide/options.md", include_str!("../../docs/guide/options.md")),
        ("manual/settings/file.md", include_str!("../../manual/settings/file.md")),
    ];
    for arg in Cli::command().get_arguments().filter(|a| !a.is_hide_set() && !a.is_positional()) {
        let long = arg.get_long().unwrap();
        for (name, page) in pages.iter().filter(|_| !["help", "version"].contains(&long)) {
            assert!(page.contains(&format!("--{long}")), "--{long} isn't in {name}");
        }
    }
}

#[test]
fn help_fits_a_terminal() {
    let help = man::for_terminal(Cli::command()).render_long_help().to_string();
    for line in help.lines() {
        assert!(line.chars().count() <= 100, "too long: {line}");
    }
}
