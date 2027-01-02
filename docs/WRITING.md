# Writing documentation

This page says how to write WebDE's documentation so that people want to read it. It's for coding
agents first, because agents write most of it and tend to make the same mistakes: too long, too
complete, and in the order of the code. [CONVENTIONS.md](CONVENTIONS.md#writing-docs) has the rules
for files and links, and [DESIGN.md](DESIGN.md#words) the words WebDE uses.

## Know which kind of page you're writing

WebDE's documentation exists twice, with the same information:

| | The manual | The docs |
|---|---|---|
| Folder | `manual/` | `docs/` |
| Where it's read | on [the website](https://presi300.github.io/WebDE/docs/) | as files, on GitHub or in an editor |
| The reader | uses WebDE, and has never seen the code | develops it, or is a coding agent |
| They read | from top to bottom, once | one heading or one table row, found by searching |
| It has | the usual way, and the rest folded | every option, exception and limit, with exact names |
| Length | 300 to 500 words, without what's folded | as long as the facts need |
| Pictures | one or two, more if they replace text | none |

Most of this page is about the manual, because it's the harder one. For `docs/`, be exact and brief, and say each
thing in one place.

**Only in `docs/`:** how WebDE works inside. That's `docs/reference/` and the pages about the code. The manual
explains it in plain words on two pages (`manual/build/`), and links there.

**One text for everyone.** Don't split a page by operating system. Give the steps once, and say what differs where it
differs. Only the steps of the installation have a chooser.

## Keep both the same

Each page of the manual says at its top which pages of `docs/` it covers:

```markdown
<!-- covers: docs/guide/sessions.md, docs/guide/windows.md -->
```

When one of those changes, `tests/docs.py` fails. Then:

1. Read what changed (`git diff`), and the pages of the manual that the check names.
2. Change them if something that a user does, sees or runs into is different now.
3. Say that you've compared them:

   ```sh
   python3 tests/docs.py --compared docs/guide/sessions.md
   ```

This writes the page's checksum to `manual/covers.txt`. Commit it with the change. Don't run it only to make the check
pass: nothing else notices when the two differ.

The other way round, nothing checks. If you add a fact to the manual, look for it in `docs/`, and add it there too.

## Before you write

Answer these in a few words each. If you can't, the page isn't ready to be written.

1. **Who reads this,** and what do they know already?
2. **What do they want to have done** at the end? That's the title: "Add your other devices", not
   "Device management".
3. **What's the shortest way there?** Do it yourself in a WebDE of your own, and write down what you
   clicked. Don't write steps from the code or from memory.

## Write it

- **Start with the reader's goal.** One or two sentences, and then the first step. No "This page
  covers…".
- **One thing at a time.** One action to a step, one idea to a paragraph, three sentences or fewer.
- **Say what to do, then why,** and the why only if it changes what the reader does.
- **Give one way.** If there are three, choose the best one and fold the others.
- **Use the words on the screen,** in bold, exactly as they're written there: **Create link**.
- **Say what they'll see** after a step that could go wrong, so that they know it worked.
- **Keep the reader on the page.** Never send them to another page to come back later ("do this
  there, then go to step 3"): they lose their place. Put the steps here. If they differ by system or
  only some readers need them, [fold them](#pictures-boxes-and-tables). Links are for reading more,
  not for finishing the task. Send someone away only if the page would be unreadable otherwise.
- **Leave out how it works.** Protocols and the names of things in the code belong in `docs/`.
- **Fold the rare case.** What matters to one reader in twenty goes into a `<details>` with a line that
  tells the others to skip it.
- **Talk to the reader** as "you", in the present tense. Write like someone explaining it at the
  next desk. No selling ("powerful", "seamless") and no belittling ("simply", "just", "obviously").

## An example

Before. Everything in it is true, and nobody finishes it:

> Each browser logs in once, with a one-time link or a pairing code, and then stays logged in. The
> login is stored in a cookie that lasts for a year after its last use. The link is given for each
> of the server's addresses. A link and its code can be used once between them, and expire after 10
> minutes. The code has 12 characters and doesn't use 0, O, 1, I or L.

After. The reader's phone is logged in:

> 1. Go to **Settings → Devices & login → Add a device**, enter a name, and click **Create link**.
> 2. Scan the QR code with the new device, or open the link there.
>
> The link works once, for 10 minutes.

The cookie and the characters are still written down, in [Logging
in](guide/logging-in.md#one-time-links-and-pairing-codes), for whoever looks for them.

## Pictures, boxes and tables

- **A picture** shows where something is or what it should look like. Put it right after the text it
  belongs to. Its alternative text says what's in it, for people who can't see it.
- **Numbers on a picture** match a numbered list below it. That's the best way to explain a screen
  with several parts.
- **Boxes** are for what the reader mustn't miss. `> [!WARNING]` is for losing data or safety,
  `> [!TIP]` for something that saves trouble. Two to a page at most, because more of them get
  skipped.
- **Folding** (`<details>`) is for what only some readers need: the steps for one system, or a long
  configuration file. The line that stays visible says whom it's for ("If WebDE runs in Docker").
  Leave a blank line after it, or the Markdown inside isn't read as such.
- **Tables** are for looking something up or choosing. Steps are a numbered list.

### Taking the pictures

`nix develop -c ./contrib/docs-pictures.sh` takes all of them again, and with a name only that one.
What each shows is in `tests/browser/pictures/docs.spec.ts`: add a test named after the picture.
Don't take them by hand, or they can't be repeated when WebDE's look changes.

> [!WARNING]
> The website is public. Look at every picture before you commit it: no real names, addresses,
> network folders, installed apps or login links. The script keeps out the ones we know of.

## Before you're done

- Read only the title, the headings and the bold words. Do they tell the story?
- Follow the steps in a WebDE of your own, exactly as written.
- Take out a quarter of the words. What did the reader lose? Usually nothing.
- Can they finish without leaving the page?
- Does one reader see more than 500 words, with only their own folds open? Then it's two pages, or part of it should be folded.
- Look at the page itself with `nix develop -c mdbook serve`, also as narrow as a phone.
- Run `nix develop -c ./tests/all.sh docs book`.
