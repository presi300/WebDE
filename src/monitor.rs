//! System monitor: the machine's load, WebDE's, and each session's
//! (bandwidth to its tabs, CPU and memory of its compositor and apps), for
//! the shell's System Monitor (`GET /api/monitor`).
//!
//! Rates are differences between two samples: the server keeps the last
//! one (the page asks every second or two while the monitor is open).

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use serde_json::{Value as Json, json};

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
    /// Per process: utime + stime jiffies.
    procs: HashMap<i32, u64>,
    net: (u64, u64),
    traffic: HashMap<String, (u64, u64)>,
}

static LAST: Mutex<Option<Sample>> = Mutex::new(None);

fn cpu_times() -> Vec<(u64, u64)> {
    let stat = std::fs::read_to_string("/proc/stat").unwrap_or_default();
    stat.lines()
        .filter(|l| l.starts_with("cpu"))
        .map(|l| {
            let v: Vec<u64> = l.split_whitespace().skip(1).filter_map(|x| x.parse().ok()).collect();
            let total: u64 = v.iter().take(8).sum();
            // idle + iowait
            let idle = v.get(3).copied().unwrap_or(0) + v.get(4).copied().unwrap_or(0);
            (total - idle, total)
        })
        .collect()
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
    cpu: u64,
    rss_kb: u64,
}

fn processes() -> HashMap<i32, Proc> {
    // SAFETY: sysconf has no preconditions.
    let page_kb = (unsafe { libc::sysconf(libc::_SC_PAGESIZE) }.max(4096) / 1024) as u64;
    let mut out = HashMap::new();
    let Ok(rd) = std::fs::read_dir("/proc") else { return out };
    for e in rd.flatten() {
        let Some(pid) = e.file_name().to_str().and_then(|s| s.parse::<i32>().ok()) else { continue };
        let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) else { continue };
        let (Some(open), Some(close)) = (stat.find('('), stat.rfind(')')) else { continue };
        // The program's name from its command line (comm is cut at 15
        // characters); Nix wrappers' `.name-wrapped` is just `name`.
        let cmd = std::fs::read(format!("/proc/{pid}/cmdline")).unwrap_or_default();
        let argv0 = cmd.split(|&b| b == 0 || b == b' ').next().map(|a| String::from_utf8_lossy(a).into_owned()).unwrap_or_default();
        let base = argv0.rsplit('/').next().unwrap_or("").trim_start_matches('.').trim_end_matches("-wrapped").to_string();
        let name = if base.is_empty() { stat[open + 1..close].to_string() } else { base };
        let f: Vec<&str> = stat[close + 2..].split(' ').collect();
        let num = |i: usize| f.get(i).and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
        let rss = std::fs::read_to_string(format!("/proc/{pid}/statm")).ok().and_then(|s| s.split(' ').nth(1)?.parse::<u64>().ok()).unwrap_or(0);
        out.insert(pid, Proc { ppid: num(1) as i32, name, cpu: num(11) + num(12), rss_kb: rss * page_kb });
    }
    out
}

/// Processes of a session: its compositor, the processes whose environment
/// names its Wayland socket or bus, and their descendants.
fn session_pids(dir: &Path, s: &crate::sessions::Info, procs: &HashMap<i32, Proc>) -> (Option<i32>, HashSet<i32>) {
    let Some(run) = &s.run else { return (None, HashSet::new()) };
    let marks = [
        format!("WAYLAND_DISPLAY={}", run.wayland_display).into_bytes(),
        format!("DBUS_SESSION_BUS_ADDRESS=unix:path={}", dir.join(format!("{}.bus", s.meta.id)).display()).into_bytes(),
    ];
    let comp = run.pid as i32;
    let mut member: HashMap<i32, bool> = HashMap::new();
    member.insert(comp, true);
    // SAFETY: getuid has no preconditions.
    let uid = unsafe { libc::getuid() };
    for &pid in procs.keys() {
        use std::os::unix::fs::MetadataExt;
        if std::fs::metadata(format!("/proc/{pid}")).map(|m| m.uid()).ok() != Some(uid) {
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
            return json!({"busy": busy, "vram_used": read("mem_info_vram_used"), "vram_total": read("mem_info_vram_total")});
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

fn disks() -> Json {
    let mounts = std::fs::read_to_string("/proc/mounts").unwrap_or_default();
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for line in mounts.lines() {
        let f: Vec<&str> = line.split(' ').collect();
        let (Some(dev), Some(mnt), Some(fs)) = (f.first(), f.get(1), f.get(2)) else { continue };
        if !dev.starts_with("/dev/") || matches!(*fs, "squashfs" | "iso9660") || mnt.starts_with("/nix/store") || mnt.starts_with("/boot") {
            continue;
        }
        if !seen.insert(dev.to_string()) {
            continue;
        }
        let Ok(c) = std::ffi::CString::new(mnt.replace("\\040", " ")) else { continue };
        // SAFETY: statvfs fills the struct we pass.
        let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
        if unsafe { libc::statvfs(c.as_ptr(), &mut st) } != 0 {
            continue;
        }
        let total = st.f_blocks as u64 * st.f_frsize as u64;
        let free = st.f_bavail as u64 * st.f_frsize as u64;
        out.push(json!({"mount": mnt, "total": total, "used": total.saturating_sub(free)}));
    }
    Json::Array(out)
}

/// The monitor's numbers now (rates since the last call).
pub fn sample(dir: &Path, counters: &Counters, started: Instant) -> Json {
    let now = Instant::now();
    let cpu = cpu_times();
    let procs = processes();
    let net = net_bytes();
    let traffic = counters.snapshot();
    let mut last = LAST.lock().unwrap();
    let prev = last.take();
    let dt = prev.as_ref().map_or(0.0, |p| now.duration_since(p.at).as_secs_f64());
    // SAFETY: sysconf has no preconditions.
    let hz = unsafe { libc::sysconf(libc::_SC_CLK_TCK) }.max(1) as f64;
    let ncpu = cpu.len().saturating_sub(1).max(1) as f64;
    // CPU of processes, in % of one core.
    let pcpu = |pid: i32| -> f64 {
        match (&prev, procs.get(&pid)) {
            (Some(p), Some(q)) if dt > 0.0 => p.procs.get(&pid).map_or(0.0, |&before| (q.cpu.saturating_sub(before)) as f64 / hz / dt * 100.0),
            _ => 0.0,
        }
    };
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

    // WebDE's server, and each session.
    let me = std::process::id() as i32;
    let mut sessions_out = Vec::new();
    let mut in_sessions: HashSet<i32> = HashSet::new();
    for s in crate::sessions::list(dir) {
        let (comp, pids) = session_pids(dir, &s, &procs);
        in_sessions.extend(pids.iter().copied());
        let apps: Vec<i32> = pids.iter().copied().filter(|&p| Some(p) != comp).collect();
        let (dn, up) = traffic.get(&s.meta.id).copied().unwrap_or((0, 0));
        let (dn0, up0) = prev.as_ref().and_then(|p| p.traffic.get(&s.meta.id).copied()).unzip();
        // The heaviest apps (by root process name).
        let mut by_name: HashMap<&str, (f64, u64)> = HashMap::new();
        for &p in &apps {
            let e = by_name.entry(procs[&p].name.as_str()).or_default();
            e.0 += pcpu(p);
            e.1 += procs[&p].rss_kb;
        }
        let mut top: Vec<(&str, (f64, u64))> = by_name.into_iter().collect();
        top.sort_by(|a, b| b.1.0.partial_cmp(&a.1.0).unwrap_or(std::cmp::Ordering::Equal).then(b.1.1.cmp(&a.1.1)));
        sessions_out.push(json!({
            "id": s.meta.id, "name": s.meta.name, "state": s.state, "mobile": s.meta.mobile,
            "down_bps": rate(dn, dn0), "up_bps": rate(up, up0), "down_total": dn, "up_total": up,
            "compositor": comp.map(|c| json!({"pid": c, "cpu": pcpu(c), "rss_kb": procs.get(&c).map_or(0, |p| p.rss_kb)})),
            "apps": {"cpu": apps.iter().map(|&p| pcpu(p)).sum::<f64>(), "rss_kb": apps.iter().map(|p| procs[p].rss_kb).sum::<u64>(), "processes": apps.len()},
            "top": top.iter().take(5).map(|(n, (c, r))| json!({"name": n, "cpu": c, "rss_kb": r})).collect::<Vec<_>>(),
        }));
    }
    // The machine's busiest processes.
    let mut top: Vec<(i32, f64)> = procs.keys().map(|&p| (p, pcpu(p))).collect();
    top.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let top: Vec<Json> = top
        .iter()
        .take(8)
        .map(|&(p, c)| json!({"pid": p, "name": procs[&p].name, "cpu": c, "rss_kb": procs[&p].rss_kb, "webde": in_sessions.contains(&p) || p == me}))
        .collect();

    let out = json!({
        "interval": dt,
        "system": {
            "cpu": cpus.first().copied().unwrap_or(0.0), "cores": cpus.iter().skip(1).collect::<Vec<_>>(), "ncpu": ncpu,
            "load": load, "uptime": uptime,
            "mem_total_kb": m("MemTotal"), "mem_available_kb": m("MemAvailable"),
            "swap_total_kb": m("SwapTotal"), "swap_free_kb": m("SwapFree"),
            "net_rx_bps": rate(net.0, prev.as_ref().map(|p| p.net.0)), "net_tx_bps": rate(net.1, prev.as_ref().map(|p| p.net.1)),
            "gpu": gpu(), "temps": temps(), "disks": disks(),
            "hostname": std::fs::read_to_string("/proc/sys/kernel/hostname").unwrap_or_default().trim(),
        },
        "webde": {
            "pid": me, "cpu": pcpu(me), "rss_kb": procs.get(&me).map_or(0, |p| p.rss_kb),
            "uptime": started.elapsed().as_secs(), "version": env!("CARGO_PKG_VERSION"), "build": crate::sessions::BUILD,
        },
        "sessions": sessions_out,
        "top": top,
    });
    *last = Some(Sample { at: now, cpu, procs: procs.into_iter().map(|(k, p)| (k, p.cpu)).collect(), net, traffic });
    out
}
