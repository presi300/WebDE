//! Installing the chat's agent programs, when the user asks for one in
//! Settings: from the Agent Client Protocol's public list of them, into a
//! folder of WebDE's own (`$XDG_DATA_HOME/webde/agents/`), no root needed.
//!
//! WebDE doesn't bring any along: they're others' programs, some with terms
//! of their own, and big. Nothing is asked or loaded over the network before
//! the user looks for them, and nothing is updated by itself.
//!
//! A program is an archive, whose checksum the list has to give, or an npm
//! package, whose files npm checks (its install scripts don't run). It's put
//! together beside the one in use and takes its place once it's complete.
//! `curl`, `tar` and `npm` do the work: they're there, or the user is told.

use std::io::Read;
use std::os::unix::fs::DirBuilderExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::SystemTime;

use super::known::{self, KNOWN, Known};
use super::*;

/// The list, kept by the protocol's own project.
const LIST: &str = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
/// How long it's kept here: as long as its server says it may be.
const LIST_KEEP: Duration = Duration::from_secs(300);
/// The most it may be, in bytes (it's under 100 KB).
const LIST_MOST: &str = "8000000";
/// The most a program's archive may be, in bytes. The biggest is 250 MB.
const ARCHIVE_MOST: &str = "2000000000";
/// How often a running step is looked at.
const LOOK: Duration = Duration::from_millis(200);
/// A program just unpacked has this long to say its version.
const STARTS: Duration = Duration::from_secs(20);
/// Of what a tool says went wrong, the end of this many bytes is kept.
const ERRORS: usize = 4000;

/// What one is made of.
#[derive(Clone, Debug, PartialEq)]
enum Made {
    /// `bin`: where in it the program is.
    Archive { url: String, sha256: String, bin: PathBuf },
    Npm { package: String },
}

/// One that can be had, as the list has it.
#[derive(Clone)]
struct Offer {
    known: &'static Known,
    version: String,
    by: String,
    license: String,
    license_url: Option<String>,
    size: Option<u64>,
    /// Or why it can't be had here.
    made: Result<Made, String>,
}

/// The installation that runs, or the last one's end.
struct Job {
    known: &'static Known,
    step: &'static str,
    done: u64,
    size: Option<u64>,
    /// Some: it's over.
    end: Option<Result<(), String>>,
    cancel: Arc<AtomicBool>,
}

#[derive(Default)]
pub(in crate::server) struct Installs {
    offers: Mutex<Option<(Instant, Vec<Offer>)>>,
    job: Mutex<Option<Job>>,
}

/// Where they are. Each has a folder by its id in the list: `installed.json`
/// and `files/`.
fn folder() -> PathBuf {
    let data = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from);
    data.unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".local/share")).join("webde/agents")
}

/// One that's installed here: its version, and the folder its programs are in.
pub(super) fn installed(k: &Known) -> Option<(String, PathBuf)> {
    let own = folder().join(k.id);
    let about: Value = serde_json::from_slice(&std::fs::read(own.join("installed.json")).ok()?).ok()?;
    Some((about["version"].as_str()?.into(), own.join("files").join(about["bin"].as_str()?)))
}

/// The folders their programs are in, for the PATH.
pub(super) fn bins() -> Vec<PathBuf> {
    KNOWN.iter().filter_map(installed).map(|(_, bin)| bin).collect()
}

/// This machine, as the list calls it.
fn machine() -> String {
    let arch = std::env::consts::ARCH;
    let musl = !["/lib64", "/lib"].iter().any(|d| has_loader(d, "ld-linux")) && has_loader("/lib", "ld-musl");
    format!("linux-{arch}{}", if musl { "-musl" } else { "" })
}

fn has_loader(folder: &str, name: &str) -> bool {
    std::fs::read_dir(folder).into_iter().flatten().flatten().any(|e| e.file_name().to_string_lossy().starts_with(name))
}

/// Whether it's a plain word for a file's name or a command: no option, no
/// way out of a folder.
fn plain(s: &str, more: &str) -> bool {
    !s.is_empty() && s.len() < 200 && !s.starts_with(['-', '.', '/']) && !s.contains("..") && s.chars().all(|c| c.is_ascii_alphanumeric() || more.contains(c))
}

/// What the list says about one.
fn offer(k: &'static Known, a: &Value, machine: &str, npm: bool) -> Option<Offer> {
    let version = a["version"].as_str().filter(|v| plain(v, ".+-_"))?;
    let words = |v: &Value| v.as_str().unwrap_or_default().to_string();
    let archive = &a["distribution"]["binary"][machine];
    let package = a["distribution"]["npx"]["package"].as_str();
    let made = if let Some(url) = archive["archive"].as_str() {
        let sha256 = words(&archive["sha256"]).to_ascii_lowercase();
        let bin = words(&archive["cmd"]);
        let bin = Path::new(bin.trim_start_matches("./"));
        if !url.starts_with("https://") || sha256.len() != 64 || !sha256.chars().all(|c| c.is_ascii_hexdigit()) {
            Err("The list doesn’t include a checksum for it, so WebDE can’t verify the download.".into())
        } else if bin.file_name().is_none_or(|n| n != k.program) || !bin.components().all(|c| matches!(c, std::path::Component::Normal(_))) {
            Err("Its package format isn’t supported by this version of WebDE.".into())
        } else {
            Ok(Made::Archive { url: url.into(), sha256, bin: bin.parent().unwrap_or(Path::new("")).into() })
        }
    } else if let Some(package) = package.filter(|p| plain(p, "@/.+-_")) {
        if npm { Ok(Made::Npm { package: package.into() }) } else { Err("It needs Node.js with npm on the server.".into()) }
    } else {
        Err("It isn’t available for this type of computer.".into())
    };
    let by: Vec<&str> = a["authors"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    let license_url = a["license_url"].as_str().filter(|u| u.starts_with("https://")).map(String::from);
    Some(Offer { known: k, version: version.into(), by: by.join(", "), license: words(&a["license"]), license_url, size: None, made })
}

/// `curl`, only over HTTPS wherever it's sent on to.
fn curl(args: &[&str], url: &str) -> Command {
    let mut c = Command::new("curl");
    c.args(["--fail", "--silent", "--show-error", "--location", "--proto", "=https", "--proto-redir", "=https", "--connect-timeout", "20"]);
    c.args(args).arg("--").arg(url);
    c
}

/// A tool that can't be started, in words.
fn no_tool(cmd: &Command, e: &std::io::Error) -> String {
    let name = cmd.get_program().to_string_lossy();
    if e.kind() == std::io::ErrorKind::NotFound { format!("“{name}” isn’t installed on the server.") } else { format!("“{name}” can’t be started: {e}.") }
}

/// The last thing a tool said that isn't empty.
fn last_words(text: &str) -> &str {
    text.lines().map(str::trim).rfind(|l| !l.is_empty()).unwrap_or("it didn’t say why")
}

fn output(mut cmd: Command) -> Result<Vec<u8>, String> {
    let out = cmd.stdin(Stdio::null()).output().map_err(|e| no_tool(&cmd, &e))?;
    if out.status.success() { Ok(out.stdout) } else { Err(last_words(&String::from_utf8_lossy(&out.stderr)).into()) }
}

fn size_of(url: &str) -> Option<u64> {
    let head = output(curl(&["--head", "--max-time", "20"], url)).ok()?;
    // (Of each place it was sent on to: the last is the file's.)
    String::from_utf8_lossy(&head).lines().filter_map(|l| l.split_once(':')).rfind(|(k, _)| k.eq_ignore_ascii_case("content-length"))?.1.trim().parse().ok()
}

fn sha256_of(file: &Path) -> std::io::Result<String> {
    let mut sum = ring::digest::Context::new(&ring::digest::SHA256);
    let (mut file, mut part) = (std::fs::File::open(file)?, vec![0; 1 << 20]);
    loop {
        match file.read(&mut part)? {
            0 => break Ok(sum.finish().as_ref().iter().map(|b| format!("{b:02x}")).collect()),
            n => sum.update(&part[..n]),
        }
    }
}

/// Remove a folder of ours, if it's there.
fn clear(folder: &Path) -> Result<(), String> {
    match std::fs::remove_dir_all(folder) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("{} couldn’t be removed: {e}.", folder.display())),
        _ => Ok(()),
    }
}

impl Installs {
    /// What can be installed. Asks the network, unless it just did.
    fn offers(&self) -> Result<Vec<Offer>, String> {
        let mut kept = self.offers.lock().unwrap();
        if let Some((at, offers)) = &*kept
            && at.elapsed() < LIST_KEEP
        {
            return Ok(offers.clone());
        }
        let list = output(curl(&["--max-time", "30", "--max-filesize", LIST_MOST], LIST)).map_err(|e| format!("The list of programs can’t be loaded: {e}"))?;
        let list: Value = serde_json::from_slice(&list).map_err(|_| "The list of programs can’t be read.")?;
        let (machine, npm) = (machine(), known::find("npm").is_some() && known::find("node").is_some());
        let agents = || list["agents"].as_array().into_iter().flatten();
        let mut offers: Vec<Offer> = KNOWN.iter().filter_map(|k| offer(k, agents().find(|a| a["id"] == k.id)?, &machine, npm)).collect();
        thread::scope(|s| {
            for o in &mut offers {
                if let Ok(Made::Archive { url, .. }) = &o.made {
                    let url = url.clone();
                    let size = &mut o.size;
                    s.spawn(move || *size = size_of(&url));
                }
            }
        });
        *kept = Some((Instant::now(), offers.clone()));
        Ok(offers)
    }

    /// The same for the page.
    pub fn list(&self) -> Result<Value, String> {
        let one = |o: Offer| {
            json!({
                "id": o.known.id, "name": o.known.name, "version": o.version, "by": o.by, "license": o.license, "license_url": o.license_url,
                "size": o.size, "npm": matches!(o.made, Ok(Made::Npm { .. })), "problem": o.made.err(),
                "installed": installed(o.known).map(|(v, _)| v), "elsewhere": known::elsewhere(o.known),
            })
        };
        Ok(json!({"offers": self.offers()?.into_iter().map(one).collect::<Vec<_>>()}))
    }

    /// The installation that runs or ended last, for the page.
    pub fn job(&self) -> Value {
        self.job.lock().unwrap().as_ref().map_or(Value::Null, |j| {
            json!({
                "id": j.known.id, "name": j.known.name, "command": j.known.command(), "step": j.step, "done": j.done, "size": j.size,
                "ended": j.end.is_some(), "error": j.end.as_ref().and_then(|e| e.as_ref().err()),
            })
        })
    }

    fn at(&self, f: impl FnOnce(&mut Job)) {
        if let Some(j) = self.job.lock().unwrap().as_mut() {
            f(j);
        }
    }

    /// Stop the one that runs, if it's this. (Not once it's in place.)
    fn cancel(&self, id: &str) -> bool {
        let job = self.job.lock().unwrap();
        let runs = job.as_ref().filter(|j| j.known.id == id && j.end.is_none());
        runs.map(|j| j.cancel.store(true, Ordering::Relaxed)).is_some()
    }

    /// Run a step's tool to its end. `each`: now and then meanwhile.
    fn run(&self, mut cmd: Command, cancel: &AtomicBool, limit: Option<Duration>, each: impl Fn()) -> Result<(), String> {
        cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).process_group(0);
        let mut child = cmd.spawn().map_err(|e| no_tool(&cmd, &e))?;
        let group = child.id() as i32;
        let said = child.stderr.take().map(|mut err| {
            thread::spawn(move || {
                let (mut all, mut part) = (Vec::new(), [0; 4096]);
                while let Ok(n @ 1..) = err.read(&mut part) {
                    all.extend_from_slice(&part[..n]);
                    all.drain(..all.len().saturating_sub(ERRORS));
                }
                String::from_utf8_lossy(&all).into_owned()
            })
        });
        let began = Instant::now();
        let end = loop {
            match child.try_wait() {
                Ok(Some(status)) => break Ok(status.success()),
                Err(e) => break Err(e.to_string()),
                Ok(None) => {}
            }
            let late = limit.is_some_and(|l| began.elapsed() > l);
            if late || cancel.load(Ordering::Relaxed) {
                // SAFETY: a signal to the group just made for it.
                unsafe { libc::kill(-group, libc::SIGKILL) };
                let _ = child.wait();
                break Err(if late { "It took too long.".into() } else { "It was cancelled.".into() });
            }
            each();
            thread::sleep(LOOK);
        };
        let said = || said.and_then(|s| s.join().ok()).unwrap_or_default();
        match end {
            Ok(true) => Ok(()),
            Ok(false) => Err(last_words(&said()).into()),
            Err(e) => Err(e),
        }
    }

    /// Put it together in `new`. The folder its programs are in there.
    fn make(&self, k: &Known, made: &Made, new: &Path, cancel: &AtomicBool) -> Result<PathBuf, String> {
        let files = new.join("files");
        let io = |e: std::io::Error| format!("It can’t be written to {}: {e}.", new.display());
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(&files).map_err(io)?;
        match made {
            Made::Archive { url, sha256, bin } => {
                let archive = new.join("archive");
                let to = archive.to_string_lossy();
                // (Under 1 kB/s for a minute: it hangs.)
                let get = curl(&["--output", &to, "--max-filesize", ARCHIVE_MOST, "--speed-limit", "1000", "--speed-time", "60"], url);
                let so_far = || {
                    let done = archive.metadata().map_or(0, |m| m.len());
                    self.at(|j| j.done = done);
                };
                self.run(get, cancel, None, so_far).map_err(|e| format!("The download failed: {e}"))?;
                self.at(|j| j.step = "unpack");
                if sha256_of(&archive).map_err(io)? != *sha256 {
                    return Err("The download was discarded, because its checksum doesn’t match the one in the list.".into());
                }
                let mut tar = Command::new("tar");
                tar.arg("--extract").arg("--no-same-owner").arg("--file").arg(&archive).arg("--directory").arg(&files);
                self.run(tar, cancel, None, || {}).map_err(|e| format!("It can’t be unpacked: {e}"))?;
                std::fs::remove_file(&archive).map_err(io)?;
                let program = files.join(bin).join(k.program);
                if !known::runs(&program) {
                    return Err("Its package format isn’t supported by this version of WebDE.".into());
                }
                let mut version = Command::new(&program);
                version.arg("--version").current_dir(&files);
                self.run(version, cancel, Some(STARTS), || {})
                    .map_err(|e| format!("It was downloaded, but doesn’t start on this system: {e} On NixOS, turn on programs.nix-ld, or add its package from nixpkgs instead."))?;
                Ok(bin.clone())
            }
            Made::Npm { package } => {
                let cache = new.join("cache");
                let mut npm = Command::new(known::find("npm").ok_or("It needs Node.js with npm on the server.")?);
                npm.args(["install", "--ignore-scripts", "--engine-strict", "--omit=dev", "--no-audit", "--no-fund", "--no-update-notifier"]);
                npm.arg("--prefix").arg(&files).arg("--cache").arg(&cache).arg("--").arg(package).current_dir(&files).env("PATH", known::path());
                self.run(npm, cancel, None, || {}).map_err(|e| format!("npm couldn’t install it: {e}"))?;
                clear(&cache)?;
                let bin = PathBuf::from("node_modules/.bin");
                if known::runs(&files.join(&bin).join(k.program)) { Ok(bin) } else { Err("Its package format isn’t supported by this version of WebDE.".into()) }
            }
        }
    }
}

impl Chat {
    /// Install one, or its newer version, in the background: `job` says how
    /// it goes. `version`: the one the user was shown.
    pub(in crate::server) fn install(self: &Arc<Chat>, id: &str, version: &str) -> Result<(), String> {
        let offers = self.installs.offers()?;
        let offer = offers.into_iter().find(|o| o.known.id == id).ok_or("There’s no such program.")?;
        let made = offer.made?;
        if offer.version != version {
            return Err("A different version is available now. Reload the list and try again.".into());
        }
        let k = offer.known;
        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut job = self.installs.job.lock().unwrap();
            if job.as_ref().is_some_and(|j| j.end.is_none()) {
                return Err("Another program is being installed. Wait until it has finished.".into());
            }
            let step = if matches!(made, Made::Npm { .. }) { "npm" } else { "download" };
            *job = Some(Job { known: k, step, done: 0, size: offer.size, end: None, cancel: cancel.clone() });
        }
        let (chat, version) = (self.clone(), version.to_string());
        thread::spawn(move || {
            tracing::info!("chat: installing {} {version}", k.name);
            let new = folder().join(format!(".new-{}", k.id));
            let end = clear(&new).and_then(|()| chat.installs.make(k, &made, &new, &cancel)).and_then(|bin| chat.put_in_place(k, &version, &new, &bin));
            if let Err(e) = &end {
                tracing::warn!("chat: {} wasn't installed: {e}", k.name);
                let _ = clear(&new);
            }
            let mut job = chat.installs.job.lock().unwrap();
            if end.is_err() && cancel.load(Ordering::Relaxed) {
                *job = None;
            } else if let Some(j) = job.as_mut() {
                j.end = Some(end);
            }
        });
        Ok(())
    }

    fn put_in_place(&self, k: &Known, version: &str, new: &Path, bin: &Path) -> Result<(), String> {
        let when = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map_or(0, |t| t.as_secs());
        let io = |e: std::io::Error| format!("It can’t be put in place: {e}.");
        write_private(&new.join("installed.json"), json!({"version": version, "bin": bin, "installed": when}).to_string().as_bytes()).map_err(io)?;
        let (own, old) = (folder().join(k.id), folder().join(format!(".old-{}", k.id)));
        clear(&old)?;
        if own.exists() {
            std::fs::rename(&own, &old).map_err(io)?;
        }
        std::fs::rename(new, &own).map_err(io)?;
        // The one before may be at work: it's needed until that's done.
        if old.exists() {
            self.installs.at(|j| j.step = "wait");
            while !self.renew(&k.command()) {
                thread::sleep(LOOK);
            }
            clear(&old)?;
        }
        Ok(())
    }

    /// Remove one, or stop installing it. False: there's none.
    pub(in crate::server) fn uninstall(&self, id: &str) -> Result<bool, String> {
        if self.installs.cancel(id) {
            return Ok(true);
        }
        let Some(k) = KNOWN.iter().find(|k| k.id == id && installed(k).is_some()) else { return Ok(false) };
        self.end(&k.command());
        let old = folder().join(format!(".old-{}", k.id));
        clear(&old)?;
        std::fs::rename(folder().join(k.id), &old).map_err(|e| format!("It can’t be removed: {e}."))?;
        clear(&old)?;
        tracing::info!("chat: removed {}", k.name);
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_the_list_offers() {
        let k = KNOWN.iter().find(|k| k.id == "goose").unwrap();
        let sum = "AB".repeat(32);
        let with = |archive: &str, cmd: &str, sha256: &str| {
            let a = json!({"version": "1.2.3", "authors": ["Block", "Others"], "license": "MIT", "license_url": "javascript:x",
                "distribution": {"binary": {"linux-x86_64": {"archive": archive, "cmd": cmd, "sha256": sha256}}}});
            offer(k, &a, "linux-x86_64", false).unwrap()
        };
        let good = with("https://x/goose.tar.gz", "./bin/goose", &sum);
        assert_eq!(good.made, Ok(Made::Archive { url: "https://x/goose.tar.gz".into(), sha256: sum.to_lowercase(), bin: "bin".into() }));
        assert_eq!((good.by.as_str(), good.license_url), ("Block, Others", None));
        // Without a checksum, over plain HTTP, or another file.
        for (url, cmd, sum) in [("https://x/a", "./goose", ""), ("http://x/a", "./goose", sum.as_str()), ("https://x/a", "../goose", &sum), ("https://x/a", "/usr/bin/goose", &sum), ("https://x/a", "./sh", &sum)] {
            assert!(with(url, cmd, sum).made.is_err(), "{url} {cmd}");
        }
        let npm = |package: &str, npm: bool| offer(k, &json!({"version": "1", "distribution": {"npx": {"package": package}}}), "linux-x86_64", npm).unwrap().made;
        assert_eq!(npm("@a/goose@1.2.3", true), Ok(Made::Npm { package: "@a/goose@1.2.3".into() }));
        assert!(npm("@a/goose@1.2.3", false).unwrap_err().contains("Node.js"));
        for bad in ["--global", "../x", "a b", "file:/x", "/x"] {
            assert!(npm(bad, true).is_err(), "{bad}");
        }
        assert!(offer(k, &json!({"version": "../1"}), "linux-x86_64", true).is_none());
    }

    #[test]
    fn a_tools_last_words() {
        assert_eq!(last_words("warning\ncurl: (22) 404\n\n"), "curl: (22) 404");
        assert_eq!(last_words(""), "it didn’t say why");
    }
}
