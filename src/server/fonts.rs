//! The fonts installed on the server, for the page's list of fonts for apps
//! (Settings → Appearance), as fontconfig's `fc-list` knows them.

use std::process::Command;

/// Their families' names. None without `fc-list`.
pub fn families() -> Vec<String> {
    match Command::new("fc-list").args([":", "family"]).output() {
        Ok(out) => parse(&String::from_utf8_lossy(&out.stdout)),
        Err(e) => {
            tracing::warn!("the installed fonts: fc-list: {e}");
            Vec::new()
        }
    }
}

/// A line has a font's family, then other names for it (its weight as part of
/// the name, other languages), with commas between; `\` before what would
/// mean something in a pattern.
fn parse(text: &str) -> Vec<String> {
    let mut names: Vec<String> = text.lines().filter_map(|line| {
        let mut name = String::new();
        let mut chars = line.trim().chars();
        while let Some(c) = chars.next() {
            match c {
                ',' => break,
                '\\' => name.extend(chars.next()),
                c => name.push(c),
            }
        }
        // (macOS and icon fonts hide theirs with a dot.)
        (!name.is_empty() && !name.starts_with('.')).then_some(name)
    }).collect();
    names.sort_by_key(|n| n.to_lowercase());
    names.dedup();
    names
}

#[cfg(test)]
mod tests {
    #[test]
    fn families_once_each() {
        let text = "Noto Sans,Noto Sans Light\nAdwaita Sans\nNoto Sans\n.hidden\nSource Han\\-Sans\\, wide,源\n";
        assert_eq!(super::parse(text), ["Adwaita Sans", "Noto Sans", "Source Han-Sans, wide"]);
    }
}
