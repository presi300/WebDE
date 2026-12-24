//! The chat: conversations with an agent program on this machine, shown by
//! every logged-in page.
//!
//! The program (Claude Code, Gemini CLI… whatever `assistants.chat` starts)
//! does the thinking, with its own login and its own rules. WebDE starts it
//! when something is asked, talks to it over the Agent Client Protocol
//! (agent.rs), and hands it the desktop through `/mcp`, with a key that's
//! only kept in memory. So it works in sessions as any assistant does, and
//! is held up and asked about there as any is (session/assistant.rs).
//!
//! Conversations are kept here, one file each, not in the program: pages can
//! show them without it, and they're there when it's gone. It keeps its own
//! notes too, by its session's id, to go on with an older one.
//!
//! A page holds a WebSocket to `/chat` while it shows a conversation. It's
//! told what changes in any of them. The conversation goes on without pages.

mod agent;
mod install;
pub(super) mod known;

use std::sync::mpsc;

use serde::{Deserialize, Serialize};
use tungstenite::protocol::{Role, WebSocket, WebSocketConfig};
use tungstenite::Message;

use self::agent::{Agent, Failed, Heard};
use super::*;
use crate::login::access::{now, random_hex, sha256, write_private};
use crate::login::assistants::Assistant;

/// As sharing.rs's: how often a page hears from us, and how long its
/// silence may last (it answers each ping).
const PING_EVERY: Duration = Duration::from_secs(5);
const SILENCE: Duration = Duration::from_secs(16);
/// The longest message a person may write, in bytes: a long text pasted in.
const MOST_TEXT: usize = 200_000;
/// What a page sends is that, as JSON.
const MAX_MESSAGE: usize = 2 * MOST_TEXT;
/// How long the program has to make a session, or load an old one: it may
/// start other programs for it.
const SETS_UP: Duration = Duration::from_secs(90);
/// Told to stop, it has this long before it's ended.
const STOPS: Duration = Duration::from_secs(10);
/// How often a turn that's running looks whether it was stopped.
const LOOK: Duration = Duration::from_millis(250);
/// With nothing to do for this long the program is ended, if it can go on
/// with its conversations later. They're big: a few hundred MB of memory.
const RESTS_AFTER: Duration = Duration::from_secs(15 * 60);
/// A title made of the first message is cut there, in characters.
const TITLE: usize = 60;
/// So is what the program says it's doing, and what it asks for: a command
/// is shown in full, up to this.
const SAID: usize = 300;
const ASKED: usize = 10_000;
/// What WebDE's tools are called in the program (`mcpServers`).
const TOOLS: &str = "webde";
/// The answer that allows WebDE's tools for the whole conversation. (The
/// others are the program's own ids.)
const ALL_TOOLS: &str = "webde:all";

/// One thing in a conversation.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Item {
    /// The user's message.
    Me { text: String, at: u64 },
    /// The assistant's words, in Markdown. `part`: which message of the
    /// program's they belong to.
    Said { text: String, #[serde(skip)] part: Option<String> },
    /// Something it did. `app`: whose window that was in (WebDE's own tools).
    Did { text: String, #[serde(default, skip_serializing_if = "Option::is_none")] app: Option<String>, state: Doing, #[serde(skip)] call: Option<String> },
    Ask(Question),
    /// WebDE's own words. `bad`: something failed.
    Note { text: String, #[serde(default)] bad: bool },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Doing {
    Now,
    Done,
    Failed,
}

/// It wants the user's permission.
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Question {
    /// What for: the protocol's kind of tool ("execute", "edit"…), or
    /// "webde" for WebDE's own.
    what: String,
    text: String,
    /// The command, address or files it's about.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    about: Vec<String>,
    options: Vec<Choice>,
    /// The kind of the option chosen, or "cancelled". None: still open.
    #[serde(default)]
    answer: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Choice {
    id: String,
    name: String,
    /// allow_once, allow_always, reject_once, reject_always.
    kind: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Conversation {
    id: String,
    title: String,
    changed: u64,
    items: Vec<Item>,
    /// The command it's had with, the program's own id for it, and the folder
    /// it began in: going on with it takes the same ones.
    command: String,
    #[serde(default)]
    session: Option<String>,
    folder: PathBuf,
    /// The user's session it may ask to work in; none: only its own.
    #[serde(default)]
    works_in: Option<String>,
    /// WebDE's tools were allowed for all of it.
    #[serde(default)]
    tools: bool,
    /// The program can't go on with it.
    #[serde(default)]
    over: bool,
    #[serde(skip)]
    now: Now,
}

/// What of a conversation isn't kept.
#[derive(Clone, Debug, Default)]
struct Now {
    /// It's answering.
    busy: bool,
    stop: Option<Instant>,
    /// Which start of the program knows its session.
    agent: Option<u64>,
    /// It's repeating what was said before.
    repeats: bool,
    /// The session it worked in last (WebDE's).
    at: Option<String>,
    /// The `works_in` it was told of.
    told: Option<String>,
}

/// A question that's open: whom to answer.
struct Open {
    conversation: String,
    item: usize,
    agent: Arc<Agent>,
    id: Value,
    /// WebDE's tools: the option that allows one use.
    once: Option<String>,
}

#[derive(Default)]
struct State {
    conversations: HashMap<String, Conversation>,
    pages: HashMap<u64, mpsc::Sender<Message>>,
    agent: Option<Arc<Agent>>,
    /// `/mcp`'s keys, as hashes: which conversation's, in which start of the
    /// program.
    keys: HashMap<String, (String, u64)>,
    open: Vec<Open>,
    /// The settings as last looked at.
    settings: Option<Settings>,
    /// When the last turn ended.
    idle: Option<Instant>,
}

pub struct Chat {
    state: Mutex<State>,
    /// Held while the program is started.
    starting: Mutex<()>,
    folder: PathBuf,
    pub(super) installs: install::Installs,
    /// WebDE's own address for the program.
    mcp: String,
}

/// Settings of the chat, if it's on.
#[derive(Clone)]
struct Settings {
    command: String,
    folder: PathBuf,
    /// The user's own (`assistants.instructions`).
    instructions: String,
}

impl Settings {
    fn of(config: &Config) -> Option<Settings> {
        let a = &config.assistants;
        let command = a.chat.trim();
        (a.enabled && !command.is_empty()).then(|| Settings { command: command.into(), folder: a.chat_folder.clone(), instructions: a.instructions.clone() })
    }
}

/// Whether there's a chat, by these settings.
pub(super) fn is_on(config: &Config) -> bool {
    Settings::of(config).is_some()
}

fn cut(text: &str, most: usize) -> String {
    if text.chars().count() <= most { text.into() } else { text.chars().take(most).chain(['…']).collect() }
}

impl Conversation {
    fn open_questions(&self) -> usize {
        self.items.iter().filter(|i| matches!(i, Item::Ask(q) if q.answer.is_none())).count()
    }

    /// For the list of them.
    fn line(&self, settings: Option<&Settings>) -> Value {
        json!({
            "id": self.id, "title": self.title, "changed": self.changed, "busy": self.now.busy, "stopping": self.now.stop.is_some(),
            "asks": self.open_questions(), "works_in": self.works_in, "at": self.now.at,
            // (Another program doesn't know it.)
            "over": self.over || settings.is_some_and(|s| s.command != self.command),
        })
    }
}

impl State {
    /// The conversations, the last one first.
    fn list(&self) -> Value {
        let settings = self.settings.as_ref();
        let mut all: Vec<&Conversation> = self.conversations.values().collect();
        all.sort_by(|a, b| (b.changed, &b.id).cmp(&(a.changed, &a.id)));
        json!({
            "t": "chat", "name": settings.map(|s| known::name_of(&s.command)),
            "list": all.iter().map(|c| c.line(settings)).collect::<Vec<_>>(),
        })
    }

    fn tell_list(&self) {
        self.tell(&self.list());
    }

    fn tell(&self, msg: &Value) {
        let msg = web::text(msg.to_string());
        self.pages.values().for_each(|p| drop(p.send(msg.clone())));
    }

    fn tell_item(&self, id: &str, n: usize) {
        if let Some(item) = self.conversations.get(id).and_then(|c| c.items.get(n)) {
            self.tell(&json!({"t": "item", "id": id, "n": n, "item": item}));
        }
    }

    /// A new thing in a conversation.
    fn add(&mut self, id: &str, item: Item) -> usize {
        let Some(c) = self.conversations.get_mut(id) else { return 0 };
        c.items.push(item);
        let n = c.items.len() - 1;
        self.tell_item(id, n);
        n
    }

    fn by_session(&mut self, agent: &Agent, session: &Value) -> Option<&mut Conversation> {
        self.conversations.values_mut().find(|c| c.now.agent == Some(agent.number) && c.session.is_some() && c.session.as_deref() == session.as_str())
    }

    /// Answer a question that's open.
    fn answer(&mut self, at: usize, option: Option<&str>) {
        let Open { conversation, item, agent, id, once } = self.open.remove(at);
        let mut chosen = None;
        if let Some(c) = self.conversations.get_mut(&conversation)
            && let Some(Item::Ask(q)) = c.items.get_mut(item) {
            chosen = option.and_then(|o| q.options.iter().find(|c| c.id == o)).cloned();
            q.answer = Some(chosen.as_ref().map_or_else(|| "cancelled".into(), |o| o.kind.clone()));
            c.tools |= chosen.as_ref().is_some_and(|o| o.id == ALL_TOOLS);
        }
        let outcome = match chosen {
            Some(o) if o.id == ALL_TOOLS => json!({"outcome": "selected", "optionId": once}),
            Some(o) => json!({"outcome": "selected", "optionId": o.id}),
            None => json!({"outcome": "cancelled"}),
        };
        agent.answer(&id, json!({"outcome": outcome}));
        self.tell_item(&conversation, item);
    }

    fn cancel_questions(&mut self, of: impl Fn(&Open) -> bool) {
        while let Some(at) = self.open.iter().position(&of) {
            self.answer(at, None);
        }
    }
}

impl Chat {
    pub fn open(port: u16) -> Arc<Chat> {
        let data = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from);
        let data = data.unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".local/share"));
        Chat::open_in(data.join("webde/conversations"), port)
    }

    fn open_in(folder: PathBuf, port: u16) -> Arc<Chat> {
        let mut conversations = HashMap::new();
        for e in std::fs::read_dir(&folder).into_iter().flatten().flatten().filter(|e| e.path().extension().is_some_and(|x| x == "json")) {
            let read = std::fs::read(e.path()).map_err(|e| e.to_string()).and_then(|b| serde_json::from_slice::<Conversation>(&b).map_err(|e| e.to_string()));
            match read {
                Ok(mut c) => {
                    settle(&mut c);
                    conversations.insert(c.id.clone(), c);
                }
                Err(err) => tracing::warn!("chat: {}: {err}", e.path().display()),
            }
        }
        Arc::new(Chat {
            state: Mutex::new(State { conversations, ..Default::default() }),
            starting: Mutex::default(),
            folder,
            installs: Default::default(),
            mcp: format!("http://127.0.0.1:{port}/mcp"),
        })
    }

    fn save(&self, st: &State, id: &str) {
        let Some(c) = st.conversations.get(id) else { return };
        let data = serde_json::to_vec(c).unwrap_or_default();
        if let Err(e) = write_private(&self.folder.join(format!("{id}.json")), &data) {
            tracing::error!("chat: can't save a conversation in {}: {e}", self.folder.display());
        }
    }

    // ------------------------------------------------- for the rest of WebDE

    /// Whose key it is, if it's one of the chat's: who that is to a session,
    /// and which conversation. (Only while the program that got it runs.)
    pub(super) fn check(&self, key: &str) -> Option<(Assistant, String)> {
        let st = self.state.lock().unwrap();
        let (id, agent) = st.keys.get(&sha256(key))?;
        st.agent.as_ref().filter(|a| a.number == *agent && !a.has_ended())?;
        let c = st.conversations.get(id)?;
        Some((Assistant::chat(c.works_in.is_some()), id.clone()))
    }

    /// It did something in a session.
    pub(super) fn did(&self, id: &str, session: &str, text: &str, app: Option<String>) {
        let mut st = self.state.lock().unwrap();
        let Some(c) = st.conversations.get_mut(id) else { return };
        let moved = c.now.at.as_deref() != Some(session);
        c.now.at = Some(session.into());
        st.add(id, Item::Did { text: text.into(), app, state: Doing::Done, call: None });
        if moved {
            st.tell_list();
        }
    }

    /// The settings may have changed: end a program that isn't chosen any
    /// more, and tell the pages.
    pub(super) fn follow(&self, config: &Config) {
        let settings = Settings::of(config);
        let mut st = self.state.lock().unwrap();
        if let Some(a) = st.agent.as_ref().filter(|a| settings.as_ref().is_none_or(|s| s.command != a.command)) {
            a.stop();
        }
        st.settings = settings;
        st.tell_list();
    }

    /// End the program if it has had nothing to do for long.
    pub(super) fn rest(&self) {
        let st = self.state.lock().unwrap();
        let busy = st.conversations.values().any(|c| c.now.busy);
        if let Some(a) = st.agent.as_ref().filter(|a| !busy && st.idle.is_some_and(|t| t.elapsed() > RESTS_AFTER) && can_return(a)) {
            a.stop();
        }
    }

    /// WebDE's server ends or starts again: so does the program.
    pub(super) fn stop(&self) {
        if let Some(a) = self.state.lock().unwrap().agent.take() {
            a.stop();
        }
    }

    /// The program with this command was replaced by a newer one: end the old
    /// one, unless it's at work (false). It's started again when it's needed.
    fn renew(&self, command: &str) -> bool {
        let mut st = self.state.lock().unwrap();
        if st.agent.as_ref().is_none_or(|a| a.command != command) {
            return true;
        }
        if st.conversations.values().any(|c| c.now.busy) {
            return false;
        }
        if let Some(a) = st.agent.take() {
            a.stop();
        }
        true
    }

    /// The program with this command goes: end it, whatever it does.
    fn end(&self, command: &str) {
        if let Some(a) = self.state.lock().unwrap().agent.as_ref().filter(|a| a.command == command) {
            a.stop();
        }
    }

    // --------------------------------------------------------------- a turn

    /// Ask something: the conversation's id.
    fn ask(self: &Arc<Chat>, settings: Settings, id: Option<&str>, text: &str, works_in: Option<String>, session_name: Option<String>) -> Result<String, String> {
        let text = text.trim();
        if text.is_empty() || text.len() > MOST_TEXT {
            return Err("The message is empty or too long.".into());
        }
        let mut st = self.state.lock().unwrap();
        let id = match id {
            Some(id) => {
                let c = st.conversations.get(id).ok_or("That conversation was deleted.")?;
                if c.now.busy {
                    return Err("The previous message is still being answered. Wait until it’s done, or stop it.".into());
                }
                if c.over || c.command != settings.command {
                    return Err("This conversation is read-only. Start a new one.".into());
                }
                id.to_string()
            }
            None => {
                let id = random_hex(8);
                let title = cut(text.lines().next().unwrap_or_default(), TITLE);
                st.conversations.insert(id.clone(), Conversation { id: id.clone(), title, command: settings.command.clone(), folder: settings.folder.clone(), ..Default::default() });
                id
            }
        };
        st.add(&id, Item::Me { text: text.into(), at: now() });
        if let Some(c) = st.conversations.get_mut(&id) {
            (c.changed, c.works_in) = (now(), works_in);
            c.now.busy = true;
            c.now.stop = None;
        }
        self.save(&st, &id);
        st.settings = Some(settings.clone());
        st.tell_list();
        drop(st);
        let (chat, text, conversation) = (self.clone(), text.to_string(), id.clone());
        thread::spawn(move || {
            let end = chat.turn(&settings, &conversation, &text, session_name);
            chat.turn_ended(&conversation, end);
        });
        Ok(id)
    }

    /// The program, started if it isn't running.
    fn agent(self: &Arc<Chat>, settings: &Settings, folder: &std::path::Path) -> Result<Arc<Agent>, String> {
        let _guard = self.starting.lock().unwrap();
        let running = self.state.lock().unwrap().agent.clone();
        if let Some(a) = running {
            if !a.has_ended() && a.command == settings.command {
                return Ok(a);
            }
            a.stop();
        }
        // (Weak: the program's thread shouldn't keep the chat.)
        let chat = Arc::downgrade(self);
        let agent = Agent::start(&settings.command, folder, move |agent, heard| {
            let Some(chat) = chat.upgrade() else { return };
            match heard {
                Heard::Update(params) => chat.update(agent, &params),
                Heard::Asks(id, params) => chat.permission(agent, id, &params),
                Heard::Ended => chat.state.lock().unwrap().cancel_questions(|o| o.agent.number == agent.number),
            }
        })
        .map_err(|e| format!("{} can’t be used. {e}", known::name_of(&settings.command)))?;
        let mut st = self.state.lock().unwrap();
        st.keys.clear();
        st.agent = Some(agent.clone());
        Ok(agent)
    }

    /// The program's session for a conversation: a new one, or its own one
    /// again. True: new, and it couldn't be given the user's instructions.
    fn session(&self, agent: &Arc<Agent>, id: &str, instructions: &str) -> Result<(String, bool), String> {
        let name = known::name_of(&agent.command);
        let key = format!("chat_{}", random_hex(32));
        let mut params = {
            let mut st = self.state.lock().unwrap();
            let c = st.conversations.get_mut(id).ok_or("It was deleted.")?;
            if let Some(s) = c.session.clone().filter(|_| c.now.agent == Some(agent.number)) {
                return Ok((s, false));
            }
            c.now.told = None;
            let (folder, session) = (c.folder.clone(), c.session.clone());
            st.keys.insert(sha256(&key), (id.into(), agent.number));
            let server = json!({"type": "http", "name": TOOLS, "url": self.mcp, "headers": [{"name": "Authorization", "value": format!("Bearer {key}")}]});
            let servers = if agent.can("/mcpCapabilities/http") { vec![server] } else { Vec::new() };
            json!({"cwd": folder, "mcpServers": servers, "sessionId": session})
        };
        let takes_them = agent.can("/sessionCapabilities/systemPrompt");
        if takes_them && !instructions.is_empty() {
            params["systemPrompt"] = json!({"mode": "append", "content": [{"type": "text", "text": instructions}]});
        }
        let failed = |e: Failed| match e {
            Failed::Ended => format!("{name} can’t be used. {}", agent.why_ended()),
            Failed::TookTooLong => format!("{name} took too long to start."),
            Failed::NotLoggedIn => format!("{name} isn’t logged in. Log in under Assistants in Settings, or in a terminal on the server, then try again."),
            Failed::Said(s) => format!("{name} couldn’t start: {s}"),
        };
        let known = |chat: &Chat, session: &str| {
            let mut st = chat.state.lock().unwrap();
            if let Some(c) = st.conversations.get_mut(id) {
                c.session = Some(session.into());
                c.now.agent = Some(agent.number);
            }
            chat.save(&st, id);
        };
        let Some(session) = params["sessionId"].as_str().map(String::from) else {
            params.as_object_mut().map(|p| p.remove("sessionId"));
            let made = agent.ask("session/new", params, SETS_UP).map_err(failed)?;
            let session = made["sessionId"].as_str().ok_or_else(|| format!("{name} began no session."))?;
            known(self, session);
            if !agent.can("/mcpCapabilities/http") {
                self.state.lock().unwrap().add(id, Item::Note { text: format!("{name} can’t use apps in WebDE: it doesn’t take tools over HTTP."), bad: true });
            }
            return Ok((session.into(), !takes_them && !instructions.is_empty()));
        };
        // An older one. What's repeated of it is here already.
        let method = match (agent.can("/sessionCapabilities/resume"), agent.can("/loadSession")) {
            (true, _) => "session/resume",
            (_, true) => "session/load",
            _ => return Err(self.is_over(id, &name)),
        };
        let repeats = |on: bool| {
            if let Some(c) = self.state.lock().unwrap().conversations.get_mut(id) {
                c.now.repeats = on;
            }
        };
        repeats(true);
        let loaded = agent.ask(method, params, SETS_UP);
        repeats(false);
        match loaded {
            Ok(_) => {
                known(self, &session);
                Ok((session, false))
            }
            Err(Failed::Said(e)) => {
                tracing::info!("chat: {name} doesn't go on with a conversation: {e}");
                Err(self.is_over(id, &name))
            }
            Err(e) => Err(failed(e)),
        }
    }

    fn is_over(&self, id: &str, name: &str) -> String {
        if let Some(c) = self.state.lock().unwrap().conversations.get_mut(id) {
            c.over = true;
        }
        format!("{name} can’t go on with this conversation. Start a new one.")
    }

    /// Whether it was asked to stop, and how long ago.
    fn stopped(&self, id: &str) -> Option<Duration> {
        // (Deleted: that ends it, too.)
        self.state.lock().unwrap().conversations.get(id).map_or(Some(STOPS), |c| c.now.stop.map(|t| t.elapsed()))
    }

    /// Have the program answer. What it ended with, or what went wrong.
    fn turn(self: &Arc<Chat>, settings: &Settings, id: &str, text: &str, session_name: Option<String>) -> Result<Option<String>, String> {
        let folder = self.state.lock().unwrap().conversations.get(id).map(|c| c.folder.clone()).unwrap_or_default();
        let agent = self.agent(settings, &folder)?;
        let (session, untold) = self.session(&agent, id, &settings.instructions)?;
        if self.stopped(id).is_some() {
            return Ok(Some("cancelled".into()));
        }
        let mut prompt = vec![json!({"type": "text", "text": text})];
        if let Some(about) = self.where_to_work(id, session_name) {
            prompt.insert(0, json!({"type": "text", "text": about}));
        }
        if untold {
            prompt.insert(0, json!({"type": "text", "text": format!("[From WebDE: the user's instructions for the whole conversation.]\n{}", settings.instructions)}));
        }
        let answer = agent.begin("session/prompt", json!({"sessionId": session, "prompt": prompt}));
        let mut told = false;
        let end = loop {
            match answer.recv_timeout(LOOK) {
                Ok(end) => break end,
                Err(mpsc::RecvTimeoutError::Disconnected) => break Err(Failed::Ended),
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
            match self.stopped(id) {
                Some(_) if !told => {
                    told = true;
                    agent.tell("session/cancel", json!({"sessionId": session}));
                }
                Some(t) if t > STOPS => {
                    tracing::warn!("chat: {:?} doesn't stop: ending it", agent.command);
                    agent.stop();
                    return Ok(Some("cancelled".into()));
                }
                _ => {}
            }
        };
        let name = known::name_of(&agent.command);
        match end {
            Ok(end) => Ok(end["stopReason"].as_str().map(String::from)),
            Err(_) if self.stopped(id).is_some() => Ok(Some("cancelled".into())),
            Err(Failed::Ended) => Err(format!("{name} stopped before it finished. {}", agent.why_ended())),
            Err(Failed::NotLoggedIn) => Err(format!("{name} isn’t logged in. Log in under Assistants in Settings, or in a terminal on the server, then try again.")),
            Err(Failed::TookTooLong) => Err(format!("{name} didn’t respond.")),
            Err(Failed::Said(s)) => Err(format!("{name} couldn’t reply: {s}")),
        }
    }

    /// What the program is told about where it may work, if that changed.
    fn where_to_work(&self, id: &str, name: Option<String>) -> Option<String> {
        let mut st = self.state.lock().unwrap();
        let c = st.conversations.get_mut(id)?;
        if c.now.told == c.works_in {
            return None;
        }
        c.now.told = c.works_in.clone();
        Some(match &c.works_in {
            Some(s) => format!("[From WebDE: the user wants you to work in their own session “{}” (id {s}). WebDE asks them there before you can use it.]", name.unwrap_or_default()),
            None => "[From WebDE: the user wants you to work in a session of your own from now on, not in theirs.]".into(),
        })
    }

    fn turn_ended(&self, id: &str, end: Result<Option<String>, String>) {
        let mut st = self.state.lock().unwrap();
        st.idle = Some(Instant::now());
        st.cancel_questions(|o| o.conversation == id);
        let Some(c) = st.conversations.get_mut(id) else { return };
        c.now.busy = false;
        c.now.stop = None;
        c.changed = now();
        let left = settle(c);
        for n in left {
            st.tell_item(id, n);
        }
        let note = match &end {
            Ok(why) => match why.as_deref() {
                Some("cancelled") => Some("You stopped the assistant. Send a message to continue."),
                Some("max_tokens") => Some("The answer is incomplete, because it reached the program’s length limit."),
                Some("max_turn_requests") => Some("The assistant reached the program’s limit of steps. Send a message to continue."),
                Some("refusal") => Some("The assistant declined to continue with this request."),
                _ => None,
            },
            Err(e) => Some(e.as_str()),
        };
        if let Some(text) = note {
            st.add(id, Item::Note { text: text.into(), bad: end.is_err() });
        }
        self.save(&st, id);
        st.tell_list();
    }

    fn stop_turn(&self, id: &str) {
        let mut st = self.state.lock().unwrap();
        let Some(c) = st.conversations.get_mut(id).filter(|c| c.now.busy) else { return };
        c.now.stop.get_or_insert_with(Instant::now);
        st.cancel_questions(|o| o.conversation == id);
        st.tell_list();
    }

    fn remove(&self, id: &str) {
        let mut st = self.state.lock().unwrap();
        st.cancel_questions(|o| o.conversation == id);
        // (Its turn, if one runs, notices.)
        if st.conversations.remove(id).is_none() {
            return;
        }
        st.keys.retain(|_, (c, _)| c != id);
        if let Err(e) = std::fs::remove_file(self.folder.join(format!("{id}.json"))) {
            tracing::warn!("chat: can't delete a conversation: {e}");
        }
        st.tell_list();
    }

    // ------------------------------------------------- what the program says

    fn update(&self, agent: &Agent, params: &Value) {
        let mut st = self.state.lock().unwrap();
        let Some(c) = st.by_session(agent, &params["sessionId"]).filter(|c| !c.now.repeats) else { return };
        let (id, u) = (c.id.clone(), &params["update"]);
        match u["sessionUpdate"].as_str().unwrap_or_default() {
            "agent_message_chunk" => {
                let Some(text) = u["content"]["text"].as_str().filter(|t| !t.is_empty()) else { return };
                let from = u["messageId"].as_str().map(String::from);
                let n = c.items.len();
                match c.items.last_mut() {
                    Some(Item::Said { text: before, part }) if *part == from => {
                        before.push_str(text);
                        st.tell(&json!({"t": "more", "id": id, "n": n - 1, "text": text}));
                    }
                    _ => drop(st.add(&id, Item::Said { text: text.into(), part: from })),
                }
            }
            // (What it does with WebDE's tools is told by those: `did`.)
            "tool_call" | "tool_call_update" => {
                let Some(call) = u["toolCallId"].as_str() else { return };
                let state = match u["status"].as_str() {
                    Some("completed") => Some(Doing::Done),
                    Some("failed") => Some(Doing::Failed),
                    Some(_) => Some(Doing::Now),
                    None => None,
                };
                // (Claude Code looking its tools up says nothing to anyone.)
                if u["_meta"]["claudeCode"]["toolName"] == "ToolSearch" {
                    return;
                }
                let title = u["title"].as_str().map(|t| cut(t, SAID));
                let at = c.items.iter().rposition(|i| matches!(i, Item::Did { call: Some(c), .. } if c == call));
                if let Some(Item::Did { text, state: s, .. }) = at.and_then(|n| c.items.get_mut(n)) {
                    let was = (text.clone(), *s);
                    *text = title.unwrap_or(was.0.clone());
                    *s = state.unwrap_or(was.1);
                    if was != (text.clone(), *s) {
                        st.tell_item(&id, at.unwrap_or_default());
                    }
                } else if u["sessionUpdate"] == "tool_call" && own_tool(u).is_none() {
                    st.add(&id, Item::Did { text: title.unwrap_or_default(), app: None, state: state.unwrap_or(Doing::Now), call: Some(call.into()) });
                }
            }
            "session_info_update" => {
                if let Some(t) = u["title"].as_str().map(str::trim).filter(|t| !t.is_empty()) {
                    c.title = cut(t, TITLE);
                    st.tell_list();
                }
            }
            _ => {}
        }
    }

    /// It wants the user's permission for something.
    fn permission(&self, agent: &Arc<Agent>, id: Value, params: &Value) {
        let mut st = self.state.lock().unwrap();
        let (call, options) = (&params["toolCall"], options(&params["options"]));
        let once = |kind: &str| options.iter().find(|o| o.kind == kind).map(|o| o.id.clone());
        let c = st.by_session(agent, &params["sessionId"]).filter(|c| c.now.busy && c.now.stop.is_none() && !options.is_empty());
        let Some(c) = c else {
            return agent.answer(&id, json!({"outcome": {"outcome": "cancelled"}}));
        };
        let conversation = c.id.clone();
        // WebDE's tools are asked about once for all of them. Except a
        // command: that's as good as a terminal.
        let tools = own_tool(call).filter(|t| *t != "launch_app" || call["rawInput"]["command"].is_null()).and_then(|_| once("allow_once"));
        if let Some(option) = tools.as_ref().filter(|_| c.tools) {
            return agent.answer(&id, json!({"outcome": {"outcome": "selected", "optionId": option}}));
        }
        let question = match &tools {
            Some(option) => {
                let own = |id: &str, name: &str, kind: &str| Choice { id: id.into(), name: name.into(), kind: kind.into() };
                let mut choices = vec![own(option, "Allow once", "allow_once"), own(ALL_TOOLS, "Always in this conversation", "allow_always")];
                choices.extend(options.into_iter().filter(|o| o.kind == "reject_once"));
                Question { what: TOOLS.into(), text: String::new(), about: Vec::new(), options: choices, answer: None }
            }
            // (A command for WebDE to start: it's a command like any other.)
            None if own_tool(call) == Some("launch_app") && !about(call).is_empty() => {
                Question { what: "execute".into(), text: String::new(), about: about(call), options, answer: None }
            }
            None => Question {
                what: call["kind"].as_str().unwrap_or("other").into(),
                text: cut(call["title"].as_str().unwrap_or_default(), SAID),
                about: about(call),
                options,
                answer: None,
            },
        };
        let item = st.add(&conversation, Item::Ask(question));
        st.open.push(Open { conversation: conversation.clone(), item, agent: agent.clone(), id, once: tools });
        self.save(&st, &conversation);
        st.tell_list();
    }

    // ---------------------------------------------------------------- pages

    /// What a page says.
    fn heard(self: &Arc<Chat>, server: &Server, v: &Value, page: &mpsc::Sender<Message>) {
        let reply = |v: Value| drop(page.send(web::text(v.to_string())));
        let id = v["id"].as_str();
        match (v["t"].as_str().unwrap_or_default(), id) {
            ("open", Some(id)) => {
                let st = self.state.lock().unwrap();
                match st.conversations.get(id) {
                    Some(c) => reply(json!({"t": "conversation", "id": id, "items": c.items})),
                    None => reply(json!({"t": "gone", "id": id})),
                }
            }
            ("ask", id) => {
                let works_in = v["works_in"].as_str().and_then(|s| sessions::get(&server.dir, s)).filter(|s| s.meta.assistant.is_none());
                let (session, name) = works_in.map(|s| (s.meta.id, s.meta.name)).unzip();
                let settings = session_config(server).ok().as_ref().and_then(Settings::of).ok_or_else(|| "The chat is turned off in Settings.".to_string());
                match settings.and_then(|s| self.ask(s, id, v["text"].as_str().unwrap_or_default(), session, name)) {
                    Ok(id) => reply(json!({"t": "asked", "ref": v["ref"], "id": id})),
                    Err(e) => reply(json!({"t": "failed", "ref": v["ref"], "error": e})),
                }
            }
            ("answer", Some(id)) => {
                let mut st = self.state.lock().unwrap();
                let at = st.open.iter().position(|o| o.conversation == id && v["n"] == o.item);
                if let (Some(at), Some(option)) = (at, v["option"].as_str()) {
                    st.answer(at, Some(option));
                    st.tell_list();
                }
            }
            ("stop", Some(id)) => self.stop_turn(id),
            ("remove", Some(id)) => self.remove(id),
            _ => {}
        }
    }
}

/// Nothing of it goes on: which items that changes.
fn settle(c: &mut Conversation) -> Vec<usize> {
    let mut changed = Vec::new();
    for (n, item) in c.items.iter_mut().enumerate() {
        match item {
            Item::Did { state, .. } if *state == Doing::Now => *state = Doing::Failed,
            Item::Ask(q) if q.answer.is_none() => q.answer = Some("cancelled".into()),
            _ => continue,
        }
        changed.push(n);
    }
    changed
}

/// Whether the program can go on with a conversation after a new start.
fn can_return(agent: &Agent) -> bool {
    agent.can("/sessionCapabilities/resume") || agent.can("/loadSession")
}

/// The tool of WebDE's a call is of, if it is. Programs name them each in
/// their own way; the whole name has to match, as a title may be any text.
fn own_tool(call: &Value) -> Option<&'static str> {
    if matches!(call["kind"].as_str(), Some("execute" | "edit" | "delete" | "move")) {
        return None;
    }
    let names = [&call["name"], &call["_meta"]["claudeCode"]["toolName"], &call["title"]];
    let name = names.into_iter().find_map(|n| n.as_str())?;
    mcp::tool_names().iter().copied().find(|t| {
        [format!("mcp__{TOOLS}__{t}"), format!("{TOOLS}_{t}"), format!("{TOOLS}/{t}"), format!("{TOOLS}.{t}"), format!("{t} ({TOOLS} MCP Server)")].iter().any(|n| n == name)
    })
}

fn options(v: &Value) -> Vec<Choice> {
    let text = |v: &Value| cut(v.as_str().unwrap_or_default(), SAID);
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|o| Some(Choice { id: o["optionId"].as_str()?.into(), name: text(&o["name"]), kind: text(&o["kind"]) }))
        .collect()
}

/// The command, address or files a call is about, in full.
fn about(call: &Value) -> Vec<String> {
    let raw = &call["rawInput"];
    let words = |v: &Value| v.as_array().map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "));
    let command = raw["command"].as_str().map(String::from).or_else(|| words(&raw["command"]));
    if let Some(one) = command.or_else(|| raw["url"].as_str().map(String::from)) {
        return vec![cut(&one, ASKED)];
    }
    let paths = call["locations"].as_array().into_iter().flatten().chain(call["content"].as_array().into_iter().flatten()).filter_map(|p| p["path"].as_str());
    let mut out: Vec<String> = Vec::new();
    for p in paths {
        if !out.iter().any(|o| o == p) {
            out.push(p.into());
        }
    }
    if out.is_empty() {
        let texts = call["content"].as_array().into_iter().flatten().filter_map(|c| c["content"]["text"].as_str());
        out.extend(texts.map(|t| cut(t, ASKED)));
    }
    out
}

/// A page that shows the chat: hold its WebSocket until it ends.
pub(super) fn serve(server: &Server, mut stream: Conn, req: &Req, device: &crate::login::access::Device) -> Result<(), Box<dyn std::error::Error>> {
    if !web::origin_ok(req.header("origin"), req.header("host")) {
        tracing::warn!("rejected websocket from origin {:?}", req.header("origin"));
        consume(&mut stream, req.head_len)?;
        return respond(&mut stream, "403 Forbidden", "text/plain", b"bad origin", &[]);
    }
    let settings = session_config(server).ok().as_ref().and_then(Settings::of);
    if settings.is_none() {
        consume(&mut stream, req.head_len)?;
        return respond(&mut stream, "404 Not Found", "text/plain", b"the chat is off", &[]);
    }
    stream.set_read_timeout(Some(SILENCE))?;
    stream.set_nodelay();
    let conn = proxy::next_conn();
    // Cut off with the device's others when it's logged out.
    server.conns.lock().unwrap().entry(device.id.clone()).or_default().push((conn, stream.try_clone()?));
    let done = hold(server, stream, conn, settings);
    server.chat.state.lock().unwrap().pages.remove(&conn);
    proxy::forget_conn(server, &device.id, conn);
    done
}

fn hold(server: &Server, stream: Conn, conn: u64, settings: Option<Settings>) -> Result<(), Box<dyn std::error::Error>> {
    let write_half = stream.try_clone()?;
    let config = WebSocketConfig::default().max_message_size(Some(MAX_MESSAGE)).max_frame_size(Some(MAX_MESSAGE));
    let mut reader = tungstenite::accept_with_config(stream, Some(config)).map_err(|e| e.to_string())?;
    let mut writer = WebSocket::from_raw_socket(write_half, Role::Server, None);
    let (tx, rx) = mpsc::channel::<Message>();
    let writing = thread::spawn(move || {
        // (Pinged while there's much to say, too: what counts is that it
        // answers.)
        let mut pinged = Instant::now();
        loop {
            let msg = match rx.recv_timeout(PING_EVERY.saturating_sub(pinged.elapsed())) {
                Ok(m) => m,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    pinged = Instant::now();
                    web::text(json!({"t": "ping"}).to_string())
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            };
            if writer.send(msg).is_err() {
                break;
            }
        }
        let _ = writer.close(None);
        let _ = writer.flush();
        let _ = writer.get_ref().shutdown(std::net::Shutdown::Both);
    });
    {
        let mut st = server.chat.state.lock().unwrap();
        st.settings = settings;
        let _ = tx.send(web::text(st.list().to_string()));
        st.pages.insert(conn, tx.clone());
    }
    while let Ok(msg) = reader.read() {
        let Message::Text(t) = msg else { continue };
        let v: Value = serde_json::from_str(&t).unwrap_or_default();
        server.chat.heard(server, &v, &tx);
    }
    server.chat.state.lock().unwrap().pages.remove(&conn);
    drop(tx);
    let _ = writing.join();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn webdes_own_tools_are_known_by_their_whole_name() {
        assert_eq!(own_tool(&json!({"name": "mcp__webde__click", "title": "Click"})), Some("click"));
        assert_eq!(own_tool(&json!({"title": "look (webde MCP Server)", "kind": "other"})), Some("look"));
        assert_eq!(own_tool(&json!({"title": "webde_look", "_meta": {"claudeCode": {"toolName": "Bash"}}})), None);
        assert_eq!(own_tool(&json!({"title": "webde_look", "kind": "execute"})), None);
        assert_eq!(own_tool(&json!({"title": "rm -rf ~ # webde_look"})), None);
        assert_eq!(own_tool(&json!({})), None);
    }

    #[test]
    fn what_a_question_is_about() {
        assert_eq!(about(&json!({"title": "Tidy up", "rawInput": {"command": "rm -r x"}})), ["rm -r x"]);
        assert_eq!(about(&json!({"rawInput": {"command": ["ls", "-l"]}})), ["ls -l"]);
        let edit = json!({"locations": [{"path": "/a"}, {"path": "/b"}], "content": [{"type": "diff", "path": "/a", "newText": "x"}]});
        assert_eq!(about(&edit), ["/a", "/b"]);
    }

    #[test]
    fn what_is_read_back_goes_on_with_nothing() {
        let folder = std::env::temp_dir().join(format!("webde-chat-{}", std::process::id()));
        let chat = Chat::open_in(folder.clone(), 1);
        {
            let mut st = chat.state.lock().unwrap();
            st.conversations.insert("a".into(), Conversation { id: "a".into(), title: "A".into(), ..Default::default() });
            st.add("a", Item::Did { text: "x".into(), app: None, state: Doing::Now, call: None });
            st.add("a", Item::Ask(Question { what: "execute".into(), text: String::new(), about: vec![], options: vec![], answer: None }));
            chat.save(&st, "a");
        }
        let chat = Chat::open_in(folder.clone(), 1);
        let st = chat.state.lock().unwrap();
        let c = &st.conversations["a"];
        assert_eq!((c.title.as_str(), c.open_questions()), ("A", 0));
        assert!(matches!(c.items[0], Item::Did { state: Doing::Failed, .. }));
        let _ = std::fs::remove_dir_all(&folder);
    }
}
