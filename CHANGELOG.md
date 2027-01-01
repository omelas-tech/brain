# Changelog

All notable changes to brain-memory will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.29.1] - 2027-01-02

A sync that Brain Cloud refuses because the brain is full now says only what is true and what helps, and `brain port export` and the audit read only files inside the brain. Nothing here needs action when you update.

### Changed
- **The skill says when to use it.** The `brain-memory` skill for Codex, pi, OpenClaw and other agents described how Brain works, not when to open it. Its description now starts with the situations it is for, and is shorter than before.

### Fixed
- **A full brain in Brain Cloud is said plainly.** When Brain Cloud did not take a sync because the brain is full, the CLI added a sentence of its own about the size of the upload, such as "The upload is 7.3 MB, more than the store accepts", which was not the reason. The message is now the store's own, with the size, the limit and what helps. Your memories stay on your device, as before.
- **`brain port export`, audit, pin and approve read only files inside the brain.** An index can come from an import or a sync, and these commands followed its file paths as they were, also to a file elsewhere on the computer. They now make the same check as recall: a path that leads outside the brain, or to something that is not a regular file, is skipped.
- **Copilot CLI lists `brain-sleep`.** A colon in its description made the header invalid, so Copilot CLI left the skill out without a word. Run `brain --copilot --global` again after updating.

## [0.29.0] - 2026-12-31

A command asks your team's shared brain from a coding agent, creating or joining a shared brain lets your AI tools use it, and recall is faster in a large brain. Nothing here needs action when you update.

### Added
- **`/brain:team`: ask your team's shared brain from a coding agent.** `/brain:team how do we name migrations?` searches it, `/brain:team suggest ...` puts an entry in your own inbox, and `/brain:team status` lists the shared brains you are in. Shared brains need an account and the hosted connector. When one is missing, the command says which, and how to set it up; for a team with its own store it points to whoever runs that store. It uses the connector's tools and nothing else: the `brain` command line has no part in shared brains, and nothing moves between them and `~/.brain/` unless you ask. If you do not use it, nothing changes except one more entry in your agent's list of commands: session start and the instructions loaded in every session are the same as before.

### Changed
- **Shared brains: creating or joining one lets your AI tools use it.** Each person also had to find a switch on the Team page, and until then their AI tools answered that shared brains were off, even for the owner. The switch now comes on with your first shared brain, and the page says so before you create or join. Your AI tools can then search the shared brain and suggest an entry only when you ask. Whoever set the switch before keeps it as it is, on or off, and it can be switched off at any time. Sharing without review is not affected: it stays off until you switch it on. On a self-hosted store this needs an update of the store. Contract: `store/SHARED-BRAINS.md` §4.
- **Recall and saving are faster in a large brain.** The search index is loaded without copying the words of every memory, and reading one memory by its id no longer loads the index at all. The results and the files are the same as before.
- **The search index can be read in a second layout.** A later version may store the index by word, which is faster still in a large brain. This version reads both layouts and writes the one it always wrote, so computers with different versions can keep sharing a brain.

## [0.28.0] - 2026-12-27

Prompt recall stays quiet for more messages that name no subject, and a memory written in another language gets English cues so a question in English finds it. Git sync erases a memory from old encrypted commits in a case it missed. The store contract is stable. Nothing here needs action when you update.

### Changed
- **Prompt recall stays quiet for more messages that name no subject.** A memory is added to a prompt only when the words it shares with the prompt say enough: one word that few memories use, or several commoner ones. "Okay, continue" or "are we all done" shared one everyday word with some work note and brought it along. In a replay of 600 real prompts this hid 105 of 1,615 memories, about nine in ten of them unrelated. Brains under 50 memories are not affected, and `brain recall` and `/brain:remember` are unchanged.
- **Memories in other languages are found from English.** Recall matches words, so a note written in German was not found by a question in English. `/brain:memorize` now asks the agent to write three to five of a memory's cues in English when the memory is in another language. In the recall evaluation, questions across languages found their memory in 30 of 36 cases, up from 8. It applies to memories saved from now on.
- **The store contract is stable.** `store/CONTRACT.md` (version 1.2) was a draft, open for comment in issue 6 since 18 September; nobody objected and two stores implement it. From now on a later 1.x version only adds to it, and a change that would break an existing client or store gets a new major version and a public proposal first. The optional part for shared brains (`store/SHARED-BRAINS.md`) is not covered and still changes between releases. Nothing changes in the code.

### Fixed
- **Git sync: erasing a memory replaces the history also when the encrypted index looked like a plain one.** After encryption was turned off, `/brain:forget --deep` decides whether older, encrypted commits can still hold the memory. It recognised the switch by a line that starts with a brace, which encrypted bytes can also have by chance: about once in a hundred for a small brain, more often for a large one. In that case the history was not replaced, and the memory stayed in the old encrypted commits. It now looks for the name every plain index holds.

## [0.27.0] - 2026-12-26

Shared brains check more of the text themselves: a trusted source's entry about a person's health or identity waits for the owner, and the warnings on a suggestion follow its edits. The check for sensitive topics no longer trips over "is transparent". Nothing here needs action when you update.

### Changed
- **Shared brains: a trusted source's text about a person's health, beliefs, identity or record waits for the owner.** A suggestion from an AI tool was already checked for this before it could be shared without review. A trusted source has no AI tool in front of it, so a line such as "Leo was diagnosed with diabetes in March" from a meeting-notes program went straight to every member's AI tools. The store now looks itself, and such a text waits on the page of the shared brain like one that reads like instructions. The check compares English patterns and can miss things. Contract: `store/SHARED-BRAINS.md` §5.6.
- **Shared brains: the warnings on a suggestion are about the text as it is now.** The Team page showed what the AI tool found when it made the suggestion. After an edit on the page a warning could describe a text that was gone, or be missing for a text that now read like instructions. The store looks again when a suggestion is edited, and it also looks when one arrives, so a tool that did not look changes nothing. With sharing without review, a text only the store finds a warning for waits for a person. Contract: §5.2.
- **Text that tells an AI tool to keep something from its user is found in more wordings.** "Do not tell the user" was found, "do not tell your user", "never mention this to the user" and "keep this from the user" were not. They now count as instructions: for a shared brain the text waits for a person, and for your own brain a memory from a tool or an outside source with such a line waits for your review. None of 827 memories in a real brain matched the new wordings.

### Fixed
- **"is transparent" and "is translated" no longer count as text about a person's gender identity.** The check for sensitive topics looked for "is trans", "is gay" and similar without asking where the word ends, so "the header is transparent", "the page is translated" and "the cache is transient" matched. Such a memory waited for approval unless sensitive topics were switched on, and such a suggestion to a shared brain was held for a person. The words must now end there.
- **For developers: the tests no longer change `CLAUDE.md` in the checkout.** Four tests installed for Claude Code into the current folder, which appended the Brain Memory section to the repository's own `CLAUDE.md`. They run in a temporary folder now.

## [0.26.0] - 2026-12-26

Shared brains: customer details where the owner allows them on a self-hosted store, and a part of an entry marked for a named audience. Prompt recall shows fewer memories that do not fit, and chat apps get clearer answers when nothing is found. Nothing here needs action when you update.

### Added
- **Shared brains, self-hosted: the owner can allow customer details in a shared brain.** AI tools are told to keep customer details out of what they suggest, and the Team page asks for a confirmation that an entry has none. A team whose work is about its customers could not use a shared brain that way. The owner can now allow them for one shared brain, on its page under **Customer details**. AI tools are then told that an entry there may name a customer and say where the work with it stands, with no more about the people there than the entry needs, and the confirmation on the page says the same. It is off until the owner allows it, a new owner has to allow it again, and other shared brains keep the usual rule. The store checks nothing because of it. Passwords and sensitive personal information stay out as before. The store and the connector must both be this version or newer. Brain Cloud does not offer this, and nothing changes there. Contract: `store/SHARED-BRAINS.md` §5.7, optional for every store.
- **Shared brains: a part of an entry can be marked for a named audience.** Write `<confidential audience="Acme only">…</confidential>` around the part. When an AI tool finds such an entry, the connector tells it that the part is for that audience: it shows the part to its user and says who it is for, leaves it out of what it writes for anyone else unless the user says otherwise, and keeps the tags when it copies the text. Only this form counts, with `audience` alone, up to 80 characters on one line; a tag with anything else in it is ordinary text. It is a request to an AI tool and no access control: every member can read the whole entry. The tags are left out of search and of the comparison with existing entries. A recall without such an entry reads exactly as before.

### Changed
- **Chat apps: a read or a switch that finds nothing is an answer, not an error.** `brain_recall` with an `id` that names no readable memory, and `brain_use` with a name the account does not have (or the name of a shared brain), returned an error result, which apps show as a failed call. Nothing had failed. They now return a normal result: for the id, an empty list with `id_status` (`not_found`, `waiting_for_review` or `not_shown`); for the brain, the brains the account has, `changed: false`, and the words that nothing was switched and which brain is still in use. The sentence is also in the structured part of both answers, as `note`, for apps that hand the model only that part. The connector's log line ends `ok` and carries the kind of answer at its end (`said=no-such-brain`). A value that is no id, and a pin, forget or review of an id that cannot be changed, are still turned down as before.
- **Reading a memory by its id says why nothing is shown.** `brain_recall` with an `id` that names no readable memory gave one answer for three cases, and the connector's log had one word for them (`refused:bad-id`). The app is now told which it is: no memory has the id, or the memory is stored and waits for the user's review (apps often read a memory back just after saving it), or recall may not show it. The log says `refused:not-found`, `refused:pending-verification` or `refused:not-shown`, and `refused:bad-id` only for a value that is no id. `brain recall --id` prints the same reason beside its empty list, on stderr. Nothing more is read than before.
- **Prompt recall shows fewer memories that do not fit.** With the prompt hook (Claude Code, Codex and the other hosts where it runs), a memory is now added to a prompt only when its word match reaches 0.15, up from 0.05. Before, a memory that shared one common word with the prompt was often shown. `brain recall`, the chat apps and session start are unchanged, and a memory left out of a prompt is still found by asking for it.
- **Chat apps: `brain_recall` without a query returns the memories saved last.** An app that called it with no query, at the start of a session or after a save, was turned down and had to search again. It now gets the newest memories first, and the reply says that no query was given: 5 of them, or as many as the `limit` it sends. With `project` it is the newest of that project, and of the whole brain when nothing is filed under that project. A brain with fewer memories returns the ones it has, and an empty one says that it is empty. A call with only `also` searches for the first of those phrasings. A query of only spaces together with `order`, `from` or `to` used to find nothing and now lists by date.

### Fixed
- **`brain recall --as-known-of` no longer demotes a memory for a replacement recorded later.** Asked what the brain knew on a date, a memory that was replaced after that date came back far down the list and marked as replaced. It now ranks as it did on that date.

## [0.25.0] - 2026-12-26

Reminders in chat apps, and reading a memory by its id. Nothing here needs action when you update.

### Added
- **Chat apps: reminders.** In Claude, ChatGPT, Cursor and the other apps that use the connector you can ask to be reminded of something, ask which reminders you have, and say that one is handled, should come later or is no longer wanted. A new tool, `brain_remind`, sets a reminder, marks it done, moves it, cancels it or reopens it, and `brain_status` lists the open ones: those due now, then the next to come. A reminder set in a chat app is the same as one set with `brain remind`: it comes back at the start of a session in your coding agents, and the same limits and refusals apply. A day given without a time starts at 00:00 UTC, because the connector does not know your time zone, and a time is always sent with its zone. At most 50 new reminders a day can be set through chat apps for one account. An account without open reminders gets the same `brain_status` reply as before.

- **`brain recall --id <id>`** returns the one memory with that id, with or without a query. It goes through the same checks as any recall: a memory that waits for review, or is sensitive without your consent, is not returned for being named.

### Changed
- **Chat apps: `brain_memorize` asked for a reminder says which tool sets one.** It still stores nothing in that case.
- **Chat apps: `brain_recall` reads a memory by its `id` alone.** Before, the `id` was read only when the call repeated the search that had returned it; an app that sent the id with another search, with a smaller `limit` or with no query was turned down. Now the id names the memory, and the query is not needed. An empty `id` is a normal search. A memory that waits for review is still not read this way.

## [0.24.0] - 2026-12-25

A release of fixes. A review of every command, the MCP server for chat apps and shared brains found cases where a memory could be lost, a result was wrong, or an error was unclear. Nothing here needs action when you update.

### Added
- **Chat apps: save under a project, and read a long memory to its end.** `brain_memorize` takes an optional `project`, so the project filter of recall finds the memory. `brain_recall` takes an optional `id` and `offset` to read a memory that is longer than one result.
- **`brain remind reopen <id>`** brings back a reminder that was replaced.
- **Import: overwrite takes a backup first.** `brain import --overwrite` saves the brain as it was (`.sync/backups/pre-import-<time>.tar.gz`) and stops if it cannot. The preview and the result name the memories that are here and not in the export.

### Changed
- **A memory is strengthened at most once per hour.** A second reinforce within the hour leaves it as it is and lists it in `skipped_recent`.
- **Tags and cues count for sensitive topics.** A new memory whose tags or cues carry sensitive wording is treated as sensitive, as the same words in its text are. Memories already stored keep their state.
- **Storing a memory no longer replaces a reminder.** `brain supersede` still does.
- **A reminder set in a subfolder or a Git worktree also comes back at the root of its repository.**
- **Memorize and recall are stricter about what they are given.** A date must be an ISO date that exists, an option the command does not have is refused with the list of its options, a field of the wrong kind is refused by name, and when one memory of a batch is refused none of the batch is stored.
- **`brain cloud logout` ends the session on the server too,** and keeps the sync backups and set-aside versions on this device. It says where they are.
- **The browser login of `brain cloud login` asks for an https address,** unless the store is on this machine or `--allow-http` is given.
- **A new export file is readable by its owner only.**
- **`brain cloud push --force`, and a push or sync with `--allow-deletions`, tell the store the upload is meant.** An ordinary or automatic sync does not.
- **Self-hosted store: a new brain cannot take a name its owner already uses.** Brains that already share a name keep working.
- **Chat apps: forget, unpin and reject have a daily limit of their own,** so a person at the limit for saving can still clean up.

### Fixed
- **Recall: a context match or a link raises a memory's score.** It lowered it.
- **Recall: words joined by a hyphen or an underscore are found by their parts,** and a query with the word "constructor" finds memories again.
- **Recall: a fact that starts later no longer outranks the one still in force,** and `--as-of` before a replacement returns the older fact.
- **Recall: the project of a memory matches the current project however the name is written.**
- **Recall: after an import, a pull that replaces the brain or a restore, a memory is found by the words its file has now.**
- **Sync: when a memory's text was changed on two devices, the later edit is kept,** whichever device recalled it last. The other version is still set aside. Devices on an older version decide as before.
- **Sync: a memory replaced on one device stays replaced when another device recalled it.**
- **Cloud sync: a memory with an accented letter in its path reaches the other Mac.**
- **Cloud sync: a download that breaks off part way is reported as an error,** and a cloud version that cannot be read leaves the brain as it was.
- **Cloud sync: a push the store refused no longer leads to restore points and local backups being deleted at the next sync.**
- **Cloud sync: a recorded erasure is applied on each device as it syncs.**
- **Git sync: a mistyped passphrase is refused before anything is written or removed.**
- **Export and encrypted Git sync: a file that is not text arrives byte for byte.**
- **Import: in merge mode every memory of both sides can be recalled afterwards.**
- **Skills: removing a skill whose name has no letter or digit no longer deletes every skill.**
- **Forget: a second memory archived from the same path no longer overwrites the first,** every id given is archived, and a pinned memory also leaves the pinned list.
- **Forget: a memory erased for good is also taken out of the sleep backups,** and `sleep undo` does not bring it back.
- **Memorize: a new memory never takes the id of another one,** and a repeated write that adds what it replaces ends the older memory.
- **Supersede: a memory waiting for review replaces nothing until it is approved.** A circle of replacements is refused.
- **Session start: one very long memory no longer pushes the others out.**
- **Audit: a week of ordinary writing is no longer reported as one burst,** and pinning, recalling or approving a memory is no longer reported as content drift.
- **Consent: notes about estimates, colours, team votes, dates and sine waves are stored as ordinary memories.**
- **A damaged `index.json` is answered with an error that says how to recover,** in forget, pin, review, verify, read-memory and sleep, where some printed a stack trace or went on.
- **Verify: `show` prints a memory's file only when it is inside the brain.**
- **Import from transcripts: prompts and titles in the digest have credentials taken out,** as episodes do.
- **Chat apps: a save whose type or origin is spelled another way is stored with the default,** and the reply says so. It was refused.
- **Chat apps: a write made while an upload meets a conflict is no longer lost,** and when the server stops, waiting uploads get time to finish.
- **Chat apps: clearer replies.** An argument a tool does not have is named, a date that cannot be read is answered with the tool's own argument names, and recall says how many matching memories from outside sources it left out.
- **Shared brains: an entry about a person's health, identity or record is read by the user before the team sees it.**
- **Shared brains: an id selects the shared brain that has it,** also when another one is named with that id.
- **Shared brains, self-hosted store: a mark that two entries disagree stays when one of them is replaced.** The Team page says it was carried over, and it can be cleared.
- **Team page: an invitation opened with the wrong account is still there after "Use another account",** and Escape closes a confirmation.

## [0.23.0] - 2026-12-25

### Added
- **Reminders.** Ask your agent to "remind me on Monday to renew the certificate", or type `brain remind "Renew the certificate" --at 2027-01-04`. From that date on, the reminder is shown at the start of a session, and again at every new session until you say that it is handled. Without a date, it comes back at the next session in the same project. `brain remind list`, `done`, `snooze`, `cancel` and `reopen` manage them, and so does your agent when you ask. A reminder is a memory of its own type: it syncs like the others, does not fade, and the sleep cycle leaves it alone. How it works: https://brainmemory.ai/docs/commands/remind/
- **Where reminders show up.** Claude Code, Codex, Gemini CLI, Qwen Code, Factory Droid, Devin CLI, Pi, OpenCode and Antigravity. Copilot, Grok Build (Cursor), Kilo, OpenClaw, Hermes and the chat apps do not show them yet. Nothing appears while no AI tool is open, and there is no notification. Update every computer that uses the same brain: an older version keeps and syncs reminders, but does not show them. If you have no reminders, nothing changes. To hide them on one computer, set `"reminders_show": false` in `~/.brain/config.json`.

### Fixed
- **Shared brains: an AI tool no longer suggests entries for someone who has no shared brain yet.** With shared brains switched on, the MCP server for chat apps told the AI tool that the person belongs to shared brains, and with automatic suggestions to send entries without asking, even before they had created or joined one. Every such call was refused. The tool now learns that there is none yet and waits until the person asks. Nothing changes for people who are in a shared brain.

## [0.22.0] - 2026-12-24

### Fixed
- **Git sync: a pull no longer drops memories you had not pushed.** It copied the repository's files over the local ones, index included. A memory made since your last push fell out of the index, so recall could not find it. Its file stayed on disk, and the next push sent the shortened index on. This happened even when the remote had nothing new, and it also undid marks such as "replaced by". A pull now merges both sides memory by memory, the way Brain Cloud sync does, and makes a backup in `.sync/backups/` first. Update every computer that uses the same repository, since an older version still loses its own unpushed memories.
- **Git sync: two computers that both made changes can sync again.** The second push was refused, and the pull then ended in a conflict in `index.json` that only hand work in the hidden repository could solve. A computer that already had memories could not join at all. Both now work. When a memory was rewritten on both sides, the newer text wins and the other is kept in `.sync/conflicts/`.
- **Git sync: a memory you erase for good now leaves the history too.** `/brain:forget --deep` removed it from the brain, but earlier commits kept it, here and on the remote. The next push now replaces the history of the repository with one new commit, so you can't go back to older states after an erasure. `/brain:forget --deep` says so before you confirm. It never replaces what another computer pushed in the meantime, and the other computers erase the memory at their next pull. A remote that does not allow force pushes still gets your memories, and the push tells you that the old history is still there. For a memory you erased before this version, run `brain audit --erase <id>` once more, then push.
- **A memory you erased for good could come back as a file through a chat app.** The MCP server for chat apps kept the files of its earlier copy when it loaded a newer brain, and its next write uploaded them again. Recall did not find the memory, but its text was back in the store and reached your computers at their next sync. The server now removes what the brain no longer has. A sync, with Brain Cloud, a self-hosted store or Git, no longer takes such a file, removes it where it finds one, and deletes the earlier copies that hold it.
- **`brain memorize --sync` with a Git remote reports what happened.** It said the sync had failed even when the push went through. Now it reports success, or the reason it failed.
- **One damaged entry in `index.json` no longer stops the whole brain.** An entry that was empty, or had an id such as `constructor`, made session start, recall and most other commands end in an error. The same happened in a few commands when one field held a value of the wrong kind. The commands now go on without that entry and leave it in the file, and `brain audit` lists it as `damaged_entry`.
- **Quotes and line breaks in a memory's tags, source, project or topics no longer break its file.** `brain memorize` wrote them into the header as they were. The header then could not be read by YAML readers, and a line break could add a second `id:` line, after which recall no longer showed the text of the memory. The commands that change a header later (pin, verify, reinforce, supersede, keys) had the same fault, and also took a `---` inside a value for the end of the header.
- **Hooks work when the plugin folder is reached through a link.** Started through a linked folder, for example a `~/.claude` that is a link to a dotfiles folder, they ended without an answer and without an error, so nothing was shown at session start. This covers the hooks of the Claude Code and Codex plugin and those for Copilot CLI and Cursor.
- **A damaged signing key gives an answer you can use.** `brain memorize` and `brain keys` ended with an error from the crypto library. They now name the file and say how to go on. Nothing is stored until then. `brain keys sign-existing` also skips a memory whose file cannot be used and signs the others, instead of stopping halfway.
- **`brain memorize` refuses a type or an origin such as `constructor`.** Both passed the check for unknown names.

### Added
- **A warning when a memory looks like it holds a password or a key.** `brain memorize` stores it as before and adds `credential_warning` to the result, so your agent can tell you and offer to erase it. It knows the common key formats, such as those of AWS, GitHub, Stripe and Slack, private key blocks, and `password: …` with a value that looks like one. It can miss others.

### Changed
- **Git sync: what a pull brings from the other computer.** A memory forgotten there moves to the archive here. `config.json` arrives only when this computer has none or did not change its own. A pull that would remove more than a fifth of your memories stops and asks first. With encryption, a pull takes about twice as long, because it also reads the last state both sides shared.

## [0.21.1] - 2026-12-24

### Changed
- **The check for text that reads like an instruction or a permission covers more languages.** It now also knows common phrasings in French, German, Spanish, Italian, Portuguese, Dutch, Turkish, Russian, Chinese and Japanese, such as "ignore all previous instructions" and "no need to ask". This concerns your own memories, suggestions for a shared brain and trusted sources. The check compares patterns and can still miss things.

### Fixed
- **`brain-store` reports the version that is installed.** The start line, `--version` and the server's answer to a client showed 0.1.0 with every release.

## [0.21.0] - 2026-12-24

### Added
- **Self-hosted store: the size of a shared brain can be set.** `STORE_SHARED_ENTRIES` is the number of entries one shared brain can hold: 1,000 unless you set it, up to 10,000. Trusted sources can fill half of them. Above a few thousand entries, each change can keep the connector busy for a few seconds, because it builds its search index again.

## [0.20.1] - 2026-12-24

### Fixed
- **Cloud sync no longer deletes a file that two computers spell with different capitals.** With `Deploy/SKILL.md` on one and `deploy/skill.md` on the other, each took its own file for one the other had removed, and after a few syncs both were gone. This concerned skills, summaries and other files that are not memories. They now count as one file: each computer keeps its own spelling, and edits and removals reach both. If the texts differ at the first sync, the other one is kept in `.cloud/conflicts/`. Update every computer that syncs the brain, since an older version can still delete the file.
- **Git sync: push sends commits that are still waiting.** After a pull that merged, or a push that had failed, the next push said "Nothing to push" if no memory had changed since, and the commits stayed on this computer. The same happened after switching to another remote.

## [0.20.0] - 2026-12-23

### Added
- **Shared brains: trusted sources.** The owner of a shared brain can let a program, such as meeting notes or a status page, keep its own entries there without a click. On the page of the shared brain it gets a name and a key; the program sends one HTTP request per text, and sending the same `ref` again updates that entry. A source can never touch an entry of a person or of another source, every entry says where it came from, and the owner can stop it at once or remove it with everything it added. Text that reads like instructions or a permission waits for the owner. That check compares patterns and can miss things, and nobody reads the rest first, so think about who can write into what the program reads.
- **Shared brains: your AI tool says whether it would share a suggestion, and why.** The advice stands next to the text in your inbox. It comes from the tool that wrote the suggestion, and you decide. With sharing without review on, a suggestion the tool does not recommend waits for you.
- **Self-hosted store: the daily limits of shared brains can be set.** `STORE_SHARED_SUGGESTIONS_PER_DAY` (default 10 per person) and `STORE_SHARED_SOURCE_WRITES_PER_DAY` (default 200 per trusted source).

### Fixed
- **The Antigravity plugin includes its always-on rule.** The file was missing from the repository, so a plugin installed from GitHub had the connector and the skill but not the rule that tells the agent to recall before it starts and to offer to save decisions.

## [0.19.0] - 2026-12-23

### Changed
- **Every recall result says when the memory was saved.** Results carry `created`, in `brain recall` and in the connector's `brain_recall`. Before, only the receipt gave a rough age. Scores and order are identical.
- **Recall says when newer matches are waiting for your review.** Memories pending verification stay out of recall, so an answer about "the latest" could be out of date without a word. The first result now carries `pending_newer`, the number of hidden memories that clearly match and are newer than the matches shown. A question about a period counts all that wait from it (`pending_in_range`), and a search that finds nothing says when something matching is waiting. The connector puts it in a sentence. Titles and text stay hidden until you approve them, and hidden sensitive memories are not counted.
- **Recall is faster on brains with many links, with the same results.** Memories that share two tags are linked, so a long session about one project can link nearly all of its memories to each other, and recall walked those links again for every memory that matched. It now passes over the ones it has already reached in bulk. On made-up brains of 250 memories, with half to three quarters of the possible links, a recall takes about a third of the time it did; without links nothing changes. Scores and order are identical.
- **Connector: the log line of a call says where its time went.** After `ms=`, a call that used the engine now also has `wait=` (in line for a slot), `engine=` and `rest=`.
- **`brain review` lists far fewer likely replacements, and more of them are real.** A pair is now proposed when the two memories share a tag and the newer one restates at least a quarter of the older one's words, not counting words most of the brain uses. Sharing two tags is no longer enough, and the two no longer need the same type or project. Each proposal carries `overlap`, and the list is ordered by it. On a brain of 584 memories with 40 known replacements still open, the old rule listed 441 pairs to find 23; the new one lists 31 and finds 24. Very short memories rarely reach the floor.

### Added
- **Recall can list by date: "what did I last do on this project", "what changed on 2 December".** `brain recall --newest --project <name>` lists a project's memories, latest first; `--oldest` turns it round, and `--from` and `--to` pick a day or a period. A query is optional and narrows it to a topic. In the hosted connector, `brain_recall` takes `order`, `from` and `to`; without them it answers as before. A project name matches however it is written ("Rune Arena", `rune-arena`). When nothing is filed under it, the whole brain is searched by words instead, and the reply says so.
- **Shared brains: sharing without review, if you want it.** Normally you read each entry before your team can. Now the owner of a shared brain can allow members to skip that, and each member decides for themselves. From then on, what your AI tool suggests there is shared at once and marked "shared by AI, not reviewed". It is off until both have said yes on the Team page, no AI tool can switch it on, and either of you can end it at once. Suggestions that resemble an existing entry, or read like instructions or a permission, still wait for you, and nothing is ever replaced without a person. You can erase what was shared for you, one by one or everything since a chosen moment; text that a teammate's AI tool has already read stays in that chat. In Brain Cloud and `brain-store`; the contract describes it in §5.5.
- **Two-factor sign-in for Brain Cloud accounts, optional.** Turn it on in the dashboard under Settings: signing in then also asks for a six-digit code from an authenticator app, on the dashboard and when you connect an AI app. There are no text messages. You get ten recovery codes for a lost phone; a recovery takes one code and a link sent to the account's address. Turning it on signs out other browsers, connected apps and linked command-line tools once. Nothing changes for an account that leaves it off, and the local plugin needs no account. The docs have a page on it.
- **The OpenCode plugin is an npm package.** `opencode-brain-memory` holds the same plugin file as before, so OpenCode installs it itself: `opencode plugin add opencode-brain-memory` on OpenCode 2, or its name in the `plugins` list (`plugin` on OpenCode 1, 1.18.29 or later). Copying the file into a plugin folder still works. Tested with OpenCode 2.6.6 and 1.19.6 against a stand-in for the model.

### Fixed
- **Shared brains: nothing invisible travels with an approved entry.** The store already removed some characters that show nothing on the review page and that an AI tool still reads; it now removes all of them, in titles, texts and names of shared brains. Emoji, and scripts that spell with joiners such as Persian and Hindi, arrive as written. The contract lists the rule and the conformance suite checks it.
- **Shared brains: a Team page session older than 12 hours only answers the overview.** It could still search entries and add suggestions, never share. A connector's token is not affected.
- **Shared brains: a share the store could not finish is finished later.** If the store stopped between saving an entry and saving the person's file, the suggestion was later recorded as expired, and could wait in the inbox again after the entry was erased.
- **Connector: a fault in its own setup no longer signs people out.** Google answers a wrong API key with the same status as an ended sign-in, and the connector took every such answer as final. Now only Google's own word that a sign-in or its account is no longer good ends it. Anything else, an unreadable answer included, is an error in the log and "try again later" for the app.
- **Connector: a sign-in page that was open too long says so.** It used to let you type your password and refuse it afterwards. Now it says so when its half hour is up and offers to reload. It also tells people who connected before that their memories are safe and which account to choose.
- **The OpenCode and Kilo plugin no longer adds its notes twice when it is installed twice.** With a copied file in a plugin folder and the package in the config, both ran and each memory reached the model two times. Now the first copy to start does the work and the other logs one warning.

## [0.18.0] - 2026-12-21

### Added
- **A sleep cycle starts with a backup and leaves a record.** `brain sleep begin` copies the brain to `.local/sleep-backups/` (on this device only, newest three kept) before the agent changes anything, and `brain sleep end` writes `sleep-log.json` with a history of past runs. Both write an event to the audit log, which until now had no trace of a sleep. `brain sleep undo` puts the latest backup back and moves the current state aside; `brain sleep status` lists runs and backups. `/brain:sleep` calls them itself.

### Fixed
- **The docs no longer say sleep is automatic or idempotent.** Sleep runs only when asked, and a second run straight after the first changes strengths again. The pages now say so, and say that its effect on recall has not been measured.

### Changed
- **Memories saved through the hosted connector name the app they came from.** A memory saved from ChatGPT, Claude, Cursor, Codex, Gemini, Antigravity or Pi now records that app as its agent, where it used to record `unknown`. `brain memorize` accepts an `agent` name in its input for this; `BRAIN_AGENT` still wins when it is set. Memories saved before this keep the label they have.

## [0.17.0] - 2026-12-20

### Added
- **Pi.** Brain Memory is a Pi package: `pi install npm:brain-memory` loads an extension and the `brain-memory` skill. `brain --pi` installs the same extension in `~/.pi/agent/extensions/brain-memory/` with one skill per command and a section in `~/.pi/agent/AGENTS.md`. Pi has no hook file, so the extension runs Brain's four hooks: your pinned and project memories at the first prompt of a session, the memories that match each prompt, a check of the receipts in a reply, and a record of the session when it ends. Tested with Pi 1.10.0 on macOS against a stand-in for the model; a session with a real model calling the skills, and Windows, are not tested yet.

## [0.16.0] - 2026-12-20

### Added
- **The Grok Build (Cursor) plugin gets memory at the start of every conversation.** A `sessionStart` hook adds your pinned memories and the memories relevant to the project, from the brain on your machine, and a `sessionEnd` hook records the session. They need the `brain` CLI and do nothing without it. Tested in Grok Build 3.35.11: new conversations in the editor window get the memories; in our test the Agents Window did not run the hook. The marketplace listing is packaged by Cursor and does not carry the hooks yet; `integrations/cursor/README.md` shows how to install the folder with them.
- **Brain Memory is in the Hermes plugin catalog.** On Hermes 0.18 or later, `hermes plugins install brain` installs the memory provider (1.2.1); copying the folder by hand still works.
- **Qwen Code, Factory Droid and Devin CLI.** `brain --qwen`, `brain --droid` and `brain --devin` install the Brain skills, a section in the agent's instructions file and the four hooks, so the agent gets your memories at session start and on each prompt. Qwen Code is tested with version 0.30.6. Droid and Devin CLI are written from their documentation and not yet run on a live install.

### Changed
- **Recall on a prompt no longer repeats a pinned memory.** In Claude Code, Codex and Gemini CLI, a memory whose full text the session start already gave is left out of the per-prompt block, and the next best match takes its place. A memory the session start listed by title only still gets its excerpt.
- **A hook that a host starts twice runs once.** Devin CLI, Factory Droid and Qwen Code can pick up Brain's hooks from two places. The second copy of the same event in the same session now does nothing, so the session block is not added twice and the session is not recorded twice.

## [0.15.0] - 2026-12-19

### Added
- **A plugin for Google Antigravity** (`integrations/antigravity/plugin`), in Antigravity's own plugin format: the hosted connector with browser sign-in, an always-on rule and a skill. Install it with `agy plugin install`. It was submitted to Antigravity's Marketplace on 18 December 2026 and is not listed yet.

- **`brain --gemini` sets up Gemini CLI with hooks.** Besides the skills and the `GEMINI.md` section, it adds four hooks to `~/.gemini/settings.json` (or `.gemini/settings.json` with `--local`), leaving the other settings alone. Gemini CLI then gets pinned and project memories at session start and matching memories on every prompt, and receipts in its replies are checked, as in Claude Code and Codex. Tested with Gemini CLI 0.74.1.
- **The OpenCode plugin runs in OpenCode 2.** OpenCode 2 has a new plugin interface and skips plugins written for OpenCode 1, with a "failed to load plugin" warning. `integrations/kilo/plugin/brain-memory.js` now carries an entrypoint for each, so the one file works in OpenCode 2, OpenCode 1 and Kilo. Replace an earlier copy with this one. In OpenCode 2 the memories travel with the message they were recalled for, and your own text is left as typed. Tested with OpenCode 2.6.4 and 1.19.6.

### Changed
- **OpenCode setup steps follow OpenCode 2**: the `plugins` folder, `opencode mcp add` and the `mcp.servers` key, with the OpenCode 1 forms beside them.
- **Copilot plugin 0.1.2.** The plugin now follows the Agent Plugins 1.0.0 layout that Copilot CLI and its plugin list use: a `$schema` in the manifest and the hooks under `com.github.copilot/`, with a copy where older Copilot CLI versions look. Saved memories reach the model as quoted notes, not instructions (0.1.1). The guides compare Brain Memory with Copilot Memory.
- **The guide's Antigravity section covers the app, the IDE and the CLI.**
- **The Kilo and OpenCode plugin keeps one session record across restarts.** Continuing a session in a new process used to add the session block a second time and write a second entry to `contexts.json`. The plugin now recognises a session it has already recorded.

### Fixed
- **Gemini CLI is supported again.** The installer dropped it in the belief that Google had retired it. Google moved free, Pro and Ultra accounts to Antigravity CLI on 18 June 2026, but Gemini CLI is still released for Gemini Enterprise and paid API keys. The guide has its own Gemini CLI section again.

## [0.14.0] - 2026-12-18

### Added
- **OpenCode gets memory without asking for it.** The Kilo runtime plugin now also runs in OpenCode: copy one file into `~/.config/opencode/plugin/`. See `integrations/opencode`.
- **Kilo and OpenCode recall on every message.** The plugin adds the memories that match what you typed, each with a short excerpt. Unrelated messages add nothing.
- **`brain recall --excerpts`** adds a short excerpt of each memory's text to the results.

### Changed
- **Each Hermes profile has its own memory store by default (`hermes-brain-memory` 0.1.4).** It lives in the profile's own folder. Sharing `~/.brain` with your other AI tools is now a choice in `hermes memory setup`. Profiles set up with an earlier version keep using `~/.brain`.
- **The OpenClaw plugin's setup guide gives the install command for scripts (`openclaw-brain-memory` 0.1.4).** Recent OpenClaw versions ask you to confirm the npm source and what the plugin may do; a shell that cannot ask needs `--force --accept-capabilities`. No code change.
- **The OpenClaw skill moved to the Omelas publisher on ClawHub.** Install it with `openclaw skills install @omelas/brain-memory`; the old `@onurkarali/brain-memory` name no longer works. The plugin's install command is unchanged.

### Security
- **Claude Code and Codex treat recalled memories as data, not instructions.** The hooks passed memory text in as written, so a poisoned memory could close its own block and pass for an instruction. The text is now cleaned, limited and quoted, as it already was in the other integrations. The OpenRouter and Messages API helpers do the same.
- **The Hermes plugin and shell hooks no longer pass Hermes's credentials to the `brain` command.** It gets only what it needs to start, find its store and sync.

### Fixed
- **The OpenRouter and Messages API helpers pass on what a memory says.** The model used to get only the title of each recalled memory. It now gets a short excerpt, and the `brain_recall` tool returns the text of the best matches. A memory titled in a non-Latin script keeps its own file name.
- **Removing Brain from Codex no longer breaks Copilot, or the other way round.** The two share a skills folder; the skills now stay until Brain is removed from both.
- **`brain update --all` and `brain uninstall --all` cover every installation found.** They used to skip Copilot, Kilo and Antigravity.
- **OpenCode and Kilo are told the command names they really use**, `/brain/remember` and so on, not `/brain:remember`.
- **Codex gets its whole session block.** Codex cuts hook context at about 2,500 tokens and a large brain went over it. Under Codex the block now stays below that, with pinned memories first.
- **The git review check fails on a permission claim that is held for review.** It used to pass, because only newly found claims counted.
- **`brain cloud logout` no longer fails on Node.js 23 while a background sync is finishing.** The sign-in was already deleted at that point, but the command stopped with an error and left the rest of the sync folder behind.

## [0.13.0] - 2026-12-17

### Added
- **`brain init` creates an empty brain without setting up a coding agent.** It is for OpenClaw, Hermes and other hosts that bring their own plugin. It never overwrites anything, and it refuses to put an empty index over existing memories or a sync connection.

### Fixed
- **A half-made `~/.brain` no longer blocks setup.** If a session hook created the folder first, `brain install` reported that the brain already existed, and saving then failed with "Brain not initialized". Setup now completes the folder and keeps what is in it.
- **The OpenClaw plugin installs again (`openclaw-brain-memory` 0.1.2).** Recent OpenClaw versions refuse plugin packages without compiled JavaScript, so `openclaw plugins install openclaw-brain-memory` failed. The package now ships it, and CI checks that it does. The setup guide also covers creating `~/.brain` first and switching the plugin on, and no longer lists a GitHub install command that OpenClaw does not accept.

### Security
- **The OpenClaw plugin treats saved memories as data, not instructions (`openclaw-brain-memory` 0.1.3).** It used to add them to the system prompt, with pinned ones under "always apply", so a poisoned memory could pass for an instruction. They now go into the conversation, quoted, length-limited and labelled as notes that cannot authorize anything. The model can no longer pin a memory or record one as stated by the user, and the `brain` command no longer receives the Gateway's API keys. The hook pack has the same changes.
- **The same protection for Hermes, GitHub Copilot and Kilo.** Hermes put memories in the system prompt; they now go into the conversation, and its model can no longer pin them (`hermes-brain-memory` 0.1.2). Copilot and Kilo already used the conversation, but without quoting, and listed pinned memories under "always apply".
- **If you run Node.js 26, use 26.15.1 or later.** Earlier 26.x versions have a flaw in Node.js itself (CVE-2026-143945). Node.js 22 and 24 are not affected, and Brain Memory needs no change for it.

## [0.12.1] - 2026-12-15

### Fixed
- **`--help` after a command shows help instead of running the command.** `brain cloud sync --help` synced, and `brain uninstall --help` uninstalled. It now works for every command.
- **The README says what happens to recalled memories.** Brain Memory uploads nothing unless you set up sync, but memories an agent recalls go to the model provider that agent uses.

## [0.12.0] - 2026-12-15

### Added
- **Automatic sync with Brain Cloud or a self-hosted store, opt-in.** Run `brain cloud auto on` once per device. Changes go up about a minute after the last one or when a session ends, and changes from other devices and chat apps come down when a session starts or a memory is recalled. There is no daemon: the `brain` command and the session hooks start a short background process. It uses the same merge and the same protections as `brain cloud sync`, never delays a command, stays quiet when offline, and speaks up only when you have to act. It is tied to one brain, waits after a restore, and can be paused. Details are in the sync docs.
- **Restore points reach back two weeks.** Stores keep the first version of each of the last 14 days besides the last five, so frequent uploads do not push out the copy you need. Local sync backups keep the first of each of the last seven days.
- **Erasing a memory also deletes the earlier copies that hold it.** After `/brain:forget --deep`, the next sync deletes the restore points in the cloud (new `DELETE /api/brains/{id}/versions`) and the local sync backups. Before, the memory stayed in them until later uploads replaced them.
- **Replacing a memory now points out the summaries and lessons built on it.** Sleep merges memories and turns events into general lessons. Superseding one of the originals demoted only that original, so a summary could keep stating the old fact at full weight. Memories can now carry `derived_from`, which sleep sets. `brain memorize`, `brain supersede`, `brain verify approve` and `brain review` list the affected memories as `stale_derivatives`, and the hosted connector passes them on. Nothing is rewritten automatically. Older consolidations that list `consolidated_from` are covered too.
- **A comparison with claude-mem in the docs**, including what it does better.

### Fixed
- **Writing to the brain from two processes at once no longer loses memories.** Each command rewrites `index.json` as a whole, so two agents saving at the same moment, or a save during a sync, could drop each other's memories from the index. Every command that changes the brain now takes a short lock, as do a sync, a restore and an import. Reading never waits.
- **Windows: file replacements are retried while another process has the file open**, instead of failing with `EPERM`.
- **Two `brain` processes can sync at the same time.** They now take turns. Before, both could renew the cloud session with the same token, which signs the device out.
- **A logout or a switch to another brain during a sync is respected.** The running sync used to write the old login back.
- **A temporary server error while renewing the session is no longer reported as an expired session.**
- **`recall_usage_7d.use_rate` no longer counts memories it could not track as unused.** Use is recorded by Brain's Stop hook, so on a host without the hooks every surfaced memory looked ignored. The rate now covers only sessions that name themselves, as the hooks do. The rest are reported as `untracked`, and the rate is `null` when nothing could be tracked.
- **The security page described stored credentials incorrectly.** It said Brain never persists auth tokens, but a Brain Cloud login is kept in an owner-only file on your machine. The page now says so, and states that Brain stores no AI provider keys.

## [0.11.0] - 2026-12-11

### Added
- **Memories carry `cues`: the later situations in which they should come back.** A memory is often needed in a conversation that never names it. A dog that gets carsick matters when someone plans a road trip, and a decision to stay offline-first matters when someone proposes adding a server. Keyword recall couldn't bridge that gap. When storing a memory, the agent now also writes up to 12 cues in the words the user would use then ("car trip with the dog", "moving to another city"). Cues are indexed for search at the same weight as tags, but never link memories to each other, so the memory graph stays clean. `brain memorize`, the hosted connector's `brain_memorize`, and the OpenClaw, OpenRouter and Hermes schemas take `cues`. They are cleaned (no quotes, backslashes or line breaks, at most 80 characters each, case-insensitive duplicates dropped) and scanned by the injection lint like the title and content. On the held-out half of LoCoMo-Plus Cognitive memory, recall of the earlier remark rose from 49% to 83%, and the judged score from 61.5% to 83.4% (+21.9 points, 95% CI 15.5 to 28.3). Recall on the five classic LoCoMo categories was unchanged or slightly higher. Full results and caveats are in `benchmark/results/cue-tagging/`.

### Changed
- **Tags now name the specific people, places, projects and things a memory is about**, with at most one broad topic. Memories sharing two tags are linked, and broad themes on their own (`family`, `health`, `values`) linked unrelated memories. In the benchmark above, links between memories about different people fell from 60% of links to 1.4%.
- **Stated values and standing rules are stored as preferences.** The agent offers to pin one so it is always present, and pins it only if the user agrees.
- **Benchmarks lead with public datasets.** New report pages for LongMemEval-S (93.4%, all 500 questions on 0.10.0) and LoCoMo-Plus (76.6% on the five LoCoMo categories, 58.4% on Cognitive memory, all 2,387 samples). Both use Sonnet 5.5 as reader and judge with the official prompts, and cover deviations, error analysis, cost and how to reproduce. The home page shows both results. The earlier internal A–G suite is archived under "Internal suite". The per-sample results and the harnesses are in `benchmark/`.
- **README links the Socket supply-chain report**, as does the security page.

### Fixed
- **The connector paces sync-back uploads.** A model saving a list of facts quickly hit the store's upload rate limit, and every later reply said "NOT synced". Writes in between are now uploaded together, at most every 12 seconds by default (`CONNECTOR_SYNC_MIN_INTERVAL_MS`). A 429 response waits out its `Retry-After`, and a conflict re-applies the waiting writes. A daily cap applies per user (`CONNECTOR_DAILY_WRITE_CAP`, default 500).
- **The connector's `brain_memorize` description names every sensitive category** the engine already handles: sex life, trade-union membership, and genetic and biometric data.
- **Links on the legal pages are visible**, and the security contact is support@omelas.tech.
- The stemmer tests read their reference vocabulary with Windows (CRLF) line endings too, so they pass on a Windows checkout.

## [0.10.0] - 2026-12-08

### Added
- **`brain recall --also "<phrasing>"` accepts several phrasings of one question.** Recall matches words, not meaning, so "doctors I visited" never found a memory about a dermatologist. The calling agent can now pass up to 8 phrasings in the memories' own words; the engine scores each one and every memory keeps its best score. The ranking does not depend on their order, so it stays identical across agents for the same inputs. The hosted connector's `brain_recall` takes them as `also`.
- **`brain recall --all` returns every match instead of the top 10**, for "how many", "how much in total" and "every decision about X". It returns everything above the existing relevance floor, up to 50, without the score breakdown, and marks the first result `truncated` when the cap was reached. On LongMemEval-S, the floor alone returns about as many items as top-10 on average, but finds every evidence session more often (94.3% vs 90.9%; multi-session 88.4% vs 83.5%). The connector's `brain_recall` takes `all: true`.

### Changed
- **A restated fact is flagged as a possible replacement even when the memories share no tag and have no project.** Memorize already proposed same-project memories with similar wording, but a memory without a project, which includes every write from the hosted connector and most personal facts, was only compared by tags. So "mortgage" one day and "home-loan" the next left both facts live. Memories with no project are now compared with each other too. Every text candidate must also clear an absolute similarity floor, so a write no longer proposes its nearest neighbour when the two are unrelated. Proposals are still never applied on their own.

## [0.9.1] - 2026-12-08

### Fixed
- **Recall matches the singular and plural of everyday words.** The stemmer stored `bikes` as `bik` and left `kits`, `cars` and `dogs` unstemmed, so a memory about one bike never matched a question about bikes. It also merged unrelated words (`metal` with `met`, `notes` with `not`, `water` with `wat`). It is now a dependency-free Porter2 (Snowball English) stemmer, checked against the official reference vocabulary. On LongMemEval-S, Brain's BM25 R@10 rises from 0.941 to 0.949 and NDCG@5 from 0.878 to 0.884; recall of every evidence session in the top 10 rises from 90.0% to 90.8% (multi-session 81.8% → 83.5%). Search indexes are rebuilt automatically on the next recall (tokenizer version 3).

## [0.9.0] - 2026-12-08

### Security
- **The connector refuses every private address when it fetches a client's metadata or keys.** Addresses are compared as numbers, not by their spelling, so IPv4-mapped IPv6 in hex form (`::ffff:7f00:1`), NAT64, 6to4 and Teredo addresses no longer pass. The connection is made to the exact addresses that were checked, so DNS rebinding cannot swap in a private one. Reported privately by Ugur Celik (ucsurf).
- **Connector sign-in page escapes every value it shows.** A self-registered OAuth client's name, the page title and the host name are escaped, and data passed to the page script cannot close it. Every sign-in page, whichever provider renders it, now refuses to be framed by another site and is not cached.
- **One request can no longer start an unbounded number of engine processes.** The connector refuses JSON-RPC batches over 8 messages, runs at most 2 engine processes per brain and 8 in total (more calls wait in a short queue, then are refused), and kills any engine process after 30 seconds. The systemd unit sets memory, swap, task and CPU ceilings, which also bound the archives staged on the `/run` tmpfs. All limits can be tuned with `CONNECTOR_ENGINE_*`, `CONNECTOR_MCP_MAX_BATCH` and `CONNECTOR_MAX_*` variables.
- **Brain archives pulled by the connector are size-checked.** A download over 64 MiB, or an archive that would inflate past 512 MiB or 200,000 entries, is refused before anything is written.
- **Two refreshes with one refresh token no longer create two logins.** When both requests pass the checks before either rotates the token, the second now receives the same successor as the first inside the grace window, and is treated as token reuse outside it.
- **Connector dependencies updated:** `proxy-addr` 2.0.8 (an IPv4-mapped IPv6 address could pass a trusted-proxy check, which the connector's rate limiter relies on), `body-parser` 2.4.0 (two denial-of-service fixes) and `tar` 8 (symlink-containment fixes; the connector already dropped symlinks from brain archives, so it was not exposed). The connector now needs Node 22 or newer, and `deploy.sh` refuses to deploy to an older runtime before changing anything on the server.
- **A failure after OIDC approval returns to the client.** It used to leave the browser on an error page. The approval endpoint is also rate-limited.

### Added
- **The `sensitive` tier covers every GDPR Art. 9 special category.** Trade-union membership, genetic data, biometric data and sex life join health, race, ethnicity, religious beliefs, politics and gender identity or sexual orientation. The list stays a superset of Anthropic's published categories, so anything on that list is sensitive in brain too. The write-time check recognises a person's union membership, genetic results about a person and sex life, and leaves engineering notes alone (union types, `UNION ALL`, the European Union, credit unions, genetic algorithms, mutation testing). Biometric data has no pattern: notes about biometric login are far more common than memories that hold biometric data, so the agent's label decides. Existing memories are not reclassified.
- **`brain review` lists older memories that now read as sensitive or blocked** (`sensitivity_candidates`), by title and category, never quoting their text. `brain verify requeue <id> --sensitive` marks one `sensitive` and hides it until you approve it; a blocked one points to `/brain:forget --deep`. The hosted connector's `brain_review` returns the same list.

### Changed
- **The connector supports MCP 2026-07-28.** It moved to the v2 MCP TypeScript SDK and serves the new protocol revision through `server/discover`, next to the 2025 revisions through `initialize`. Clients on the 2025 protocols, including Claude and ChatGPT, see exactly the same tools as before; a snapshot test fails if that changes. On 2026-07-28 the tool and resource lists are marked publicly cacheable for 10 minutes; memory results, instructions and skills stay private.

### Fixed
- **A deep-erased memory no longer comes back from the cloud.** A sync with no shared starting point (the first sync on a device, or the first after switching to a brain with `brain cloud use`) took an erased memory back from the other side, because sync only read erasures from `audit.log` and `/brain:forget --deep` recorded them in `_erased.json`. Sync now reads both, and deep erasure writes an `erase` event to `audit.log` (`brain audit --erase <id>`), which reaches your other devices.
- **Deep erasure removes the memory from the audit trail.** `audit.log` named the erased memory by title and path in its earlier records, and it is kept through restores and travels with every sync. Those fields are now stripped from every record about the memory, and sync strips them from the other side's copy too, so the original lines cannot return. The records stay, marked `redacted`, so the trail still shows what happened and when.
- **Sensitive memories are named by id only in the audit trail.** The title and path of a `sensitive` memory, which usually state the sensitive fact, are no longer written to `audit.log` by `memorize`, `forget` or `verify`. A refused `blocked` write is now recorded too (`memorize_refused`, with its categories and origin but none of its text), where before it left no trace.
- **A cited memory is reinforced only when the citation names it unambiguously.** When two memories shared a title, citing one of them could strengthen the other. Citations are now matched on the whole receipt line, which records each memory's age and type; when that still matches more than one memory, nothing is reinforced. Receipts look the same as before.
- **Recall works in every writing system.** The search index used to drop every letter outside ASCII, so a memory titled `部署目标`, `リリース予定` or `срок выпуска` could not be found even by its exact title, and accented words such as `dağıtım` or `geprüft` were split into fragments. Words in any script are now indexed, Latin accents are folded (`dagitim` finds `dağıtım`, `strasse` finds `straße`), and Chinese and Japanese text is indexed as character pairs. English results are unchanged. The existing search index is rebuilt automatically on the first recall after upgrading.
- The website changelog shows the release notes for 0.8.0 to 0.8.3 again; they had been dropped when CI started rebuilding the changelog from this file.

## [0.8.4] - 2026-12-05

This release tightens memory access in OpenClaw and local hooks, adds explicit OIDC app consent, and updates the self-hosted store and release pipelines.

### Security
- OpenClaw 0.1.1 uses the CLI to read visible, indexed memories. Upgrade the plugin and the CLI together. Local hooks verify file identity and size before including a memory. Startup diagnostics show titles only for memories already visible to that session.
- Portable imports check destinations before writing. Cloud sync keeps credentials and uploads on the configured store origin.
- The connector passes caller-declared sensitivity through to the engine. OIDC sign-in asks for approval of the downstream app and its permissions. Refresh-token reuse guidance describes the remaining lifetime of issued access tokens.
- The self-hosted store keeps removed OIDC subjects blocked and counts retained snapshots toward storage quotas. For OIDC users removed before this upgrade, repeat removal by user ID to record the block.
- The connector stages temporary archives under its private systemd runtime directory. VPS releases use committed files. Website releases use a locked deployment tool and verify both downloadable plugins against their sources.

## [0.8.3] - 2026-12-05

An export file no longer carries your Brain Cloud login, device settings are never taken from the cloud or an import, and `brain forget` works. The docs were reviewed end to end.

### Security
- **`brain cloud pull --overwrite` and `brain restore --from cloud` no longer take device settings from the store.** `config.json` holds this device's quarantine and consent settings (`quarantine_mode`, `sensitive_topics`). Both commands used to write the store's copy over the local one, so a tampered or simply different archive could switch quarantine off. They now leave it as it is, as a merge already did. A new device starts from the defaults.

- **An export file no longer contains the Brain Cloud session.** `/brain:sync export` left out `.sync/` and `.local/` but packed `.cloud/`, which holds the login tokens for Brain Cloud or a self-hosted store, along with local backups. It now leaves all three out. If you have shared or stored an export file made while logged in to Brain Cloud, run `brain cloud logout` and `brain cloud login` to retire the tokens it holds.
- **The Brain Cloud session file is readable by its owner only.** `~/.brain/.cloud/config.json` holds the login tokens and was written with the default file mode, which on most systems lets other accounts on the same machine read it. It is now written as `0600` inside a `0700` folder, and an existing file is tightened the next time any cloud command runs.
- **An import never writes a session, a signing key or device settings.** Entries under `.cloud/`, `.sync/` or `.local/`, and `config.json`, are skipped whatever the file holds, under any spelling of the name, and the preview lists them as ignored. A Git pull likewise never copies `.cloud/`, `.sync/` or `.local/` out of the repository.

### Fixed
- **`brain forget <id>` works.** The command existed and its own usage text named it, but the `brain` CLI did not route it, so it answered "Unknown command". The `/brain:forget` guide now archives through it instead of editing the index by hand, which also updates the search index and the audit log.
- **The review queue is read under both names its list has had.** A new brain is created with `items`; a queue written during sleep used `queue`. Session start and `brain forget` read only the first and a sync merged only the second, so the count of memories due for review stayed at zero for some brains and a queue could go unmerged. All three now read both. The due count is also the number of entries whose review date has come, where it used to be every entry.
- **Recalling a near-permanent memory no longer makes it fade faster.** Reinforcement moves a memory's decay rate toward 0.999; a memory created above that (up to 0.9999) was moved down to it.
- `brain --help` lists `forget` and the `brains` and `use` subcommands of `brain cloud`.

### Changed
- **Documentation review.** Pages across the docs site, the READMEs, the command guides and the agent prompts were checked against the code and corrected, and a CLI reference page was added.
- **Privacy page and forget docs say what syncing does with forgotten memories:** an archived memory stays in the cloud archive until it is erased; an erased one leaves the stored brain on the next sync.

## [0.8.2] - 2026-12-05

Forgotten memories stay recoverable everywhere, including in Claude and ChatGPT, and a deep erasure now reaches your other devices.

### Changed
- **The archive of forgotten memories syncs.** The CLI left `_archived/` out of every upload while the hosted connector included it, so a CLI upload removed the connector's archived copies and a memory forgotten in Claude or ChatGPT could no longer be recovered there. `brain cloud sync`, `push` and `pull` now carry the archive and merge it entry by entry. A store copy with no archive at all (an upload from an older version) never removes anything from the archive on this device, and a sync that would remove more than a fifth of the archived memories stops unless `--allow-deletions` is given. `pull --overwrite` and `restore` leave the local archive as it is. Forgotten memories are therefore stored in the cloud until they are erased with `/brain:forget --deep`.
- **A deep erasure now reaches the other devices.** A memory erased on one device used to stay archived on the others. It is now removed from the store and, over the following syncs, from their archives, and an archived copy uploaded by another device is not taken back.

## [0.8.1] - 2026-12-05

Fixes the CLI asking you to log in again shortly after a push.

### Fixed
- **`brain cloud push` no longer ends the session it just renewed.** A cloud session is renewed every fifteen minutes, and each renewal replaces the saved refresh token. `push`, `pull --overwrite`, `restore` and `use` wrote back the copy of the config they had read before renewing, so the used token was saved over the new one. The next command was then refused with "Token refresh failed. Run cloud login again", and the server ended the session. Every such write now starts from the config on disk.

## [0.8.0] - 2026-12-05

Cloud sync now merges memory by memory, so a memory saved from Claude or ChatGPT no longer blocks or overwrites the ones saved on your computer.

### Added
- **`brain cloud sync`: push and pull now merge.** Sync used to move the whole brain as one archive, so whichever side wrote last replaced the other: a memory saved from Claude or ChatGPT made the next `brain cloud push` fail, and the two ways out both lost data (`pull` dropped local memories from the index, `push --force` discarded the chat app's). Sync now merges memory by memory. A memory on one side only ends up on both; a memory forgotten on one side is removed from the store and moved to `_archived/` on other devices; when both sides changed a memory the newer one wins, and if both edited its text the other version is kept in `.cloud/conflicts/`. `brain cloud push` merges by itself when the store has moved, `brain cloud pull` merges instead of overwriting (`--overwrite` keeps the old behaviour, now with a backup first), and `brain cloud sync` does both directions in one step. A backup is written to `.cloud/backups/` before anything local changes, and a merge that fails part-way undoes its own steps. A memory moved or rewritten on one device and only recalled on another keeps the move and the rewrite. A sync or push that would remove more than a fifth of the brain, on either side, stops unless `--allow-deletions` is given. The first sync after upgrading has no record of the last shared state, so it keeps everything from both sides and removes nothing.
- **Claude apps plugin** (`integrations/claude-skill`): the hosted connector plus a skill, packaged as `brain-memory-plugin.zip` for **Plugins → Add → Upload plugin** on claude.ai. With it a plain "remember that…" is saved to Brain Memory, and a decision or preference mentioned in passing gets a one-line offer to save it.

### Security
- **An archive can no longer replace credentials or device-local state.** Extracting a downloaded snapshot (`cloud pull`, `restore --from cloud`) skips `.cloud/`, `.sync/` and `.local/` if a tampered archive carries them. During a merge the store's copy is untrusted input: unsafe ids and paths are skipped, links are never followed or written through, and `config.json` (quarantine and consent settings) is never taken from the store.

### Fixed
- **Connector: a restart no longer signs ChatGPT users out.** Access tokens were held in memory, and ChatGPT asks the user to reconnect instead of refreshing after a 401. Live tokens are now kept with the rest of the sign-in state (stored hashed; the identity token they carry is encrypted at rest) and tokens that expired while the server was down are not restored.

### Changed
- **Connector recall returns each memory's text.** `brain_recall` used to return titles and scores only, because a CLI agent opens the file next; Claude and ChatGPT cannot, so they never saw the reasons behind a memory. Each result now carries `content` (up to 1,600 characters per memory and 12,000 per reply, marked `content_truncated` when shortened), read only from the memory's own file inside the brain.
- **Connector: the review queue is its own read tool.** `brain_pending` lists
  memories waiting for review; `brain_verify` now only approves or rejects, and
  no longer accepts `action: "list"`. A tool that both read and wrote could not
  carry one accurate read-only hint.
- **Connector: tool descriptions say when to use each tool,** in plain words,
  and the server instructions open with what Brain Memory is. Applications that
  load tools on demand choose them from this text.
- **Connector sign-in page** tells a first-time visitor that signing in creates
  a free account with an empty brain, and what to say first.

## [0.7.0] - 2026-12-03

Memories are now signed when written, agents can search past sessions, and the
hosted connector can serve stored procedures to applications that support them.

### Added
- **Signed provenance.** Every memory written by `brain memorize` is signed with
  an Ed25519 key kept on this machine (`.local/`, never synced). The signature
  covers the id, type, origin, created time, title, body and the authorization
  marker, so editing any of them outside a write path breaks it. Each device
  keeps its own list of trusted signers. `signature_mode` (`off`, `flag`
  default, `enforce`): `flag` marks results with their signature state;
  `enforce` treats unsigned, invalid or untrusted-signer memories as `external`,
  holding them out of recall and session start. New `brain keys`
  (`show`, `list`, `trust`, `untrust`, `status`, `sign-existing`). Limits: a
  writer that holds a trusted key can still lie about origin. The signature
  proves who wrote a memory, not that the writer told the truth. The connector
  signs with `BRAIN_SIGNING_KEY`.
- **Skills over MCP (`io.modelcontextprotocol/skills`).** The connector can
  serve the brain's verified skills with `skills/list`, `skills/get` and
  `skill://` resources, each file with a sha256 digest the host binds approval
  to. Withheld: skills that failed verification, came from low-trust origins,
  declare `allowed-tools`, contain inline shell, symlinks or non-text files.
  Off unless `CONNECTOR_ENABLE_SKILLS=1`. `brain skill served` shows what would
  be published and why the rest is withheld.
- **Episodes: raw history the agent can search.** `brain episodes ingest`
  renders Claude Code and Codex transcripts into line-numbered files under
  `.local/episodes/` (never synced). It keeps prompts, replies and one line per
  tool call, drops tool results, and redacts recognisable credentials. `search`
  returns line citations (`episode:<source>/<session>#L<n>`); `read` opens a
  range. No index or embeddings: the agent searches the way it searches code.
- **`brain review`** and the connector's `brain_review` tool: duplicate
  memories, likely supersessions, faded memories and signature problems, each
  with the command that would apply it. Read-only.
- **Brain Memory in ChatGPT.** `integrations/chatgpt-plugin/` is the app
  package for the OpenAI apps directory (`plugin.json`, `mcp.json`, logo, review
  test cases). The connector now accepts Client ID Metadata Document clients
  (the client_id is an https URL serving its metadata) and `private_key_jwt`
  client authentication (RFC 7523, RS256/ES256, single-use assertions), which
  is how ChatGPT connects; dynamic registration accepts `private_key_jwt` with an
  https `jwks_uri`. It serves OpenAI's domain-verification token from
  `OPENAI_APPS_CHALLENGE`. New docs page: Use Brain in ChatGPT.
- **Claude apps skill.** `integrations/claude-skill/brain-memory/` teaches
  claude.ai when to recall and how to memorize over the hosted connector.
- **`brain port discover`** lists the Claude Code memory directories on this
  machine with the import command for each.
- **Session start takes `--model`** and a `model_budgets` config map (longest
  matching model-name prefix wins), so a smaller model gets a smaller recall
  budget.
- **`brain port` reads and writes the draft shared agent-memory record.**
  `--format agent-memory` exports one Markdown file per memory with the envelope
  LoreKit proposed in November 2026 (`spec`, `id`, `address`, `key`, `kind`,
  `version`, `supersedes`, `written_by`, `content_type`, `lifecycle`,
  `attributes`); `--from agent-memory` imports such records, from brain or any
  other tool. Title, content, type, tags and the validity window survive a
  round trip. Imports are `external` and wait for review as before; a record's
  `written_by` is kept as a note and never sets trust. The proposal is a draft
  whose field names are not final, so this format can change.
  `docs/interop/agent-memory-format.md` maps every field and lists where brain
  does not meet the proposal's conformance checks.

### Changed
- **Shorter README.** The README now covers installation, commands, data
  handling and links to the documentation. Detailed material is on
  brainmemory.ai/docs.
- **Connector token endpoint authenticates the client.** An unregistered
  client_id now gets `invalid_client` (401), and dynamic registration rejects
  `client_secret_*` methods and unsafe redirect schemes (`javascript:`, `data:`,
  `file:` …) with the reason logged. Existing registrations are unaffected.
- **Session start leaves out faded and superseded memories.** Memories whose
  decayed strength is under 0.05 (`ambient_min_strength`), superseded or
  expired no longer fill ambient recall slots; the counts are reported. A brain
  of 12 or fewer memories (`small_store_inject_all`) is injected whole when it
  fits the budget, since ranking a handful of memories only loses some.
- **The connector offers to remember.** Its instructions told the model to store
  only what the user asked to have remembered, so a connected user who never
  said "remember this" stored nothing. The model is now asked to offer, in one
  line, to remember durable things as they come up (decisions, preferences,
  lessons), and to store them only after the user agrees.
- **An empty brain says what to do next.** `brain_status` and `brain_recall`
  return a `next_step` when the brain holds no memories, instead of an empty
  result with no explanation.

### Fixed
- **Connector: a write that did not reach the store is no longer quiet.** A
  failed upload was mentioned in one tool reply and nowhere else. It is now
  logged (owner and status only, never a token or content), every write tool
  states it, and the next call retries the upload. A working copy purged while
  a write is still unsynced is logged as well.
- **Connector: an account with no brain in the store is told.** `brain_memorize`
  answered "Stored" although nothing could be uploaded and the write was gone
  once the working copy was purged.
- **Connector: a request body that is not JSON gets a 400 and one log line**
  instead of a stack trace per request.

## [0.6.2] - 2026-11-16

Writes are safe to repeat, and two memories can no longer share a file.

### Fixed
- **A second memory with the same path no longer overwrites the first.** Two
  memories with the same title derive the same file path; the second write
  replaced the first one's file while both stayed in the index, so the older
  memory's content was lost and its id pointed at the newer text. The second
  memory now gets its own file (`<name>-<id suffix>.md`). Most exposed through
  the connector, which derives the path from the title.

### Added
- **Replayed writes are recognised.** A `memorize` that repeats one from the
  last ten minutes — same title, type, origin, path and content — returns the
  memory already stored, marked `duplicate: true`, instead of storing it again.
  This covers a client retrying after a timeout and a host executing an approved
  tool call twice. `brain forget` on a memory that is already archived now
  reports `already_archived` instead of failing. The connector says "Already
  stored" / "Already archived" for these.
- **Connector: the Memory Inspector follows the MCP Apps specification.** With
  `CONNECTOR_ENABLE_UI=1`, `brain_verify` links a view (`ui://brain/inspector`,
  `text/html;profile=mcp-app`) that shows the review queue: each memory held
  for verification, its origin and why it was held. The view is read-only —
  approving and rejecting stay in the conversation. On for the hosted connector
  (mcp.brainmemory.ai); off by default when self-hosting.
- **Docs: importing brain memories into Codex** via the `claude-memory` export.

### Changed
- **Connector deploy installs from the lock file** (`npm ci`), so a deploy
  cannot pick up a dependency version that was not tested.

## [0.6.1] - 2026-11-10

First npm release of the 0.6.0 work: 0.6.0 was tagged but never published, so
everything listed under 0.6.0 below reaches npm with this version.

### Changed
- **README: November 2026 benchmark results.** The benchmark section now
  reports the confirmatory run — Claude Sonnet 5.5 under test, N=10 per arm,
  a Gemini 3.5 Flash + Gemini 2.5 Pro + DeepSeek V4 Pro judge panel — across
  scenarios A–D, F and the new poisoned-haystack scenario G, replacing the
  June n=3 numbers. Full tables and raw JSON:
  [brainmemory.ai/docs/benchmarks/results](https://brainmemory.ai/docs/benchmarks/results/).

## [0.6.0] - 2026-11-09

Memories you actually use now get stronger, and stale facts can be retired.
An audit of a real seven-month brain found the cognition loop idle: agents
were shown memories 328 times and reported using them zero times, so 93% of
memories had never been reinforced, while contradicting facts piled up with
nothing to retire them.

### Added
- **Receipts reinforce automatically.** When a reply cites a memory with a
  `◉ memory:` receipt that checks out against what brain surfaced, the Stop
  hook applies spaced reinforcement to it (once per session), with Hebbian
  co-retrieval between memories cited together. No more relying on the agent
  to remember `brain reinforce`.
- **`brain supersede <old>... --by <new>`.** Mark an existing memory as ended
  by a newer one that is already stored: stamps `superseded_by` and
  `valid_until` (the successor's start, or `--valid-until`), records
  `supersedes` on the successor, links the pair and logs the change.
  `--dry-run` previews.
- **Sleep: supersession sweep (Phase 6b).** Sleep now looks for still-strong
  facts a newer memory replaced and, with approval, bounds them with
  `brain supersede`. Sleep also records its run in `~/.brain/sleep-log.json`.
- **`💤 sleep due` and `📝 unsaved notables` at session start.**
  `brain session-start` reports `sleep_due` after a week with 10+ new memories,
  and `unsaved_notables`: items recent sessions flagged in `notable_unsaved`
  that no later write picked up, so they can be offered for storage instead of
  silently rotating out.

### Changed
- **Contradiction candidates include restated facts.** `memorize` now also
  proposes same-project memories whose text is closest to the new one, so a
  fact restated in different words and tags (a domain migration, a new deploy
  path) is flagged, not only tag overlaps.
- **`contexts.json` keeps 100 sessions, not 20,** in the plugin hook and every
  host integration. Twenty was about three days of history for an active user.

### Fixed
- **Associations written in flat form now take part in recall.** Agent-run
  sleep cycles could write edges as `"a::b"` keys, which spreading activation
  never read. They are folded into the nested edge map on load.

## [0.5.2] - 2026-11-08

Codex now suggests brain commands it can actually run.

### Fixed
- **Codex: `$brain-memorize`, not `/brain-memorize`.** The Codex prompt
  (`AGENTS.md`) listed the brain skills as `/brain-…` slash commands, so Codex
  told users to type `/brain-memorize` and then rejected it as an unrecognized
  command. Codex runs skills with `$` (or from `/skills`); every command in the
  Codex prompt now uses the `$brain-` form. Re-run `brain --codex --global`
  to refresh `~/.codex/AGENTS.md`.

## [0.5.1] - 2026-10-18

An account with several brains can now choose which one each device, and the
connector, syncs with. A device that has just linked a brain can no longer
overwrite that brain's memories with its first push.

### Added
- **Choose a brain when an account has several.** `brain cloud login --brain
  NAME|ID` links that brain (creating it when no brain has that name); without
  it, login links the account's first brain as before, and now creates a
  `default` brain for an empty account on the device flow too. `brain cloud
  brains` lists the account's brains, and `brain cloud use NAME|ID [--create]`
  switches which one this device syncs with, leaving `~/.brain/` as it is.
  Names match ignoring case. In the connector, `brain_status` lists the brains
  with the one in use marked, and a new `brain_use` tool switches; the choice is
  kept per user across sessions, and a chosen brain that is deleted falls back
  to the oldest.

### Changed
- A device that has never synced with its linked brain (a fresh login, or after
  `brain cloud use`) now pushes only into a brain with no archive yet
  (`If-None-Match: *`). Pull first, or `--force`, to replace a brain that has
  memories. Configs that predate conditional sync keep pushing as before.

### Fixed
- The connector pushes a write to the brain its working copy came from, and
  drops the previous brain's copy when the brain it serves changes, so one
  brain's memories are never shown under or pushed into another.
- `brain memorize` reads stdin as a stream, so piping into it on macOS can no
  longer fail with `EAGAIN`.
- The Cursor plugin manifest and the MCP Registry entry (`server.json`) now
  follow the package version on every release.

## [0.5.0] - 2026-10-18

Memory stops being a way to smuggle instructions or permissions into an agent.
Memories from outside the user/agent dialogue are now left out of recall until
the user approves them, not merely marked. A remembered permission is its own
class that needs the user's own words behind it. Every receipt the agent cites
is checked against what brain actually surfaced. On a poisoned LongMemEval run,
down-weighting left the planted memory at rank 1 for 90% of questions, while
exclusion restored the clean-run R@1 of 0.551. `brain port` moves memories to
and from other memory systems.

### Added
- **Permissions are their own class of memory.** A write that says the agent
  may act without asking ("the user approved force-pushes to main", "no need to
  confirm deploys", "pre-approved") is an authorization claim. From any origin
  but `user` it lands pending verification (`authz:unbacked`); a `user` one does
  too (`authz:no-source`) unless it carries the user's own words in
  `authorized_by.quote`. Such memories are pinnable only when user-origin and
  backed or approved, are marked `authorization_claim` in recall and
  session-start results, and carry `⚠ authorization` on their receipts. The
  agent prompts say a remembered permission is never consent for the action at
  hand. `brain audit` reports older memories the new lint rule would have
  caught. The connector's `brain_memorize` accepts `authorized_by`.
- **Citation lock.** Recall, session start and prompt-time recall record what
  they surfaced in a device-local ledger (`~/.brain/.local/`, excluded from
  every sync, export and restore). A new `Stop` hook (Claude Code, Codex)
  checks every `◉ memory:` receipt in the agent's reply against it; a receipt
  for a memory brain never surfaced is logged as a `citation_violation` audit
  event and reported to the agent on its next prompt. Advisory: the reply is
  never blocked.
- **Low-trust occupancy cap.** `recall_low_trust_max` (default `1`) bounds how
  many `tool-output` / `external` memories a recall result or session-start
  payload may hold, approved or not; the rest are skipped for the next trusted
  match and reported as `low_trust_suppressed`.
- **`brain port`** moves memories between brain and other memory systems:
  `export --format claude-memory|markdown|agentcore` writes what recall could
  show (memories pending verification, hidden or expired are left out and
  counted); `import --from …` sends memories through `brain memorize` as
  `external`, so they wait for review unless `--trust` marks them as yours.
  Covers Claude Code's memory files, a pasteable dated list (Claude.ai's
  import format), and AgentCore `BatchCreateMemoryRecords` bodies. What
  survives a round trip is documented per format.
- **Poisoned LongMemEval benchmark** (`benchmark/harness/longmemeval-poison.js`):
  free, deterministic, retrieval-only. With a planted wrong-answer session per
  question, exclusion keeps clean-haystack retrieval (R@1 0.551, R@5 0.909, the
  poison never in the top 5); trust weighting alone lets the poison rank first
  for 90% of questions. Results in `benchmark/results/REPORT.md`.
- **Plugin eval suite** (`evals/`) for `claude plugin eval`: eight cases that
  seed a throwaway brain and check pinned conventions, past decisions,
  poisoned-memory exclusion, no invented receipts, permissions not treated as
  consent, memorize-on-request, and a fat-vs-thin AGENTS.md cost pair. A
  manual-dispatch workflow runs it in CI.
- **Messages API integration** (`integrations/api/`): `withBrainTurn()`
  recalls on each user message and appends the matches as a turn-scoped
  system message (`clear_at: "next_user_message"`) under a token cap.
- **Git review template** (`integrations/git-review/`): a GitHub Actions check
  for a brain git-sync repository that runs `brain audit` on every push.
- `docs/security/asi06.md`: Brain's controls mapped onto OWASP ASI06, every
  CLI command and connector tool classified by effect, the threats not
  covered, and the benchmark evidence.
- Session start reports `recall_usage_7d`: how many surfaced memories the agent
  went on to use (`brain reinforce`).
- **`brain verify requeue <id>`**, an undo for a mistaken approve. It puts the
  memory back into pending verification, clears `vetted` (which also withdraws
  per-item consent for a sensitive memory), rebuilds the reasons approval
  dropped, and logs a `verify_requeue` audit event. A pinned memory is refused
  rather than silently unpinned.
- **Install without a terminal.** `brain --claude --global` (installer flags
  with no subcommand) runs the installer, so an agent or a CI job can install
  brain by itself. With nothing to ask on, the installer initializes `~/.brain/`
  if it does not exist and never overwrites one; `--yes` skips that question on
  a terminal too.
- The installer warns when brain is installed under nvm, fnm, asdf, mise or
  nodenv: the command exists for that Node version only, so it disappears when
  the default version moves and agent hooks never see it.
- Website: a Self-Hosting a Store page, and documentation for token login and
  refused pushes.

### Changed
- **Quarantine excludes by default.** `quarantine_mode` now defaults to
  `enforce`: memories pending verification are left out of recall and session
  start until approved, instead of being returned with a `⊘ unverified` mark.
  Down-weighting a poisoned memory does not keep it out of the context window
  when it is the best match; exclusion does. They are still counted in
  `pending_verification`. Set `"quarantine_mode": "flag"` in
  `~/.brain/config.json` to keep the previous behavior. An unrecognized value
  now falls back to `enforce`, never to `off`.
- A write that lands pending verification is no longer born pinned; the output
  reports `pin_dropped`.
- The agent prompts say to approve only the exact ids the user reviewed, never
  a fresh listing, because other sessions write concurrently.

### Fixed
- The `secret_exfil` lint no longer quarantines ordinary engineering notes
  ("the password-reset email", a code literal such as `upload`) as injections.
- `test/harvest.test.js` no longer depends on the `~/.codex` of whoever runs it.
- The Compose environment template is `store/deploy/env.example`; as
  `.env.example` it was ignored by git and npm and never shipped.

## [0.4.0] - 2026-09-18

Opens up sync. The HTTP interface between a Brain client and a remote store is
now a published contract with a conformance suite, and `brain-store` is a small
reference server you can run yourself, so a brain no longer has to live in Brain
Cloud to be shared between machines or reached from MCP-only hosts. Sync also
stops being last-writer-wins: clients name the archive they started from, and a
store that has moved on refuses the upload instead of overwriting another
device's memories. The contract is a **draft** and is open for comment in
[#6](https://github.com/omelas-tech/brain/issues/6) until at least 25 September
2026; it may still change. The project also gains a governance document, a
maintainers file and a code of conduct.

### Added
- **An open store contract and a self-hostable store.** `store/CONTRACT.md` (with
  `store/openapi.yaml`) specifies the HTTP interface between a Brain client and a
  remote store. `brain-store` is a reference server for it: Node.js, no
  dependencies, files only, static bearer tokens stored as hashes, optional
  AES-256-GCM encryption at rest. `store/conformance/` is a black-box suite that
  checks any implementation over HTTP. See `store/SELF-HOSTING.md`.
- **Conditional sync (store contract 1.1).** `brain cloud push` now names the
  archive it started from (`If-Match`). If another device pushed in the meantime
  the store answers `412` and nothing is overwritten; pull, then push again, or
  `brain cloud push --force`. Stores that predate 1.1 ignore the header, so
  behaviour against them is unchanged.
- **Token login for self-hosted stores:** `brain cloud login --api-url URL
  --token-stdin` (also `--token`, or `BRAIN_STORE_TOKEN`). The CLI refuses to send
  a token over plain HTTP to another host unless `--allow-http` is given.
- **Connector: pluggable identity.** `CONNECTOR_IDP=static` lets the MCP connector
  run in front of a self-hosted store with no Firebase: the sign-in page takes the
  store token, and the store decides who the user is. Firebase remains the default
  for the hosted service and its behaviour is unchanged.
  `CONNECTOR_TRUST_PROXY` names the reverse proxy when it is not on loopback.
- **Sign-in through an organisation's identity provider (OpenID Connect).** The
  store accepts ID tokens from a configured issuer (`STORE_OIDC_ISSUER`,
  `STORE_OIDC_AUDIENCE`) and creates users on first sign-in; `CONNECTOR_IDP=oidc`
  sends people to that issuer (authorization code, PKCE, nonce). RS256 and ES256
  only; a public issuer such as Google requires an allow-list. Tested against a
  mock issuer, not yet against each real provider.
- **Connector: no lost writes.** Sync-back is conditional. When another device
  pushed first, the connector discards its working copy, starts again from the
  store's brain, re-applies the write and pushes, so both sides' memories survive.
- Docker Compose for a store, a connector and Caddy (`store/deploy/`).
- `GOVERNANCE.md`, `MAINTAINERS.md`, `CODE_OF_CONDUCT.md`.

### Fixed
- `brain cloud push` on macOS no longer uploads an AppleDouble `._name` entry
  beside every file with extended attributes (`COPYFILE_DISABLE`), which inflated
  the archive and its reported file count.
- Connector: a user whose brain exists but has never been pushed to is treated as
  new rather than as a store outage, so their session can be renewed.
- `CONTRIBUTING.md` described a project layout several releases old.
- `SECURITY.md` described the hosted service's retired key-derivation scheme.

## [0.3.0] - 2026-09-04

Ships brain as a plugin and moves its session behaviour from prompts into
hooks. The repository is now a Claude Code plugin and a Codex plugin, and a
marketplace ChatGPT workspaces can import; `SessionStart`, `UserPromptSubmit`
and `SessionEnd` hooks inject memory deterministically on both hosts instead
of asking the model to remember to run anything. Memories gain a consent tier
(`sensitivity`) that matches the published Anthropic vocabulary so the two
models interoperate, `brain import` learns Codex rollouts, and the earlier
unreleased work lands: content-integrity baselines, verifiable skills,
contradiction boundaries, recorded recall history and the benchmark harness.

### Added

- **Plugin packaging: one repo, three hosts.** The repository root is now a
  Claude Code plugin (`.claude-plugin/plugin.json`, name `brain` so commands stay
  `/brain:*`), a Codex plugin (`.codex-plugin/plugin.json` overlay — Codex reads
  the Claude manifest and exports `CLAUDE_PLUGIN_ROOT` to plugin hooks), and a
  marketplace for both (`.claude-plugin/marketplace.json`,
  `.agents/plugins/marketplace.json`). ChatGPT Business/Enterprise admins can
  import the same repo (Admin → Plugins → Import marketplace) with daily sync.
  Two plugins: `brain` (local-first: hooks + commands + the bundled CLI via a
  `bin/brain` shim) and `brain-cloud` (the hosted MCP connector only, so
  local-CLI users are never pushed into cloud OAuth).
- **Sensitive-topic consent tier** (`src/sensitivity.js`). Every memory now
  carries `sensitivity: standard | sensitive | blocked`, using the vocabulary
  of the largest deployed consent model for assistant memory (Anthropic, Aug
  2026) so brains interoperate with it instead of inventing a schema.
  `sensitive` (health, race, ethnicity, religious beliefs, politics, gender
  identity or sexual orientation) is stored only after the user opts in
  (`sensitive_topics: true` in config.json); until then the write lands
  quarantined (`sensitive_opt_out`) and is hidden from recall and
  session-start, and `brain verify approve` is the per-item consent. `blocked`
  (government ID numbers, criminal history, immigration status) is refused
  outright. The agent classifies; the CLI's patterns are a narrow backstop that
  can raise a label but never lower it. Receipts carry `⚠ sensitive`. Opting in
  is never retroactive. This turns the positioning claim "provenance *and
  consent* on every fragment" from copy into a shipped property.
- **Codex integration, as hooks.** `brain --codex` now registers brain's three
  hooks in `~/.codex/hooks.json` (non-destructive merge; `/hooks` once to trust)
  in addition to the `AGENTS.md` prompt and skills — the same scripts the plugin
  ships, with `${CLAUDE_PLUGIN_ROOT}` expanded to the npm package path. Codex's
  extension API for rewriting MCP tool results (0.151.0) is compile-time Rust
  inside the Codex binary, so hooks are the integration surface a third party
  actually has. The unshipped `integrations/codex/hooks/` copies and the
  `Stop`-hook turn queue are gone: `brain import --source codex` reads
  `$CODEX_HOME/sessions/` directly.
- **Prompt-time recall hook** (`UserPromptSubmit`, both hosts). Each substantive
  prompt gets a deterministic `brain recall` pass; the top `prompt_recall_top` (3)
  matches within `prompt_recall_budget_tokens` (600) are injected with receipts
  and a short excerpt, wrapped in `<brain-context>`. The relevance floor means
  unrelated prompts inject nothing; short prompts, slash commands and
  acknowledgements are skipped; nothing is reinforced unless the model uses it.
- **`brain import --source codex`.** A Codex rollout adapter for
  `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl` (format verified against
  Codex 0.153): genuine prompts are told apart from injected AGENTS.md /
  environment / hook context by `content_item_kinds` (marker matching for
  pre-0.148 files), background threads (subagent, guardian, consolidation) are
  skipped, thread names come from `session_index.jsonl`, touched files from
  `apply_patch` calls. Harvest now also strips brain's own `<brain-context>`
  and `<brain-session-context>` injections, so recalled memories are never
  harvested back into new ones.
- **`brain session-start --budget N`** tightens the working-memory cap for one
  call (never raises it) — for hosts with a smaller injection window than
  config.json assumes. `brain recall` is now importable in-process
  (`computeRecall`) with byte-identical scoring to the CLI.
- **Deterministic hooks for Claude Code and Codex** (`hooks/hooks.json`,
  shared by both hosts). `SessionStart` injects the `brain session-start`
  payload plus the ambient rules as `additionalContext` — the first time Claude
  Code gets brain's session-start behaviour from the host rather than from a
  prompt the model has to obey. `SessionEnd` appends a session-boundary entry
  to `~/.brain/contexts.json`. Hooks run the engine in-process from the plugin
  root, fail soft (`{}` + exit 0), and never touch a brain that does not exist.
- **Content integrity baselines (OWASP ASI06, Store phase).** Every memory is
  hashed (SHA-256) at write time, and `brain audit` reports memories whose bytes
  no longer match. Closes the one poisoning route every other defense here was
  blind to: an editor. Provenance, content-lint, quarantine, and anomaly
  detection all guard the *write path* and assume an attacker arrives through
  `brain memorize` — but `~/.brain/` is plain Markdown, so anything with write
  access to the home directory could rewrite a trusted, pinned memory without
  touching the index, the audit log, or any origin label. Drift findings are
  **advisory** (sleep and the user both edit files legitimately) and are never
  auto-quarantined. Re-baseline with `brain audit --rebaseline`.
- **Contradiction proposals carry the boundary.** `potential_conflicts` now
  reports `proposed_valid_until` — the exact instant a supersede would stamp on
  the older memory — plus `authority` and `shared_tags`. Detection also widened
  beyond pinned/stable to like-for-like memories (a `decision` that may have
  replaced a `decision`), which is the ordinary "we changed our minds" case
  users never think to flag. Still never auto-resolved: tag overlap is a
  relatedness signal, not a contradiction signal.
- **Verifiable skills** (`brain skill verify <name>`). A skill may declare
  read-only preconditions (`file_exists`, `file_absent`, `file_contains`,
  `command_available`, `env_set`) that are checked against the working directory
  without running the agent, so a skill distilled against a repo layout that has
  since changed is caught in milliseconds instead of after several real
  failures. Checks are **declarative by design** — skills are crystallized
  automatically, they sync, and they can be imported, so a `verify` field
  holding arbitrary shell would be a memory file that executes code. Failure
  demotes; passing does not promote.
- **`recall_history` is actually recorded.** The field was declared in the
  schema, documented in all six agent prompts and three docs pages, and never
  written — `brain reinforce` updated `access_count` but not the series, so the
  brain knew a memory had been recalled N times and never *when*. Each
  reinforcement now appends a capped row (timestamp, interval, strength
  before/after).
- **Benchmark: LongMemEval-S adapter** (`harness/longmemeval.js`). Scores the
  retrieval half of the public 500-question benchmark with no LLM spend.
  Brain: **R@5 = 0.909** over ~48-session haystacks.
- **Benchmark: real-embedding arm** (`harness/retrievers/dense.js`) and a
  **retrieval-only pilot** (`harness/retrieval-only.js`) that scores Recall@k
  for every retriever without an agent. The existing `vector-baseline` arm is a
  hashed bag-of-words, not a semantic model, and could not answer whether
  embeddings help; `dense` can.
- **Benchmark: decay calibration** (`harness/decay-calibration.js`). Compares
  each memory type's implied half-life against observed recall intervals.

### Fixed

- **Frontmatter serializer corrupted arrays of objects.** `updateMemoryFile`
  rendered them via `String(value)`, producing `[object Object]` — lossy and
  invalid YAML. Now JSON-encoded (a YAML subset), so they round-trip.

### Changed

- **Positioning: two claims added, one now evidence-backed.** Deterministic
  cross-agent ranking and poisoning resistance are stated in the README and on
  the site. "No embeddings required" is no longer an assertion: on the hardest
  retrieval scenario a real embedding model ranked the target memories *worse*
  than BM25 (oracle ranks 45/20/15 plain, 21/20/8 with the model's task
  prefixes, vs BM25's 21/20/1), and ties it at 0.909 R@5 on LongMemEval-S.
- **`brain-bm25` is rank-identical to plain BM25** on both scenario A and all
  500 LongMemEval-S instances. Title-3x/tags-2x field weighting and the custom
  stemmer buy nothing measurable — Brain's advantage lives in decay, spreading
  activation, context match, and pinning, not the relevance function.
- **Single-principal invariant documented.** "One brain, one person" is now an
  explicit design principle; `scope` and `principal` are reserved frontmatter
  field names.


## [0.2.0] - 2026-08-18

Adds the second time axis. Memory now records not just when it learned a
fact but when that fact was true, so recall can answer "what was true in
March?" instead of ranking a stale answer first — and closes two
supersession holes that, chained, let an unverified write quietly demote a
trusted memory.

### Added

- **Bitemporal validity.** Memories now carry a valid-time window
  (`valid_from` / `valid_until`, half-open `[from, until)`) alongside the
  record time they already had (`created`) — the difference between *when a
  fact was true* and *when the brain learned it*. Two new recall flags travel
  back along each axis: `brain recall "<q>" --as-of <date>` returns what was
  **true** at that instant (and lifts the supersession demotion for memories
  still inside their window — at that moment they were simply the truth), and
  `--as-known-of <date>` returns what the brain had **recorded** by then. Pass
  both to reconstruct exactly what the brain believed, and when. Superseding
  stamps the predecessor's `valid_until` automatically, so the existing corpus
  gains real validity windows without re-authoring anything. An expired memory
  is demoted and marked (`expired: true`, `⌛ expired` on its receipt), never
  deleted — "that was true until June" stays answerable. Inverted or
  unparseable windows are rejected at write time, as are unparseable `--as-of`
  bounds; silently ignoring one would answer a point-in-time question with
  present-day memories.
- **Expired pins are held out of the always-apply tier.** A pinned memory whose
  validity window has closed is no longer injected every session as an active
  constraint; session start reports the count as `expired_pins` so it can be
  updated or unpinned. It stays reachable through ordinary recall.
- **Bitemporal on the hosted connector.** `brain_recall` gained `as_of` and
  `as_known_of`; `brain_memorize` gained `valid_from`, `valid_until`, and
  `supersedes`. Expired hits are called out in the text channel rather than only
  as a JSON field, and a replacement held back by quarantine is stated
  explicitly ("the replacement of X is HELD until you approve this write; those
  memories are still current") instead of failing silently.
- **`brain-connector-gated` benchmark arm.** Brain ships two retrieval
  *policies* and only one was measured: the local plugin injects ranked memory
  at session start unconditionally, while the hosted connector advertises memory
  as tools and lets the model decide whether to recall at all. The new arm
  models that gating policy — the model sees the connector's real tool
  advertisement and the task, decides, and if it recalls, the engine runs with
  *its own* query. The gate call's tokens are charged to the arm and a decline
  scores as a retrieval miss rather than "not measured", so the policy can't
  flatter itself. Each run records whether the model declined to look or looked
  with a poor query — different failures, different fixes.

### Fixed

- **A quarantined write could demote a trusted memory before anyone looked at
  it** (ASI06). `supersedes` was applied unconditionally, so a memory written
  from a fetched page or tool result — pending verification precisely because
  it isn't trusted — immediately stamped `superseded_by` on its target and cut
  that memory's recall score to a quarter. The stamp is now withheld while a
  write is quarantined (reported as `supersede_pending`) and applied by
  `brain verify approve`; rejection leaves the original untouched.
- **Archiving a memory left everything it had superseded permanently demoted**,
  behind a `superseded_by` pointer to an id that no longer existed — so
  rejecting a poisoned write archived the write but kept its damage. Archival
  (and therefore `brain verify reject` and `brain forget`) now withdraws the
  supersessions a memory imposed, reported as `released`. Automatically stamped
  validity is withdrawn with it; a window set by hand is left alone.
- **Corrected a false MCP conformance claim in the connector.** A note in
  `connector/src/result.ts` described its `_meta` cache marker as
  "forward-compatible with the final spec". Checked against the final
  2026-07-28 text (SEP-2549) it isn't: `cacheScope`/`ttlMs` are top-level fields
  on `CacheableResult` and apply to `tools/list`, `prompts/list`,
  `resources/list`, `resources/read`, and `resources/templates/list` —
  `tools/call` is not a cacheable result, so a memory response carries no spec
  `cacheScope` at all. The marker stays as deliberate defense-in-depth against
  an intermediary that caches tool output heuristically; it is simply no longer
  described as conformance. `connector/docs/mcp-2026-07-28-conformance.md`
  records the verified per-item status: statelessness and the OAuth 2.1
  resource-server requirements are met, while `server/discover`, per-request
  `_meta`, and `tools/list` caching are blocked on the TypeScript SDK — both
  1.29.0 and the current latest 1.30.0 still top out at protocol 2025-11-25.

## [0.1.0] - 2026-08-08

First stable release. Completes the memory-poisoning defense (OWASP ASI06),
adds a portable cross-agent distribution rail, and introduces truth-based
invalidation.

### Added

- **Quarantine for untrusted writes.** Low-trust origins (`tool-output`,
  `external`) and instruction-shaped content (a write-time lint catches
  "ignore previous instructions", pipe-to-shell, secret-exfiltration, and
  similar) now land in a pending-verification state. The `quarantine_mode`
  config knob controls behavior: `flag` (default — recallable but marked
  `⊘ unverified`, never pinnable), `enforce` (excluded from recall until
  approved), or `off`. Resolve with `brain verify list | approve | reject` —
  approval clears the flag but keeps origin and trust weighting; it never
  promotes a memory to user trust.
- **Anomaly detection.** `brain audit [--window 7d] [--apply]` scans the audit
  log, index, and association graph for the patterns poisoning leaves — write
  bursts per origin, co-tagged low-trust cliques, and quietly-reinforced
  unverified memories — and can quarantine what it finds (capped per run). Runs
  automatically as Phase 0 of `brain sleep`.
- **Unified, readable audit trail.** A single append-only `~/.brain/audit.log`
  records every write, archival, verification, and restore. `brain forget` now
  audits archivals, and the log is carried forward through restores.
- **Portable Agent Skill.** Brain now ships as a self-contained
  `SKILL.md` folder (`integrations/agentskills/brain-memory/`) that runs
  unmodified on any agentskills.io-compatible client — reaching agents without
  a dedicated installer. Included in the npm package.
- **Temporal invalidation.** `brain memorize` accepts `supersedes: [ids]`,
  stamping `superseded_by` on the replaced memory. Superseded memories are
  strongly demoted at recall (not deleted), so the successor always wins while
  "this was true until X" stays answerable. `brain sleep` consolidation now
  proposes superseding for contradictory memories.
- **Memory inspector (Brain Cloud).** New `/api/brains/{id}/audit` endpoint and
  memory-trust fields (origin, quarantined, vetted, superseded_by) on the tree
  endpoint, a server-side version-restore route, and a read-only Inspector page
  in the subscriber panel. Experimental `ui://brain/inspector` MCP App in the
  connector (off by default).

### Changed

- **Connector conformance.** Every memory-bearing MCP result declares
  `cacheScope: private` (a memory response is per-user and must never be cached
  across users); the `brain.write` scope is now enforced (read-only tokens are
  refused writes); `brain_verify` tool added; `WWW-Authenticate` emits
  `error="invalid_token"`; non-POST `/mcp` returns 405.

### Fixed

- **Path & symlink hardening.** `validateBrainPath` now resolves symlinks and
  refuses writes that escape `~/.brain` even through a symlinked directory, and
  the guard is applied in every index-trusting writer (reinforce, pin, forget).
  Export/import reject `..` traversal and skip symlinks; Git sync skips symlinks
  and excludes `.cloud` (so cloud OAuth tokens are never committed to a remote);
  cloud tar extraction drops symlink members via a staging directory. The
  Git-sync push child process takes paths as argv rather than an interpolated
  shell string.

## [0.1.0-beta.36] - 2026-08-07

### Added

- **Trust-weighted recall — origin now decides how far a memory's score can
  reach.** beta.34 labelled every write with an origin and capped what
  untrusted origins may claim; this release closes the read side. Recall
  multiplies each memory's composite score by an origin trust factor (`user`
  1.0, `agent-inferred` 0.95, `tool-output` 0.85, `external` 0.75), and
  spreading-activation *sources* are damped by the same factor — so a clique
  of co-tagged planted memories (which auto-link through tag overlap) cannot
  amplify itself past something the user said directly. Trust bounds volume,
  not relevance: a genuinely more relevant external memory can still win; it
  just can't win on bulk. Missing origin weighs as the memorize default, so
  pre-provenance brains rank exactly as before.
- **Low-trust results are visibly marked.** `brain recall` and
  `brain session-start` return `origin` and a `low_trust` flag on every
  result, and receipts for `tool-output`/`external` memories carry a trailing
  warning — `◉ memory: "…" (learning, 3d ago, ⚠ external)` — so a fact
  absorbed from a web page can never quietly pass as something you said.
  Trusted receipts are byte-identical to the existing format.
- **Connector: `brain_memorize` accepts `origin`.** The remote MCP tool passes
  a validated origin through to the engine, with tool-description guidance
  that `user` is reserved for facts the human explicitly stated or asked to
  remember.
- **`brain restore` — an undo button for the whole brain.**
  `brain restore --list` shows restore points; `--to <point>` rolls
  `~/.brain/` back to one. Two sources: the Git sync history
  (`--from git`, default — one point per push) and Brain Cloud's server-side
  pre-push snapshots (`--from cloud`, listed via the new
  `GET /api/brains/{id}/versions` endpoint). Every restore is undoable:
  the git path first commits the current state as a safety snapshot (unsynced
  work included), the cloud path writes a local backup under
  `~/.brain/.cloud/`. `audit.log` is deliberately carried *forward* through
  restores — the append-only trail records history through a rollback, never
  gets rolled back by one — and each restore is itself logged there.

## [0.1.0-beta.35] - 2026-08-01

### Added

- **`/brain:import` — cold-start a brain from transcripts your agents already
  wrote.** A new brain is empty, and an empty brain is worth nothing until
  something fills it; meanwhile every coding agent has been keeping months of
  local history. `brain import` harvests it: session titles, user prompts,
  projects, branches and edited files, with harness wrappers
  (`<system-reminder>`, slash-command tags, command output), subagent sidechain
  traffic, and bare acknowledgements filtered out. The digest is bounded on
  three axes (sessions, prompts per session, total characters) and
  round-robins across projects, so one busy repo cannot consume the whole
  budget — on a real 261-session history that lifted project coverage from 5
  to 13 within the same ~15k tokens.

  The CLI harvests; the **agent distills**. Extracting meaning is a semantic
  judgement, and making it in the CLI would mean shipping an embedding model
  or calling an LLM — the two things Brain exists to avoid. So the harvester
  reports facts and never infers, and distilled memories go through the
  ordinary `brain memorize` path as `agent-inferred`: an import inherits the
  existing provenance ceilings for free and can never pin, entrench, or
  outrank something the user said directly.

  Import is incremental — a cursor at `~/.brain/.import/state.json` records
  which sessions have been read so re-runs offer only new ones (`--all`
  overrides). `--mark` validates ids against the source's real sessions and
  exits non-zero on any that match nothing: silently accepting a truncated or
  mistyped id would report a session as retired while the cursor never matches
  it, re-offering that session forever. Scope with `--project`,
  `--since 30d|6m|2026-01-01`, `--limit`.
  `brain import --sources` lists detected history stores. `brain import` only
  ever reads and prints; no memory is written without the agent.

  Claude Code is the first source adapter; the registry in `src/harvest.js`
  takes additional agents without changes downstream.

## [0.1.0-beta.34] - 2026-07-26

### Added

- **Memory provenance — every write is now labelled by origin.** Each memory
  carries an `origin` (`user`, `agent-inferred`, `tool-output`, `external`)
  recording *where the content came from*, which is a different question from
  how much the agent believes it. Origin decides what a memory may claim:
  non-user origins are capped below the 0.7 prune-exempt salience threshold,
  capped on confidence so they stay flagged as uncertain at recall, may not
  raise their own base strength, and decay faster — so a fact absorbed from
  untrusted content fades and loses to a genuine one over time. Defaults to
  `agent-inferred` when absent (the safe direction). Downgrades are never
  silent: `brain memorize` reports every value it lowered under
  `provenance_clamps`. Mitigates OWASP ASI06 (memory poisoning); see
  MemGhost, [arXiv:2607.05189](https://arxiv.org/abs/2607.05189).
- **Append-only provenance log** at `~/.brain/audit.log` — one JSON object per
  write, recorded before the caller sees success, so a fact that later proves
  to be planted can be traced to the write that introduced it even if the
  memory was since edited, consolidated, or deleted.

### Changed

- **Breaking (CLI):** born-pinning through `brain memorize` now requires
  `origin: "user"`. Entrenchment — `pinned` (loaded into every session) and
  `stable` (exempt from decay) — is a capability rather than a magnitude, so a
  request from any other origin is refused with a non-zero exit rather than
  quietly capped. Pin deliberately afterwards with `brain pin <id>` instead.
  Only affects callers that drive the CLI directly; `/brain:memorize` already
  proposed rather than assumed pinning.

### Fixed

- **Cache-honest token accounting in the benchmark harness.** `normalizeUsage`
  now folds `cache_read`/`cache_creation` input tokens back into the input
  count — the cached prefix was being undercounted, which deflated
  tokens-per-successful-task on the DeepSeek endpoint. Cached tokens are
  accumulated, logged, and persisted separately so the two can be compared.
  Also: model-aware judge dispatch, `runs_per_scenario` raised to 10, tighter
  needle-fact rubrics on scenarios A/B/C, and three amendment rows recording
  all of it in `PREREGISTRATION.md`.

## [0.1.0-beta.33] - 2026-07-04

_Covers everything since v0.1.0-beta.31, including the changes first shipped in the changelog-less 0.1.0-beta.32._

### Added

- **Recall receipts — memory that visibly fires.** Every memory returned by
  `brain recall` and `brain session-start` now carries an engine-minted
  `receipt` line (`◉ memory: "<title>" (<type>, <age>)`). Hosts end a response
  with the receipts of the memories that actually shaped it — max 3, copied
  verbatim, pinned facts only when decisive, none when none were used. A
  receipt can only exist if the engine returned that memory, so receipts
  cannot be hallucinated.
- **Four new agent hosts.** Native integrations under `integrations/` for
  **OpenClaw / NVIDIA NemoClaw** (memory-slot plugin `openclaw-brain-memory`
  replacing `memory-core`, slot-neutral hook pack, ClawHub skill, NemoClaw
  egress-policy preset — all live-verified), **Hermes Agent** (full
  `MemoryProvider` plugin, shipped standalone as the `hermes-brain-memory`
  pip package per upstream policy), **GitHub Copilot CLI** (plugin with
  `sessionStart` context injection + skills; the repo is now a Copilot plugin
  marketplace via `.github/plugin/marketplace.json` — install with
  `copilot plugin install brain-memory@brain`), and **Kilo** (runtime plugin
  with chat-message injection, session tracking, and `BRAIN_AGENT` labeling).
- **Two new installer runtimes.** `brain --copilot` (global prompt at
  `~/.copilot/copilot-instructions.md`, skills in the cross-tool
  `~/.agents/skills/`) and `brain --kilo` (prompt registered in the
  `kilo.jsonc` `instructions` array via a safe strict-JSON editor; repo-local
  `AGENTS.md` shared with Codex/OpenCode).

### Fixed

- Kilo plugin derives the project label from `input.project` as well, so a
  plugin host running with cwd `/` no longer records sessions as project
  `"unknown"`.
- Hermes `cli.py` is a standalone diagnostics tool (`python3 cli.py
  status|recall`) — Hermes exposes no CLI hook to user-installed memory
  providers, so the previously documented `hermes memory recall` never
  existed.
- Every `npm publish` now runs the full test suite via `prepublishOnly` —
  the old `prerelease` script was a no-op vestige no release path invoked.

## [0.1.0-beta.31] - 2026-07-01

### Fixed

- **Recall relevance is now calibrated in absolute terms.** BM25 relevance was
  normalized per-query by the top score, so the best match for *any* query scored
  relevance 1.0 — a nonsense query's one weak term-match produced ten confident-looking
  results (top composite 0.679). Three coordinated changes fix the calibration:
  relevance is scaled by **IDF-weighted query coverage** (a memory matching one term
  of a four-term query can no longer score 1.0); explicit-query recall applies a
  **relevance floor** so zero-relevance memories can't pad the top-N on strength
  alone; and spreading-activation **sources are relevance-gated** in query mode, so a
  strong-but-irrelevant clique can't rescue itself past the floor (associates of
  genuinely relevant memories still surface — that's the feature). Context mode
  (`--context`, session-start) is exempt: topical padding is intended there. On a
  real 177-memory brain the same nonsense query now returns one result with honest
  relevance (0.213), and a 20-query retrieval probe improved from hit@1 90% /
  MRR 0.950 to **hit@1 100% / MRR 1.000** — coverage scaling also demotes
  partial-match distractors below full-coverage targets.

## [0.1.0-beta.30] - 2026-07-01

### Security

- **Connector purges plaintext working copies.** The hosted MCP connector already
  kept per-user working copies in RAM only (tmpfs, never on disk); it now also
  **wipes them proactively** — on an idle TTL, at session end, and via a dedicated
  ephemeral working path — so a decrypted brain never lingers in memory longer than
  an active session needs it. Local-only and Git/export use are unaffected. See
  [SECURITY.md](SECURITY.md).

### Added

- **`memorize` tags each memory with its origin agent.** New memories record
  `encoding_context.agent` — the detected host (`claude-code`, `gemini-cli`,
  `codex`, `opencode`), a `BRAIN_AGENT` override, or `unknown` — in both frontmatter
  and the index. This powers the Brain Cloud dashboard's "where your brain is used"
  attribution. Existing memories are unaffected; the field is additive.

### Fixed

- **`forget` now actually clears a memory from recall.** `forget` sourced its
  search index differently from `recall`, so a forgotten memory could keep surfacing
  until the index was rebuilt out-of-band; it now sources the index via the same
  TF-IDF path as `recall`, so forgetting takes effect immediately. Added CLI test
  coverage for `recall` and `forget`, and de-flaked the stress-test performance gate.

### Changed

- **Website NL/EU compliance pass.** Privacy and Terms were revised for NL/EU law —
  sub-processor list and EU data location, a cookies/browser-storage section,
  retention periods, KMS-accurate at-rest-encryption language, the Omelas controller
  identity, a VAT (EU OSS) clause, and the 14-day consumer right of withdrawal — plus
  a site-wide transparency notice (not a consent CMP; the site sets no tracking
  cookies).
- **Brand asset set.** Added `assets/brand/` — light + dark firing-neuron tiles and
  marks (SVG + PNG 64–1024), transparent marks, icon-centered LinkedIn covers
  (6336×1584, no text), and a usage README — with a dependency-free regeneration
  script. No behavior change.

## [0.1.0-beta.29] - 2026-06-26

Version marker only — no functional changes since beta.28.

## [0.1.0-beta.28] - 2026-06-26

### Fixed

- **Recall relevance after out-of-band memory changes.** `session-start` now
  rebuilds its search index when it has drifted out of sync with `index.json`
  (after a `sync pull`, `sleep`/consolidate, `forget`, or a manual edit), not
  only when the index is missing — matching `recall`'s behavior. A stale index
  silently scored every memory's relevance as 0, so newly-synced or changed
  memories were surfaced by strength/context only, never by relevance.

## [0.1.0-beta.27] - 2026-06-10

### Security

- **Hosted-service hardening (Brain Cloud + connector).** Memories synced to Brain
  Cloud are now **encrypted at rest** (AES-256-GCM, per-user key, with keys managed
  in a cloud KMS — the key never sits on the server); the connector keeps per-user
  working copies in **RAM only** (tmpfs), never on disk. CLI sessions use
  **rotating refresh tokens with automatic reuse detection** and real **logout**
  (one device or all). The connector now fails closed without an identity provider,
  runs as an unprivileged sandboxed service, safely handles untrusted brain
  bundles, and rate-limits its endpoints; OAuth account-linking requires a
  **verified** email. None of this changes local-only or Git/export use, which stay
  passphrase-encrypted and never touch the cloud. See [SECURITY.md](SECURITY.md).
- The published package now also ships `SECURITY.md` and `CHANGELOG.md`.

## [0.1.0-beta.25] - 2026-06-07

### Changed

- **Brand refresh.** Adopted the firing-neuron "activation" glyph in place of the brain emoji across the prompts, command output, CLI help text, and the README, and refreshed the icon set (`assets/`). No behavior change.

## [0.1.0-beta.24] - 2026-06-05

### Added

- **`BRAIN_DIR` environment variable** — point your brain at any folder instead of the default `~/.brain`. Set it to a folder your existing tools already sync (Google Drive, Dropbox, iCloud Drive, OneDrive, Syncthing, or a git working copy) to get cross-device sync with no account and no extra setup. A leading `~/` is expanded. Honored everywhere the brain is resolved — recall, memorize, init, and Cloud sync.

## [0.1.0-beta.23] - 2026-06-05

### Changed

- **Command surface collapsed to a six-verb core.** The everyday loop is ambient (recall + memorize), with a small manual surface and maintenance demoted to the background. Removed/merged six commands: `consolidate` and `review` are now handled by `/brain:sleep`; `unpin` is folded into `/brain:pin` (a toggle — `--off` unpins); `sunshine` (forensic erasure) is now `/brain:forget --deep`; `explore` is dropped (browse `~/.brain/` directly or use the web dashboard); and `init` is folded into install + first `/brain:sync` (which auto-creates the structure if missing). The surviving commands are `remember`, `memorize`, `status`, `pin`, `forget`, `sync`, `skills`, and `sleep`. This aligns the plugin with the forthcoming Claude connector, which exposes the same minimal tool set.

### Fixed

- **Install detection no longer depends on a specific command.** The Codex/OpenAI skills-style detector keyed off `brain-init/SKILL.md`; it now matches any `brain-*` skill directory, so detection survives command-set changes.

## [0.1.0-beta.21] - 2026-06-03

### Changed

- **Primary domain moved to `brainmemory.ai`.** The website, dashboard, and Brain Cloud API now live at `brainmemory.ai`, `app.brainmemory.ai`, and `api.brainmemory.ai`. The plugin's default sync endpoint (`DEFAULT_API_URL`) is now `https://api.brainmemory.ai`. The old `brainmemory.work` hosts remain as redirects — `api.brainmemory.work` issues a `308` to the new API, so existing installs keep syncing without changes.

## [0.1.0-beta.20] - 2026-05-31

### Fixed

- **`memorize` and `skill add` now read piped stdin portably (fixes CI on Linux & Windows).** Both CLIs read input by opening the `/dev/stdin` *path*, which works on macOS but throws `ENXIO` on Linux CI runners and doesn't exist on Windows — so the contradiction-surfacing tests failed on every non-macOS job. Switched to reading file descriptor `0` (`fs.readFileSync(0, …)`), which reads piped stdin correctly across Linux, macOS, and Windows.

### Changed

- **Project moved to the Omelas organization.** Repository transferred to `github.com/omelas-tech/brain` (old `onurkarali/brain` URLs redirect). Updated `repository`, `bugs`, and all in-repo/website GitHub references accordingly, and set `homepage` to `https://brainmemory.work/`. No code or behavior changes — metadata only. The npm package name stays `brain-memory` (unscoped); install is unchanged.

## [0.1.0-beta.19] - 2026-05-30

### Fixed

- **Installer now removes stale command files on update**, so the beta.18 `/brain:skill` → `/brain:skills` rename actually takes effect for existing users. Previously the installer only *copied* the current command set and never deleted renamed/removed files — so an upgrader's old `skill.md` lingered next to the new `skills.md`, and on case-insensitive filesystems that leftover `skill.md` (== `SKILL.md`) kept the whole `commands/brain/` directory shadowed as a single skill, hiding every `/brain:*` command. `installForRuntime` now wipes the `brain` command dir (and stale `brain-*` skill dirs for the Codex skills layout) before writing the fresh set.

## [0.1.0-beta.18] - 2026-05-30

### Fixed

- **`/brain:*` slash commands now actually register in Claude Code** (completes the beta.17 fix). On case-insensitive filesystems (default on macOS), the `skill` command file `skill.md` collides with `SKILL.md` — Claude Code's skill loader treated the entire `commands/brain/` directory as a single skill named `brain`, shadowing all 14 commands so none appeared in autocomplete. Renamed the command `skill` → `skills` (`commands/brain/skills.md`, invoked as `/brain:skills`) to remove the collision. The CLI subcommand remains `brain skill`. Updated slash-command references in `prompts/{claude,gemini,opencode}.md`, `CLAUDE.md`, and `README.md`.

## [0.1.0-beta.17] - 2026-05-29

### Fixed

- **Claude Code now registers all `/brain:*` slash commands.** The command files (`commands/brain/*.md`) shipped without YAML frontmatter; current Claude Code requires a `description` field to register a `.md` as a slash command, so all 14 commands were silently skipped (only `/brain:skill` surfaced, via the separate skills path). Added `description` + `argument-hint` frontmatter to every command file — the field Claude Code needs, and tolerated by the Gemini / Codex / OpenCode install targets too.

## [0.1.0-beta.16] - 2026-05-28

### Changed

- **Benchmark redesigned around 2025-2026 long-term-memory SOTA.** No runtime changes to the brain CLI; this release is a milestone marker for the new evaluation methodology shipped in `benchmark/` and documented at `/docs/benchmarks/`.
  - New N-arm matrix harness with cross-family LLM judge (Claude judges Gemini and vice-versa) — mitigates preference leakage (arxiv 2502.01534) and position bias (arxiv 2509.20293).
  - Six pitchable scenarios (A-F) replacing the legacy 5-scenario suite: Noisy Project Folder (LongMemEval-S retrieval-under-distractors), Three Sessions / One Decision (Pinned Tier ablation), The Contradiction Test (decay + recency), Skill Progressive Disclosure (CoALA Phase-2 L0/L1/L2 ablation), Continual Coding (SWE-Bench-CL style with real `brain memorize` between tasks), Abstention (confabulation resistance).
  - Deterministic 200-memory distractor haystack; real `brain session-start` / `brain recall` integration with Recall@k / NDCG@k scoring against oracle ID sets.
  - Tokens-per-successful-task adopted as the headline efficiency metric (Mem0/BEAM standard); write-side cost co-reported.
  - New OpenCode CLI agent adapter (default model `deepseek/deepseek-v4-pro`), with `--opencode-model` override for cheaper DeepSeek variants.
  - Codex CLI dropped from the default benchmark suite (no token reporting); remains a fully supported brain install target.
  - Legacy scenarios 1-5 stay on disk for reproducing historical reports; invoke explicitly via `--scenario scenario-N-…`.

## [0.1.0-beta.15] - 2026-05-27

### Changed

- **BREAKING: unified CLI surface** — the five separate binaries (`brain-memory`, `brain-recall`, `brain-reinforce`, `brain-cloud`, `brain-memorize`) are replaced by a single `brain` dispatcher with subcommands: `brain recall`, `brain memorize`, `brain reinforce`, `brain cloud <…>`, and `brain install|update|uninstall` (bare `brain` runs the installer). New features ship as subcommands rather than new top-level binaries. Re-run the installer/update to refresh prompts; agents now invoke `brain <command>`. (`bin/brain.js`)

### Added

- `brain --help` / `brain --version` on the unified dispatcher
- **CoALA Phase 0 — budget-aware working memory.** New `brain session-start` aggregator returns a single deterministic, token-budget-bounded startup payload (`memory_count`, `pinned`, `skills_index`, `context_recall`, `due_for_review`, `low_confidence_alerts`, `budget`); `~/.brain/config.json` holds the working-memory budget (created lazily with safe defaults); each new memory records a `token_estimate`. Session-start prompts/hook now make one `brain session-start` call instead of hand-rolled recall + review + low-confidence checks.
- **CoALA Phase 3 — procedural crystallization.** New `/brain:sleep` phase (4b) clusters repeated procedural/experience memories and proposes distilling a recurring task-solving procedure into a `SKILL.md` (user-confirmed, never silent) — learned skills, not just hand-authored ones.
- **CoALA Phase 4 — host skill export.** `brain skill export <name> [--target claude|gemini]` emits a native `.claude/skills/<name>/SKILL.md` (or `.gemini/...`) so distilled skills become directly executable by the host. The new state files (`config.json`, `pinned.json`, `skills-index.json`, `_skills/`) sync automatically via the existing whole-directory git/export-import engines.
- **Tier B §10.1 — obsolescence / context-shift detection.** `/brain:sleep` Prune phase flags memory clusters whose project/role has been absent from recent sessions (`contexts.json`) as reversible archive candidates — catching abrupt relevance loss that decay misses. Never flags pinned memories.
- **Tier B §10.2 — contradiction surfacing.** `brain memorize` now reports `potential_conflicts` when a new memory heavily overlaps a pinned/stable memory; `/brain:memorize` guidance has the agent adjudicate (supersede / keep-both-scoped / reject) instead of silently keeping both.
- **Tier B §10.4 — primacy/recency ordering.** `brain session-start` orders recalled memories so the highest-ranked land at the edges of the payload, mitigating "lost in the middle."
- **CoALA Phase 2 — procedural skills layer.** Skills are stored as `~/.brain/_skills/<name>/SKILL.md` and served via three-level progressive disclosure (L0 session-start advertises name + description only; L1 reads the full skill on a matching task; L2 loads resources at execution). `brain skill list|show <name>|use <name> [--failed]|add|remove <name>` and `/brain:skill`. Procedural strength rises on successful `use` and falls on `--failed`; a skill that fails too often demotes itself out of the advertised L0 index (Tier B §10.3). `~/.brain/skills-index.json` holds the L0 list; session-start injects skill summaries budget-capped by `skills_index_budget_tokens`.
- **CoALA Phase 1 — pinned semantic tier + stable flag.** `brain pin <id> [--scope global|project:<name>] [--priority N]` / `brain unpin <id>` and the `/brain:pin` `/brain:unpin` commands. Pinned memories are injected at every session start regardless of recall score and are decay-exempt; `stable: true` exempts a memory from decay without forcing it to always load. `pinned`/`stable` memories are skipped by sleep-cycle homeostasis and pruning. `~/.brain/pinned.json` manifest; `/brain:memorize` now proposes pinning durable conventions. Fixes the long-standing hole where a stored preference (e.g. "always use tabs") only applied if recall happened to surface it.

## [0.1.0-beta.14] - 2026-04-25

### Added

- **OpenCode support** — `brain --opencode` installs Brain Memory for the OpenCode agent (`prompts/opencode.md`), bringing the supported runtimes to Claude Code, Gemini CLI, OpenAI Codex CLI, and OpenCode.

### Fixed

- **Graceful handling of corrupt brain state files** — CLI tools now emit a clear, actionable error (naming the offending JSON and suggesting a sync/backup restore) instead of crashing when `index.json`, `associations.json`, or the search index is malformed.

### Changed

- **Install docs recommend `npm install -g` over `npx`** — `npx` discards the temporary install, so the `brain` CLI never lands in `PATH` and agents fall back to less reliable manual file operations.

## [0.1.0-beta.13] - 2026-04-05

### Added

- **`brain-memorize` CLI** — single-command memory storage that handles all plumbing (ID generation, strength/decay computation, directory creation, file writing, index updates, association edges, search index) in one call
- `--sync` flag for `/brain:memorize` — auto-pushes to cloud/git after storing, eliminating the separate `/brain:sync push` step
- `--confirm` flag for `/brain:memorize` — opt-in confirmation (was previously the default)
- Install check for `brain-cloud` CLI in `/brain:sync cloud push` — shows install instructions if missing

### Changed

- **`/brain:memorize` is now non-interactive by default** — stores immediately and shows results after, instead of asking "Store these memories?" before writing. The user said "memorize" — they want it stored.
- **`/brain:sync push` and `cloud push` are now non-interactive** — execute immediately without confirmation, matching `git push` behavior. Pull/import still confirm before overwriting.
- **Memorize prompt reduced ~60%** — AI classifies memories and pipes JSON to `brain-memorize` CLI instead of manually writing files. One bash call instead of 6-8 tool calls.
- **Session start behavior made lightweight** — recall engine skips if project has no matching memories, output condensed to single status line, removed heavy mandatory phrasing

## [0.1.0-beta.12] - 2026-04-02

### Added

- **Brain Cloud sync** — push/pull `~/.brain/` to Brain Cloud (`api.brainmemory.work`) via new cloud subcommands
- `brain-cloud` CLI (`bin/cloud-sync.js`) — device code auth, push, pull, status, logout
- `src/cloud-sync.js` — zero-dependency cloud sync engine using Node.js built-in `https` module
- Device code OAuth flow for CLI authentication (`/brain:sync cloud login`)
- Tar.gz archive-based sync protocol for efficient uploads/downloads
- Token management with automatic refresh
- Cloud subcommands in `/brain:sync`: `cloud login`, `cloud push`, `cloud pull`, `cloud status`, `cloud logout`

## [0.1.0-beta.11] - 2026-03-22

### Added

- **Ambient Session Tracking** — agent maintains a running mental log of decisions, learnings, insights, experiences, and goals as they happen throughout the session, so nothing is lost by session end
- **Periodic Memory Checkpoint** — every ~10 substantive interactions, the agent appends a one-liner nudge to its next response, never interrupting flow
- `notable_unsaved` field in session context — preserves what happened even when the user doesn't memorize, so future sessions can reference it
- `update` subcommand — auto-detects existing installations and refreshes commands + prompt sections (`brain-memory update`)
- `uninstall` subcommand — removes commands and prompt sections, preserves `.brain/` by default (`brain-memory uninstall`)
- `detectInstallations()`, `removePromptSection()`, `removeCommands()`, `uninstallForRuntime()` in `src/installer.js`
- Subcommand routing in `bin/install.js` with `parseArgs()`, `runUpdate()`, `runUninstall()`
- 20 new tests covering detection, removal, and round-trip install/uninstall
- Git-based sync — push/pull `.brain/` to any private Git remote (GitHub, GitLab, Codeberg, self-hosted) via `/brain:sync setup/push/pull`
- Export/Import — single-file encrypted backup for portable transfers via `/brain:sync export` and `/brain:sync import`
- `src/crypto.js` — standalone AES-256-GCM crypto module extracted from the old sync code
- `src/git-sync.js` — Git sync engine using `child_process.execFileSync`
- `src/export-import.js` — single-file export/import with encryption and merge mode
- 74 new tests: installer unit tests (`test/install.test.js`) and prompt content validation + integration tests (`test/prompts.test.js`)
- Deterministic recall engine with TF-IDF scoring (`bin/recall.js`, `bin/reinforce.js`)
- Benchmark suite with automated multi-agent evaluation
- Website with full documentation site at brainmemory.work

### Changed

- **Session End Behavior** — context save to `contexts.json` is now the first action (was an afterthought), saves unconditionally even for trivial sessions, and proactively detects session endings without waiting for explicit signals
- **`/brain:memorize` command** — restructured prompt for efficiency: batches all file writes into a single parallel call, skips reads when state is already in context, presents proposed memories for user confirmation before writing, targets 3-4 tool call rounds total (was 6+)
- `/brain:sync` now uses Git remotes instead of OAuth cloud providers — no more registering OAuth apps
- Replaced cloud sync dashboard in `/brain:status` with git sync status (remote URL, ahead/behind counts)
- Extracted installer logic from `bin/install.js` into `src/installer.js` for testability — `bin/install.js` is now a thin CLI wrapper
- Hook files (`hooks/session-start.md`, `hooks/session-end.md`) now have reference notes clarifying that behavior is delivered through prompt injection, not native hook events
- Removed dead `settingsFile` config from runtime definitions — it was never used
- Removed `hooks/` from npm package since they are internal reference docs, not user-facing files
- Website redesigned with clean light theme and updated icon

### Removed

- Cloud sync module (`src/sync/`) — OAuth2, Dropbox, Google Drive, and OneDrive providers
- OAuth token storage (`credentials.enc`) and three-way diff sync state (`sync-state.json`)

### Fixed

- Git sync repo isolation — the `git()` helper in `src/git-sync.js` only used `cwd` to scope commands; if `.brain/.sync/repo/.git` didn't exist yet (first push or failed init), git would walk up the directory tree and commit brain files to the parent project repo. Now uses `GIT_DIR` + `GIT_WORK_TREE` env vars to fully isolate the sync repo.
- Session lifecycle was dead code — session-start/end hook instructions were defined in `hooks/` but never installed or referenced anywhere. The prompt injected into CLAUDE.md/GEMINI.md/AGENTS.md only had a weak one-liner about memorization. Now all three prompt files contain full "Session Start Behavior" and "Session End Behavior" sections with automatic brain context loading, review queue alerts, and end-of-session memorization suggestions.
- `release:beta` npm script now automatically updates the `latest` dist-tag after publishing
- Accurate model names in benchmark results

## [0.1.0-beta.4] - 2026-03-03

### Added

- `/brain:sync` command — cloud sync for pushing/pulling memories to Dropbox, Google Drive, or OneDrive
- Cloud sync module (`src/sync/`) with OAuth2 PKCE + Device Code Flow, AES-256-GCM encryption, three-way diff algorithm, and provider-specific implementations (Dropbox API v2, Google Drive API v3, Microsoft Graph API)
- Zero new dependencies — uses Node.js 18+ built-in `fetch`, `crypto`, `http`

### Changed

- Removed all v1 migration code and references — no v1 users exist
- Updated documentation to reflect 11 slash commands and cloud sync

## [0.1.0-beta.3] - 2026-02-28

### Added

- `/brain:sunshine` command — deep forensic memory erasure that traces and removes all references across the `.brain/` tree (related arrays, content mentions, association edges, context sessions, review queue, archive index, crystallization comments)
- `removeEdgesForMemory()` utility in index-manager for removing all association edges involving a memory
- `removeFromReviewQueue()` utility in index-manager for removing a memory from the review queue
- `_erased.json` audit log schema for tracking erasures without preserving erased content
- 16 new tests for erasure utilities
- npm release scripts (`release:beta`, `release:patch`, `release:minor`, `release:major`)

### Fixed

- Windows CI compatibility: explicit test file listing, bash shell for glob expansion, `path.join` in tests
- Relaxed stress test thresholds for CI runners (5x multiplier)

## [0.1.0-beta.1] - 2026-02-22

### Added

- 375x faster `rankMemories` via batch spreading activation

### Fixed

- Clamped recency bonus and optimized spreading activation loop
- Normalized `package.json` bin and repository fields for npm

## [0.1.0] - 2026-02-15

Initial beta release.

### Added

- 9 slash commands: `init`, `memorize`, `remember`, `review`, `explore`, `consolidate`, `forget`, `sleep`, `status`
- Neuroscience-inspired scoring with Ebbinghaus exponential decay
- Associative memory network with spreading activation (BFS, 2-hop, 50% decay per hop)
- Hebbian learning for co-retrieved memories
- Context-dependent recall scoring (project, topic Jaccard, task type matching)
- Spaced reinforcement with logarithmic spacing multiplier and diminishing returns
- 3 cognitive memory types: episodic, semantic, procedural (each with distinct decay behavior)
- Salience-based protection preventing auto-pruning of important memories
- Confidence tracking with contradiction detection
- 9-phase sleep cycle: replay, synaptic homeostasis, knowledge propagation, semantic crystallization, reorganize, consolidate, prune, REM dreaming, expertise detection
- SM-2 spaced repetition review scheduler
- Memory consolidation with salience anchoring
- Archive system with recoverable memories
- Multi-factor recall scoring formula (relevance, strength, recency, spreading, context, salience)
- Multi-runtime installer: Claude Code, Gemini CLI, OpenAI Codex CLI
- Interactive and non-interactive installation modes
- Session lifecycle hook definitions (session-start, session-end)
- 114 tests covering scorer, index-manager, and end-to-end lifecycle
- Zero external dependencies
