//! Keys by their names, as an AI assistant presses them: "ctrl+shift+t".

use crate::session::state::State;

/// evdev codes.
pub const ENTER: u32 = 28;
pub const TAB: u32 = 15;
const SHIFT: u32 = 42;
const ALTGR: u32 = 100;

/// Keys that are the same whatever the layout.
const NAMED: &[(&str, u32)] = &[
    ("ctrl", 29), ("control", 29), ("shift", SHIFT), ("alt", 56), ("option", 56), ("altgr", ALTGR),
    ("super", 125), ("meta", 125), ("win", 125), ("cmd", 125), ("command", 125),
    ("enter", ENTER), ("return", ENTER), ("tab", TAB), ("space", 57), ("esc", 1), ("escape", 1),
    ("backspace", 14), ("delete", 111), ("del", 111), ("insert", 110),
    ("home", 102), ("end", 107), ("pageup", 104), ("page_up", 104), ("pagedown", 109), ("page_down", 109),
    ("up", 103), ("down", 108), ("left", 105), ("right", 106), ("menu", 127), ("printscreen", 99), ("pause", 119),
    ("capslock", 58), ("f1", 59), ("f2", 60), ("f3", 61), ("f4", 62), ("f5", 63), ("f6", 64), ("f7", 65), ("f8", 66),
    ("f9", 67), ("f10", 68), ("f11", 87), ("f12", 88),
];
/// Characters that can't be written as themselves here.
const CHARS: &[(&str, char)] = &[("plus", '+'), ("minus", '-')];

/// One key's name.
#[derive(Debug, PartialEq)]
enum Key {
    Named(u32),
    Char(char),
}

fn key(name: &str) -> Option<Key> {
    let lower = name.to_lowercase();
    if let Some((_, code)) = NAMED.iter().find(|(n, _)| *n == lower.trim_start_matches("arrow")) {
        return Some(Key::Named(*code));
    }
    if let Some((_, c)) = CHARS.iter().find(|(n, _)| *n == lower) {
        return Some(Key::Char(*c));
    }
    let mut chars = name.chars();
    chars.next().filter(|_| chars.next().is_none()).map(Key::Char)
}

/// "ctrl+k ctrl+s" as its presses, each the keys held together.
fn read(text: &str) -> Result<Vec<Vec<Key>>, String> {
    let press = |p: &str| -> Result<Vec<Key>, String> {
        // ("+" by itself, and "ctrl++".)
        let (rest, plus) = match p.strip_suffix('+') {
            Some(rest) => (rest.strip_suffix('+').unwrap_or(rest), true),
            None => (p, false),
        };
        let names = rest.split('+').filter(|n| !n.is_empty());
        let mut keys = names.map(|n| key(n).ok_or_else(|| format!("There's no key called {n:?}. Keys are like \"ctrl+s\", \"Enter\", \"F5\", \"pagedown\"."))).collect::<Result<Vec<_>, _>>()?;
        if plus {
            keys.push(Key::Char('+'));
        }
        // "ctrl+S" is Ctrl and the S key.
        if keys.len() > 1 {
            for k in &mut keys {
                if let Key::Char(c) = k {
                    *c = c.to_lowercase().next().unwrap_or(*c);
                }
            }
        }
        Ok(keys)
    };
    text.split_whitespace().map(press).collect()
}

/// The evdev codes of each press, in the order they go down.
pub fn parse(state: &mut State, text: &str) -> Result<Vec<Vec<u32>>, String> {
    let mut out = Vec::new();
    for press in read(text)? {
        let mut codes = Vec::new();
        for k in press {
            match k {
                Key::Named(code) => codes.push(code),
                Key::Char(c) => {
                    let (code, level) = state.key_for(c).ok_or_else(|| format!("The keyboard layout has no key for {c:?}."))?;
                    codes.extend([(1, SHIFT), (2, ALTGR)].into_iter().filter(|(bit, m)| level & bit != 0 && !codes.contains(m)).map(|(_, m)| m).collect::<Vec<_>>());
                    codes.push(code);
                }
            }
        }
        out.push(codes);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_by_name() {
        assert_eq!(read("ctrl+S Enter").unwrap(), [vec![Key::Named(29), Key::Char('s')], vec![Key::Named(ENTER)]]);
        assert_eq!(read("Ctrl++").unwrap(), [[Key::Named(29), Key::Char('+')]]);
        assert_eq!(read("+").unwrap(), [[Key::Char('+')]]);
        assert_eq!(read("ArrowUp A ctrl+plus").unwrap(), [vec![Key::Named(103)], vec![Key::Char('A')], vec![Key::Named(29), Key::Char('+')]]);
        assert!(read("").unwrap().is_empty());
        assert!(read("ctrl+banana").is_err());
    }
}
