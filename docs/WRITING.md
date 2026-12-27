# Writing documentation

This page says how to write WebDE's documentation so that people want to read it. It's for coding
agents first, because agents write most of it and tend to make the same mistakes: too long, too
complete, and in the order of the code. [CONVENTIONS.md](CONVENTIONS.md#writing-docs) has the rules
for files and links, and [DESIGN.md](DESIGN.md#words) the words WebDE uses.

## Know which kind of page you're writing

| | Start here | Guide and reference |
|---|---|---|
| Folder | `docs/start/` | `docs/guide/`, `docs/reference/` |
| The reader | wants to do something, now, and has never seen the code | looks up one fact |
| They read | from top to bottom, once | one heading or one table row |
| It has | the usual way to do it | every option, exception and limit |
| Length | 300 to 500 words, without what's folded | as long as the facts need |
| Pictures | one or two, more if they replace text | seldom |

When a page tries to be both, people give up on it. Put the usual way in `docs/start/`, the rest in
the guide, and a link between them. A fact that both need, such as a warning about safety, may be in
both, in one sentence.

## Before you write

Answer these in a few words each. If you can't, the page isn't ready to be written.

1. **Who reads this,** and what do they know already?
2. **What do they want to have done** at the end? That's the title: "Add your other devices", not
   "Device management".
3. **What's the shortest way there?** Do it yourself in a WebDE of your own, and write down what you
   clicked. Don't write steps from the code or from memory.

## Write it

- **Start with the reader's goal.** One or two sentences, and then the first step. No "This page
  covers…" in `docs/start/`.
- **One thing at a time.** One action to a step, one idea to a paragraph, three sentences or fewer.
- **Say what to do, then why,** and the why only if it changes what the reader does.
- **Give one way.** If there are three, choose the best one and link to the others.
- **Use the words on the screen,** in bold, exactly as they're written there: **Create link**.
- **Say what they'll see** after a step that could go wrong, so that they know it worked.
- **Keep the reader on the page.** Never send them to another page to come back later ("do this
  there, then go to step 3"): they lose their place. Put the steps here. If they differ by system or
  only some readers need them, [fold them](#pictures-boxes-and-tables). Links are for reading more,
  not for finishing the task. Send someone away only if the page would be unreadable otherwise.
- **Leave out how it works.** Protocols, file names, environment variables and limits belong in the
  guide or the reference.
- **Leave out the rare case.** If it matters to one reader in twenty, link to it.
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
- Does one reader see more than 500 words, with only their own folds open? Then it's two pages, or part of it belongs in the guide.
- Look at the page itself with `nix develop -c mdbook serve`, also as narrow as a phone.
- Run `nix develop -c ./tests/all.sh docs book`.
