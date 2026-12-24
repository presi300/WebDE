//! System monitor: the machine's load, every process, each disk, WebDE's
//! own numbers and each session's (bandwidth to its tabs, CPU and memory of
//! its compositor and apps), for the shell's System Monitor
//! (`GET /api/monitor`); and ending a process from it
//! (`POST /api/monitor/end`). Also what each session uses, for the
//! Sessions list (`GET /api/sessions/usage`).
//!
//! Rates are differences between two samples: the server keeps the last
//! one (the page asks every second while the monitor is open).

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use serde_json::{Value as Json, json};

/// Longest command line sent per process (for the tooltip and search).
const CMD_MAX: usize = 200;
/// Bytes per sector in /proc/diskstats (always 512, whatever the disk).
const SECTOR: u64 = 512;

/// Bytes through the server for one session: to its tabs, from them.
#[derive(Default)]
pub struct Traffic {
    pub down: AtomicU64,
    pub up: AtomicU64,
}

/// Traffic per session id.
#[derive(Default)]
pub struct Counters(Mutex<HashMap<String, std::sync::Arc<Traffic>>>);

impl Counters {
    pub fn for_session(&self, id: &str) -> std::sync::Arc<Traffic> {
        self.0.lock().unwrap().entry(id.to_string()).or_default().clone()
    }

    fn snapshot(&self) -> HashMap<String, (u64, u64)> {
        self.0.lock().unwrap().iter().map(|(k, t)| (k.clone(), (t.down.load(Ordering::Relaxed), t.up.load(Ordering::Relaxed)))).collect()
    }
}

struct Sample {
    at: Instant,
    /// Per CPU (index 0: all): (busy, total) jiffies.
    cpu: Vec<(u64, u64)>,
    /// Per process: (start time, utime + stime jiffies, bytes read and written).
    procs: HashMap<i32, (u64, u64, u64)>,
    net: (u64, u64),
    traffic: HashMap<String, (u64, u64)>,
    disks: HashMap<String, DiskStat>,
}

static LAST: Mutex<Option<Sample>> = Mutex::new(None);

/// Time spent so far (busy, all): all cores together, then each.
pub fn cpu_times() -> Vec<(u64, u64)> {
    let stat = std::fs::read_to_string("/proc/stat").unwrap_or_default();
    stat.lines()
        .filter(|l| l.starts_with("cpu"))
        .map(|l| {
            let v: Vec<u64> = l.split_whitespace().skip(1).filter_map(|x| x.parse().ok()).collect();
            let total: u64 = v.iter().take(8).sum();
            // idle + iowait
            let idle = v.get(3).copied().unwrap_or(0) + v.get(4).copied().unwrap_or(0);
            (total - idle.min(total), total)
        })
        .collect()
}

/// The CPU's model and its cores' average clock now (MHz).
fn cpu_info() -> (String, f64) {
    let info = std::fs::read_to_string("/proc/cpuinfo").unwrap_or_default();
    let mut model = String::new();
    let (mut sum, mut n) = (0.0, 0);
    for l in info.lines() {
        let Some((k, v)) = l.split_once(':') else { continue };
        match k.trim() {
            "model name" if model.is_empty() => model = v.trim().to_string(),
            "cpu MHz" => {
                if let Ok(m) = v.trim().parse::<f64>() {
                    sum += m;
                    n += 1;
                }
            }
            _ => {}
        }
    }
    (model, if n > 0 { sum / n as f64 } else { 0.0 })
}

/// Bytes received and sent by the machine's network interfaces (not
/// loopback).
fn net_bytes() -> (u64, u64) {
    let dev = std::fs::read_to_string("/proc/net/dev").unwrap_or_default();
    let (mut rx, mut tx) = (0, 0);
    for line in dev.lines().skip(2) {
        let Some((name, rest)) = line.split_once(':') else { continue };
        let name = name.trim();
        if name == "lo" || name.starts_with("veth") || name.starts_with("docker") || name.starts_with("br-") || name.starts_with("virbr") {
            continue;
        }
        let v: Vec<u64> = rest.split_whitespace().filter_map(|x| x.parse().ok()).collect();
        rx += v.first().copied().unwrap_or(0);
        tx += v.get(8).copied().unwrap_or(0);
    }
    (rx, tx)
}

fn meminfo() -> HashMap<String, u64> {
    std::fs::read_to_string("/proc/meminfo")
        .unwrap_or_default()
        .lines()
        .filter_map(|l| {
            let (k, v) = l.split_once(':')?;
            Some((k.to_string(), v.split_whitespace().next()?.parse().ok()?))
        })
        .collect()
}

struct Proc {
    ppid: i32,
    name: String,
    cmd: String,
    uid: u32,
    /// When it started (jiffies after boot): with the pid, which process
    /// this is (pids are reused).
    start: u64,
    cpu: u64,
    /// Bytes read and written (our own processes only: others' are
    /// private).
    io: u64,
    threads: u64,
    rss_kb: u64,
}

/// The fields of /proc/<pid>/stat after the name: (ppid, utime + stime,
/// threads, start time).
fn parse_stat(stat: &str) -> Option<(String, i32, u64, u64, u64)> {
    let (open, close) = (stat.find('(')?, stat.rfind(')')?);
    let f: Vec<&str> = stat.get(close + 2..)?.split(' ').collect();
    let num = |i: usize| f.get(i).and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
    Some((stat[open + 1..close].to_string(), f.get(1)?.parse().ok()?, num(11) + num(12), num(17), num(19)))
}

fn read_proc(pid: i32, me: u32, page_kb: u64) -> Option<Proc> {
    use std::os::unix::fs::MetadataExt;
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let (comm, ppid, cpu, threads, start) = parse_stat(&stat)?;
    let uid = std::fs::metadata(format!("/proc/{pid}")).ok()?.uid();
    let raw = std::fs::read(format!("/proc/{pid}/cmdline")).unwrap_or_default();
    // Kernel threads have no command line; they aren't anyone's programs.
    if raw.is_empty() && (ppid == 2 || pid == 2) {
        return None;
    }
    // The program's name from its command line (comm is cut at 15
    // characters); Nix wrappers' `.name-wrapped` is just `name`.
    let argv0 = raw.split(|&b| b == 0 || b == b' ').next().map(|a| String::from_utf8_lossy(a).into_owned()).unwrap_or_default();
    let base = argv0.rsplit('/').next().unwrap_or("").trim_start_matches('.').trim_end_matches("-wrapped").to_string();
    let name = if base.is_empty() { comm } else { base };
    let mut cmd: String = String::from_utf8_lossy(&raw).replace('\0', " ").trim_end().chars().take(CMD_MAX).collect();
    if uid != me {
        cmd.clear();
    }
    let io = if uid == me {
        std::fs::read_to_string(format!("/proc/{pid}/io"))
            .unwrap_or_default()
            .lines()
            .filter_map(|l| l.strip_prefix("read_bytes: ").or_else(|| l.strip_prefix("write_bytes: ")))
            .filter_map(|v| v.trim().parse::<u64>().ok())
            .sum()
    } else {
        0
    };
    let rss = std::fs::read_to_string(format!("/proc/{pid}/statm")).ok().and_then(|s| s.split(' ').nth(1)?.parse::<u64>().ok()).unwrap_or(0);
    Some(Proc { ppid, name, cmd, uid, start, cpu, io, threads, rss_kb: rss * page_kb })
}

fn processes(me: u32) -> HashMap<i32, Proc> {
    // SAFETY: sysconf has no preconditions.
    let page_kb = (unsafe { libc::sysconf(libc::_SC_PAGESIZE) }.max(4096) / 1024) as u64;
    let mut out = HashMap::new();
    let Ok(rd) = std::fs::read_dir("/proc") else { return out };
    for e in rd.flatten() {
        let Some(pid) = e.file_name().to_str().and_then(|s| s.parse::<i32>().ok()) else { continue };
        if let Some(p) = read_proc(pid, me, page_kb) {
            out.insert(pid, p);
        }
    }
    out
}

/// Processes of a session: its compositor, the processes whose environment
/// names its Wayland socket or bus, and their descendants.
fn session_pids(dir: &Path, s: &crate::sessions::Info, procs: &HashMap<i32, Proc>, me: u32) -> (Option<i32>, HashSet<i32>) {
    let Some(run) = &s.run else { return (None, HashSet::new()) };
    let marks = [
        format!("WAYLAND_DISPLAY={}", run.wayland_display).into_bytes(),
        format!("DBUS_SESSION_BUS_ADDRESS=unix:path={}", dir.join(format!("{}.bus", s.meta.id)).display()).into_bytes(),
    ];
    let comp = run.pid as i32;
    let mut member: HashMap<i32, bool> = HashMap::new();
    member.insert(comp, true);
    for (&pid, p) in procs {
        if p.uid != me {
            continue;
        }
        let env = std::fs::read(format!("/proc/{pid}/environ")).unwrap_or_default();
        if env.split(|&b| b == 0).any(|v| marks.iter().any(|m| v == m.as_slice())) {
            member.insert(pid, true);
        }
    }
    fn walk(pid: i32, procs: &HashMap<i32, Proc>, memo: &mut HashMap<i32, bool>, depth: u32) -> bool {
        if let Some(&m) = memo.get(&pid) {
            return m;
        }
        let m = depth < 64 && procs.get(&pid).is_some_and(|p| p.ppid > 1 && walk(p.ppid, procs, memo, depth + 1));
        memo.insert(pid, m);
        m
    }
    let all: Vec<i32> = procs.keys().copied().collect();
    let pids: HashSet<i32> = all.into_iter().filter(|&p| walk(p, procs, &mut member, 0)).collect();
    (Some(comp), pids)
}

/// Which app each of a session's processes belongs to: the topmost of its
/// ancestors in the session below the compositor (as the session itself
/// groups them, procs.rs).
fn app_roots(members: &HashSet<i32>, comp: Option<i32>, ppid: impl Fn(i32) -> Option<i32>) -> HashMap<i32, i32> {
    let mut out = HashMap::new();
    for &pid in members {
        if Some(pid) == comp {
            continue;
        }
        let mut root = pid;
        for _ in 0..64 {
            match ppid(root) {
                Some(p) if members.contains(&p) && Some(p) != comp => root = p,
                _ => break,
            }
        }
        out.insert(pid, root);
    }
    out
}

fn gpu() -> Json {
    // amdgpu (and some others) report busy % and VRAM in sysfs.
    let Ok(rd) = std::fs::read_dir("/sys/class/drm") else { return Json::Null };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if !name.starts_with("card") || name.contains('-') {
            continue;
        }
        let dev = e.path().join("device");
        let read = |f: &str| std::fs::read_to_string(dev.join(f)).ok().and_then(|s| s.trim().parse::<u64>().ok());
        if let Some(busy) = read("gpu_busy_percent") {
            let driver = std::fs::read_link(dev.join("driver")).ok().and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()));
            return json!({"busy": busy, "vram_used": read("mem_info_vram_used"), "vram_total": read("mem_info_vram_total"), "driver": driver});
        }
    }
    Json::Null
}

fn temps() -> Json {
    // The CPU package / Tctl and the GPU edge sensor, where hwmon has them.
    let mut out = serde_json::Map::new();
    let Ok(rd) = std::fs::read_dir("/sys/class/hwmon") else { return Json::Object(out) };
    for e in rd.flatten() {
        let p = e.path();
        let chip = std::fs::read_to_string(p.join("name")).unwrap_or_default().trim().to_string();
        let key = match chip.as_str() {
            "k10temp" | "coretemp" | "zenpower" => "cpu",
            "amdgpu" | "nouveau" | "radeon" => "gpu",
            "nvme" => "disk",
            _ => continue,
        };
        if out.contains_key(key) {
            continue;
        }
        if let Some(t) = std::fs::read_to_string(p.join("temp1_input")).ok().and_then(|s| s.trim().parse::<f64>().ok()) {
            out.insert(key.into(), json!((t / 100.0).round() / 10.0));
        }
    }
    Json::Object(out)
}

/// A disk's counters: sectors read, sectors written, milliseconds busy.
#[derive(Clone, Copy, Default, Debug, PartialEq)]
struct DiskStat {
    read: u64,
    written: u64,
    busy_ms: u64,
}

/// /proc/diskstats, for the devices `keep` accepts.
fn parse_diskstats(text: &str, keep: impl Fn(&str) -> bool) -> HashMap<String, DiskStat> {
    let mut out = HashMap::new();
    for l in text.lines() {
        let f: Vec<&str> = l.split_whitespace().collect();
        let Some(&name) = f.get(2) else { continue };
        if !keep(name) {
            continue;
        }
        let n = |i: usize| f.get(i).and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
        out.insert(name.to_string(), DiskStat { read: n(5), written: n(9), busy_ms: n(12) });
    }
    out
}

/// Real disks (not loop devices, RAM disks, device-mapper or RAID).
fn is_disk(name: &str) -> bool {
    Path::new("/sys/block").join(name).join("device").exists()
}

fn disk_stats() -> HashMap<String, DiskStat> {
    parse_diskstats(&std::fs::read_to_string("/proc/diskstats").unwrap_or_default(), is_disk)
}

/// The disk a block device lives on: a partition's disk, or for
/// device-mapper (LUKS, LVM) the disk under it.
fn disk_of(dev: &Path, depth: u32) -> Option<String> {
    let real = std::fs::canonicalize(dev).ok()?;
    let name = real.file_name()?.to_string_lossy().into_owned();
    let sys = Path::new("/sys/class/block").join(&name);
    if depth < 8
        && let Some(slave) = std::fs::read_dir(sys.join("slaves")).ok().and_then(|mut d| d.next()).and_then(|e| e.ok())
    {
        return disk_of(&Path::new("/dev").join(slave.file_name()), depth + 1);
    }
    if sys.join("partition").exists() {
        return std::fs::canonicalize(&sys).ok()?.parent()?.file_name().map(|n| n.to_string_lossy().into_owned());
    }
    Some(name)
}

/// Mounted filesystems, by the disk they're on.
fn mounts() -> HashMap<String, Vec<Json>> {
    let mounts = std::fs::read_to_string("/proc/mounts").unwrap_or_default();
    let mut seen = HashSet::new();
    let mut out: HashMap<String, Vec<Json>> = HashMap::new();
    for line in mounts.lines() {
        let f: Vec<&str> = line.split(' ').collect();
        let (Some(dev), Some(mnt), Some(fs)) = (f.first(), f.get(1), f.get(2)) else { continue };
        if !dev.starts_with("/dev/") || matches!(*fs, "squashfs" | "iso9660") || mnt.starts_with("/nix/store") || mnt.starts_with("/boot") {
            continue;
        }
        if !seen.insert(dev.to_string()) {
            continue;
        }
        let mnt = mnt.replace("\\040", " ");
        let Ok(c) = std::ffi::CString::new(mnt.clone()) else { continue };
        // SAFETY: statvfs fills the struct we pass.
        let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
        if unsafe { libc::statvfs(c.as_ptr(), &mut st) } != 0 {
            continue;
        }
        let total = st.f_blocks as u64 * st.f_frsize as u64;
        let free = st.f_bavail as u64 * st.f_frsize as u64;
        let disk = disk_of(Path::new(dev), 0).unwrap_or_default();
        out.entry(disk).or_default().push(json!({"mount": mnt, "fs": fs, "total": total, "used": total.saturating_sub(free)}));
    }
    out
}

/// Each disk: what it is, how busy, and what's mounted from it.
fn disks(now: &HashMap<String, DiskStat>, prev: Option<&HashMap<String, DiskStat>>, dt: f64) -> Json {
    let mut mounted = mounts();
    let mut names: Vec<&String> = now.keys().collect();
    names.sort();
    let mut out: Vec<Json> = names
        .into_iter()
        .map(|name| {
            let s = now[name];
            let p = prev.and_then(|p| p.get(name)).copied();
            let rate = |a: u64, b: Option<u64>| if dt > 0.0 { b.map_or(0.0, |b| a.saturating_sub(b) as f64 / dt) } else { 0.0 };
            let sys = Path::new("/sys/block").join(name);
            let read = |f: &str| std::fs::read_to_string(sys.join(f)).ok().map(|s| s.trim().to_string());
            let busy = rate(s.busy_ms, p.map(|p| p.busy_ms)) / 10.0;
            json!({
                "name": name,
                "model": read("device/model").unwrap_or_default(),
                "size": read("size").and_then(|v| v.parse::<u64>().ok()).unwrap_or(0) * SECTOR,
                "ssd": read("queue/rotational").as_deref() == Some("0"),
                "removable": read("removable").as_deref() == Some("1"),
                "read_bps": rate(s.read, p.map(|p| p.read)) * SECTOR as f64,
                "write_bps": rate(s.written, p.map(|p| p.written)) * SECTOR as f64,
                "busy": busy.min(100.0),
                "mounts": mounted.remove(name).unwrap_or_default(),
            })
        })
        .collect();
    // Filesystems on something that isn't a disk we know (a RAM disk, a
    // network block device): shown without activity.
    for (name, m) in mounted {
        out.push(json!({"name": name, "model": "", "size": 0, "read_bps": 0, "write_bps": 0, "busy": null, "mounts": m}));
    }
    Json::Array(out)
}

/// How long ago the last usage reading may be for a CPU figure: an average
/// over longer than this would say little about now (the Sessions list asks
/// every few seconds while it's open).
const USAGE_FRESH: f64 = 30.0;

/// A usage reading: when, and per process (start time, CPU jiffies).
type Reading = (Instant, HashMap<i32, (u64, u64)>);

/// The last usage reading, kept apart from the monitor's (LAST) so neither
/// changes the other's rates.
static USAGE_LAST: Mutex<Option<Reading>> = Mutex::new(None);

/// What each session uses now, for the Sessions list: memory, and CPU in %
/// of the whole machine since the last reading (null the first time).
pub fn usage(dir: &Path) -> Json {
    // SAFETY: getuid and sysconf have no preconditions.
    let my_uid = unsafe { libc::getuid() };
    let hz = unsafe { libc::sysconf(libc::_SC_CLK_TCK) }.max(1) as f64;
    let ncpu = cpu_times().len().saturating_sub(1).max(1) as f64;
    let now = Instant::now();
    let procs = processes(my_uid);
    let mut last = USAGE_LAST.lock().unwrap();
    let prev = last.take().filter(|(at, _)| now.duration_since(*at).as_secs_f64() <= USAGE_FRESH);
    let mut out = serde_json::Map::new();
    for s in crate::sessions::list(dir) {
        let (_, pids) = session_pids(dir, &s, &procs, my_uid);
        let rss_kb: u64 = pids.iter().filter_map(|p| procs.get(p)).map(|p| p.rss_kb).sum();
        let cpu = prev.as_ref().map(|(at, before)| {
            let dt = now.duration_since(*at).as_secs_f64().max(0.001);
            // Processes new since then count from 0 (their whole time so far
            // would be too much); a reused pid is a new process.
            let ticks: u64 = pids
                .iter()
                .filter_map(|p| {
                    let q = procs.get(p)?;
                    let &(start, cpu) = before.get(p)?;
                    (start == q.start).then(|| q.cpu.saturating_sub(cpu))
                })
                .sum();
            ticks as f64 / hz / dt * 100.0 / ncpu
        });
        out.insert(s.meta.id.clone(), json!({"rss_kb": rss_kb, "cpu": cpu, "processes": pids.len()}));
    }
    *last = Some((now, procs.iter().map(|(&pid, p)| (pid, (p.start, p.cpu))).collect()));
    Json::Object(out)
}

/// The monitor's numbers now (rates since the last call).
pub fn sample(dir: &Path, counters: &Counters, started: Instant) -> Json {
    // SAFETY: getuid has no preconditions.
    let my_uid = unsafe { libc::getuid() };
    let now = Instant::now();
    let cpu = cpu_times();
    let procs = processes(my_uid);
    let net = net_bytes();
    let traffic = counters.snapshot();
    let disk_now = disk_stats();
    let mut last = LAST.lock().unwrap();
    let prev = last.take();
    let dt = prev.as_ref().map_or(0.0, |p| now.duration_since(p.at).as_secs_f64());
    // SAFETY: sysconf has no preconditions.
    let hz = unsafe { libc::sysconf(libc::_SC_CLK_TCK) }.max(1) as f64;
    let ncpu = cpu.len().saturating_sub(1).max(1) as f64;
    // A process's CPU in % of the whole machine (as Task Manager shows
    // it), and its disk bytes a second; 0 for one that just started.
    let before = |pid: i32| -> Option<(u64, u64)> {
        let q = procs.get(&pid)?;
        let &(start, cpu, io) = prev.as_ref()?.procs.get(&pid)?;
        (start == q.start && dt > 0.0).then_some((cpu, io))
    };
    let pcpu = |pid: i32| -> f64 { before(pid).map_or(0.0, |(c, _)| procs[&pid].cpu.saturating_sub(c) as f64 / hz / dt * 100.0 / ncpu) };
    let pio = |pid: i32| -> f64 { before(pid).map_or(0.0, |(_, io)| procs[&pid].io.saturating_sub(io) as f64 / dt) };
    let cpus: Vec<f64> = cpu
        .iter()
        .enumerate()
        .map(|(i, &(busy, total))| match prev.as_ref().and_then(|p| p.cpu.get(i)) {
            Some(&(b0, t0)) if total > t0 => (busy - b0.min(busy)) as f64 / (total - t0) as f64 * 100.0,
            _ => 0.0,
        })
        .collect();
    let rate = |a: u64, b: Option<u64>| if dt > 0.0 { b.map_or(0.0, |b| a.saturating_sub(b) as f64 / dt) } else { 0.0 };
    let mem = meminfo();
    let m = |k: &str| mem.get(k).copied().unwrap_or(0);
    let load = std::fs::read_to_string("/proc/loadavg").unwrap_or_default();
    let load: Vec<f64> = load.split_whitespace().take(3).filter_map(|v| v.parse().ok()).collect();
    let uptime = std::fs::read_to_string("/proc/uptime").ok().and_then(|s| s.split_whitespace().next()?.parse::<f64>().ok()).unwrap_or(0.0);
    let (cpu_model, mhz) = cpu_info();

    // WebDE's server, and each session.
    let me = std::process::id() as i32;
    let mut sessions_out = Vec::new();
    // Per process: (session id, its app's root pid; none for the compositor).
    let mut owner: HashMap<i32, (String, Option<i32>)> = HashMap::new();
    let mut compositors = HashSet::new();
    for s in crate::sessions::list(dir) {
        let (comp, pids) = session_pids(dir, &s, &procs, my_uid);
        let roots = app_roots(&pids, comp, |p| procs.get(&p).map(|x| x.ppid));
        for &p in &pids {
            owner.insert(p, (s.meta.id.clone(), roots.get(&p).copied()));
        }
        compositors.extend(comp);
        let apps: Vec<i32> = pids.iter().copied().filter(|&p| Some(p) != comp).collect();
        let (dn, up) = traffic.get(&s.meta.id).copied().unwrap_or((0, 0));
        let (dn0, up0) = prev.as_ref().and_then(|p| p.traffic.get(&s.meta.id).copied()).unzip();
        // Its apps as the session names them (with their windows), by root pid.
        let groups: Vec<Json> = crate::sessions::apps(dir, &s.meta.id)
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|g| {
                let root = g["pid"].as_i64()? as i32;
                let mine: Vec<i32> = apps.iter().copied().filter(|p| roots.get(p) == Some(&root)).collect();
                (!mine.is_empty()).then(|| json!({
                    "pid": root, "label": g["label"], "icon": g["icon"], "names": g["names"], "windows": g["windows"],
                    "cpu": mine.iter().map(|&p| pcpu(p)).sum::<f64>(), "rss_kb": mine.iter().map(|p| procs[p].rss_kb).sum::<u64>(),
                }))
            })
            .collect();
        sessions_out.push(json!({
            "id": s.meta.id, "name": s.meta.name, "state": s.state, "responding": s.responding, "mobile": s.meta.mobile,
            "down_bps": rate(dn, dn0), "up_bps": rate(up, up0), "down_total": dn, "up_total": up,
            "compositor": comp.map(|c| json!({"pid": c, "cpu": pcpu(c), "rss_kb": procs.get(&c).map_or(0, |p| p.rss_kb)})),
            "apps": {"cpu": apps.iter().map(|&p| pcpu(p)).sum::<f64>(), "rss_kb": apps.iter().map(|p| procs[p].rss_kb).sum::<u64>(), "processes": apps.len()},
            "groups": groups,
        }));
    }
    let mut list: Vec<Json> = procs
        .iter()
        .map(|(&pid, p)| {
            let (session, app) = owner.get(&pid).cloned().unzip();
            let role = if pid == me {
                Some("server")
            } else if compositors.contains(&pid) {
                Some("compositor")
            } else {
                None
            };
            json!({
                "pid": pid, "ppid": p.ppid, "name": p.name, "cmd": p.cmd, "start": p.start,
                "mine": p.uid == my_uid, "cpu": pcpu(pid), "rss_kb": p.rss_kb, "io_bps": pio(pid), "threads": p.threads,
                "session": session, "app": app.flatten(), "role": role,
            })
        })
        .collect();
    list.sort_by_key(|p| p["pid"].as_i64());

    let out = json!({
        "interval": dt,
        "system": {
            "cpu": cpus.first().copied().unwrap_or(0.0), "cores": cpus.iter().skip(1).collect::<Vec<_>>(), "ncpu": ncpu,
            "cpu_model": cpu_model, "mhz": mhz,
            "processes": procs.len(), "threads": procs.values().map(|p| p.threads).sum::<u64>(),
            "load": load, "uptime": uptime,
            "mem_total_kb": m("MemTotal"), "mem_available_kb": m("MemAvailable"), "mem_cached_kb": m("Cached") + m("Buffers"),
            "swap_total_kb": m("SwapTotal"), "swap_free_kb": m("SwapFree"),
            "net_rx_bps": rate(net.0, prev.as_ref().map(|p| p.net.0)), "net_tx_bps": rate(net.1, prev.as_ref().map(|p| p.net.1)),
            "gpu": gpu(), "temps": temps(), "disks": disks(&disk_now, prev.as_ref().map(|p| &p.disks), dt),
            "hostname": std::fs::read_to_string("/proc/sys/kernel/hostname").unwrap_or_default().trim(),
        },
        "webde": {
            "pid": me, "cpu": pcpu(me), "rss_kb": procs.get(&me).map_or(0, |p| p.rss_kb),
            "uptime": started.elapsed().as_secs(), "version": env!("CARGO_PKG_VERSION"), "build": crate::sessions::BUILD,
        },
        "sessions": sessions_out,
        "processes": list,
    });
    *last = Some(Sample { at: now, cpu, procs: procs.into_iter().map(|(k, p)| (k, (p.start, p.cpu, p.io))).collect(), net, traffic, disks: disk_now });
    out
}

/// End a process (SIGTERM, or SIGKILL with `kill`): only one of WebDE's
/// user's, the one that started at `start` (its pid may have been reused
/// since the page looked), and not WebDE itself (`protected`: the server
/// and the sessions' compositors; a session is ended as a whole).
pub fn end(pid: i32, start: u64, kill: bool, protected: &[i32]) -> Result<(), &'static str> {
    use std::os::unix::fs::MetadataExt;
    if pid <= 1 {
        return Err("This process has already ended.");
    }
    if protected.contains(&pid) {
        return Err("This process is part of WebDE. End its session instead.");
    }
    let gone = "That process has already ended.";
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).map_err(|_| gone)?;
    let (name, _, _, _, started) = parse_stat(&stat).ok_or(gone)?;
    if started != start {
        return Err(gone);
    }
    // SAFETY: getuid has no preconditions.
    if std::fs::metadata(format!("/proc/{pid}")).map_err(|_| gone)?.uid() != unsafe { libc::getuid() } {
        return Err("This process belongs to another user.");
    }
    tracing::info!("{} {name} ({pid}) from the system monitor", if kill { "killing" } else { "ending" });
    // SAFETY: plain kill(2) on a pid just checked to be ours.
    if unsafe { libc::kill(pid, if kill { libc::SIGKILL } else { libc::SIGTERM }) } != 0 {
        return Err("The system didn’t allow it.");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stat_fields() {
        let s = "42 (my (odd) prog) S 7 42 42 0 -1 4194560 100 0 0 0 30 12 0 0 20 0 3 0 9876 1000 50";
        let (name, ppid, cpu, threads, start) = parse_stat(s).unwrap();
        assert_eq!((name.as_str(), ppid, cpu, threads, start), ("my (odd) prog", 7, 42, 3, 9876));
    }

    #[test]
    fn diskstats() {
        let text = "   8       0 sda 100 0 2000 50 300 0 4000 60 0 700 110 0 0 0 0\n   8       1 sda1 1 0 2 3 4 0 5 6 0 7 8\n   7       0 loop0 1 0 2 3 4 0 5 6 0 7 8\n";
        let d = parse_diskstats(text, |n| n == "sda");
        assert_eq!(d.len(), 1);
        assert_eq!(d["sda"], DiskStat { read: 2000, written: 4000, busy_ms: 700 });
    }

    #[test]
    fn apps_group_under_their_topmost_process() {
        // 10 compositor; 11 a shell starting 12, which starts 13; 20 alone.
        let parent: HashMap<i32, i32> = [(11, 10), (12, 11), (13, 12), (20, 1)].into();
        let members: HashSet<i32> = [10, 11, 12, 13, 20].into();
        let roots = app_roots(&members, Some(10), |p| parent.get(&p).copied());
        assert_eq!(roots.get(&10), None);
        assert_eq!((roots[&11], roots[&12], roots[&13], roots[&20]), (11, 11, 11, 20));
    }

    #[test]
    fn ends_only_the_process_it_was_shown() {
        let mut child = std::process::Command::new("sleep").arg("30").spawn().unwrap();
        let pid = child.id() as i32;
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).unwrap();
        let start = parse_stat(&stat).unwrap().4;
        assert!(end(pid, start, false, &[pid]).is_err(), "WebDE's own processes are refused");
        assert!(end(pid, start + 1, false, &[]).is_err(), "another process with the same pid is left alone");
        assert!(end(1, 0, false, &[]).is_err());
        assert!(end(pid, start, false, &[]).is_ok());
        use std::os::unix::process::ExitStatusExt;
        assert_eq!(child.wait().unwrap().signal(), Some(libc::SIGTERM));
        assert!(end(pid, start, true, &[]).is_err(), "it's gone");
    }
}
