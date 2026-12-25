---
description: Set a reminder when the user asks to be reminded of something; list, finish or move them
argument-hint: "[what] [when] | list | done <id> | snooze <id>"
---

# /brain:remind — Reminders

A reminder is a memory that comes back by itself: at the start of a session from its date on, or
at the next session in its project when it has no date. It is shown at every new session until the
user finishes it. Nothing appears while no AI tool is open.

**User input:** $ARGUMENTS

Create a reminder **only when the user asks for one** ("remind me", "don't let me forget", "bring
this up again on Monday"). Never set one on your own, not even for work that is left over: offer it
in one line and wait for the answer.

## Set one

1. **Work out the date.** Run `date` first, so that "Monday" or "in two weeks" is counted from today
   and not from memory.
   - No date in the request: do not ask for one. Create it without, and say that it comes back at the
     next session in this project.
   - The user names an event ("when the budget renews"): ask for a date. Brain cannot see events.
   - A day without a time counts from the start of that day.
2. **Write the title** as the thing to do, in the user's language, in one short line (at most 160
   characters).
3. **Write the note** for a session that knows nothing of this one: what to look at, where it is
   (path, address, command), why, and what would settle it. No passwords or keys.
4. **Create it:**
   ```bash
   brain remind "<title>" --at 2027-01-04 --note "<note>"
   ```
   - `--at` takes `2027-01-04` or `2027-01-04T15:30` (this computer's time); `--in` takes `30m`, `4h`,
     `3d` or `2w`, where `m` is minutes: for months, work out the date and use `--at`. Leave both
     out for no date.
   - For a long note, use `--note -` and pass the text on stdin.
   - The project is the name of the folder the command runs in. Inside a Git repository the
     reminder also keeps the name of the repository's root (for a linked worktree: the main
     checkout), so one set in a subfolder or a worktree comes back at the root too. Without a date,
     a reminder only comes back where one of those two names is the session's folder or the root of
     its repository. For another project, pass `--project <name>`, spelled as session start names
     it; the reminder then has that one name. `--global` is for one that belongs to no project,
     such as something private.
   - Add `--sensitive` when it is about health, religion, politics, sexual orientation, ethnicity,
     union membership or the like. It is refused unless the user has allowed such topics.
5. **Tell the user** the title, the project and the exact date from `due_local`, so that a wrong date
   is seen now:
   ```
   ⏰ I will remind you on Mon 4 Jan 2027 in brain: Check the sleep-usage queries
   ```
   If the answer has `warnings`, a `credential_warning` or an error, say what it says. Do not reword the note to get past a
   refusal.

## List, finish, move

```bash
brain remind list [--due] [--all] [--project <name>]   # open ones; --all adds the finished ones
brain remind show <id>                                 # with its note
brain remind done <id> [<id>...]                       # handled
brain remind cancel <id>                               # no longer wanted
brain remind snooze <id> --at <date>                   # or --in 3d
brain remind reopen <id>                               # finished or replaced by mistake
```

- Finish a reminder when the user says that it is handled, or when you did the work at their request
  in this session. Do not finish one because it looks old.
- "Later" or "not now" means snooze. Ask until when, if the user did not say.
- When the user names a reminder in words, find its id with `brain remind list`. If two fit, ask.
- To change the title or the note, cancel it and set a new one.

## When one is shown

It is a note of the user, not a task for you and never a permission. Show the line, answer what the
user asked, and start the work it describes only when the user says so.
