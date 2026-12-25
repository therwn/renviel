# Chat transcript, cards and suggestion agents

Moved verbatim from `AGENTS.md` (Key concepts) on 2026-11-26; the index is in `AGENTS.md`.

- **One voice and Duo** (owner, 2026-12-02). Replaces the cast of 19 described
  in the next bullets (kept as history). `lib/agents.ts` keeps the faces
  (`SHAPES`, `Face`), the kinds of suggestion (`SuggestTopic`: context,
  reminders, checks, brief, notes, automations, handoff, usage, security, second;
  `OPTIONAL_TOPICS`: context, reminders, checks and, since 2026-12-09, brief
  (attention.md "Daily brief") and notes (agent-tools.md **Memory**)) and `DUO`; no `AGENTS`,
  `agentFor`, `pickAgent`. `components/Suggestion.tsx`: `SuggestionCard
  topic=…` — an optional suggestion or something brought to the person
  (compact offer, recap, check chip, a task an agent proposed, a message from
  another session) is spoken by the PERSON'S OWN AVATAR (its face, name, a
  neutral chip with the kind, a hint of its hue); a guard (usage limit,
  permission, folder trust) is a plain card with an icon tile (`PLAIN`),
  no face, no tint; `YourFace` / `YourVoiceLine` for the compact offer and
  the check chip. Duo (`DUO`) keeps its face for second opinions. Scheduled
  tasks wear a neutral `TaskMark` (calendar tile, a ring while running, a red
  dot on failure); the empty page shows the person's face. Memory
  (`lib/agent-memory.ts`) is per KIND, not per character (old records move
  from the character's name to its kind once; hours dropped): the "not now"
  back-off, "Don't suggest this again" (`never`), one switch for every
  optional kind (`renviel-suggestions`, `mayOffer`), and the compact line.
  Settings → Avatars → Suggestions (`SuggestionsSection`): "Let Lio suggest",
  then each optional kind with what was learned, its own switch and Forget.
  The person's avatar learns nothing any more (`NUDGE_MS` 5 min, the old
  `renviel-my-avatar-memory` is dropped on start). The site's demo limit card
  is plain too (`.a-says.a-plain`, `site/agent.ts` keeps only `rng`).
- **Suggestion agents** (2026-10-18, replaced 2026-12-02 by the bullet above; `lib/agents.ts` pure + tested,
  `AgentAvatar.tsx`, `.agent-av` in styles.css). When the app
  suggests something, one of 19 characters presents it ("Nova öneriyor"):
  Nova, Lumi, Atlas, Echo, Pixel, Orbit, Vega, Juno, Rio, Sol, Mira, Tero, Ada,
  Zuzu, Pita, Bora, Ela, Koru and Duo (second opinions). **Faces since
  2026-11-26** (owner approved the draft after three rounds:
  dot faces, then pixel pets, both rejected): a flat shape and two eyes, no
  gradient, shadow, glow, mouth or accessory. Eight shapes from the mark's
  geometry (`SHAPES`: circle, squircle, capsule, the mark's own hexagon,
  diamond, pebble, drop, cloud; one corner radius), each character's shape and
  hue from the approved table (`CAST`; Koru grey, `sat` 0). Six states (`AgentState`): idle (breathes, looks around,
  perks up), think (tilts, thought dots in a row to its right), work (hops,
  eyes squeeze on landing), wait (two hops with a sway, the orange dot on its
  own edge pings), done (spin jump with sparks, then bobs), error (shivers,
  slumps, sighs, red dot). Every state loops; two layers (`.agent-move` over
  `.agent-breath`) plus the eyes; transform and opacity only. **Every moving
  part is an HTML layer since 2026-12-09** (lean, move, breath, gaze, eyes,
  the state dot, thought dots, sparks: `<span>`s around pieces of SVG, each
  the size of the SVG group's fill-box from `lib/path-box.ts`, corners on
  whole px): a transform on an SVG group is repainted on the main thread every
  frame (WKWebView harness: the rail's face ~3 % of a core in WebContent plus
  ~2 % in the GPU process, asleep too), on an HTML element it is composited
  (0.0 % plus 0.0 % in those two processes; the window server still moves
  the layers, a little). Snapshots match the SVG to the device pixel, except that
  WebKit's SVG path dropped the percentage jump in "done" (mismatched
  transform lists), which the layers now play as written. Paused off
  screen and while the window is hidden (`useStill`: IntersectionObserver,
  `visibilitychange`, `[data-still]`), none with reduced motion; 16 px and
  under keep breath and blink only. Where the states go: Duo thinks while the
  second opinion runs and plays "done" if it finished in front of the person;
  the compact offer and the folder-trust card wait (`AgentSays state`). The
  site's Sol (`site/agent.ts`) is a copy, waiting, checked against the app in
  `site.test.ts`. Each looks after a topic (`SuggestTopic`; its line `agents.role.<topic>`,
  shown on hover): features, tips, folders, reminders, interface, automations,
  models, errors, checks, usage, context, git, review, security, terminal,
  handoff, workflows, settings — and a suggestion is presented by its topic's
  agent every time (`agentFor`, `useSuggestAgent(topic)`; the same one may come
  again and again). Only a suggestion without a topic gets one at random
  (`pickAgent`, never twice in a row). Where: the compact offer (Mira, context),
  the usage-limit card (Sol, usage), the "Set up a check" chip (Rio, checks; a
  14px face, the name in its tooltip), Cursor's permission card (Zuzu,
  security) and every second opinion (Duo: "Duo ikinci görüşünü getirdi", the
  face thinking while it runs). (The tinted card, the 40px face and the name in
  its colour went on 2026-12-22: see **Quiet cards**.)
  Approval cards: a neutral card, the question
  ("Allow this command to run?") with a monospace line under it
  ("Terminal command" / "File changes" / the tool's name), the agent's reason as the
  description, what runs or changes ALWAYS shown in an inset box, only the
  folder behind "View details", a footer of pills (Allow once / Always allow in
  this session / Deny). The browser mock draws the macOS traffic lights where
  `traffic_lights` puts them, so the top bar's reserved space reads right. They are the app's voice only — no model or account is
  behind them, and nothing about a suggestion depends on who presents it.
  **They see the cursor since 2026-11-27** (owner, approved draft:
  a 100px field; `lib/agent-gaze.ts` pure +
  tested): an idle (or "done") face over 16px has a field of view
  (`gazeField`: 100px at 56px, smaller for a small face). A cursor inside it
  is followed by the eyes (≤ 1.8 / 1.3 units in the 24-unit box, turned into
  px for the eyes' HTML layer) and a lean (≤ 5°); a sleeping face wakes
  (`data-waking`: two blinks, a hop); on the face it is glad (^ ^); a click is
  a boop (no handler of its own: the card's click still works). Left alone:
  awake at 4 s, drowsy at 8 s (eyes half shut), asleep at 14 s (closed lids,
  slow breath, a small z z on faces ≥ 28px); a still cursor in the field
  keeps it awake. One window pointermove listener for every face
  (`watchPointer`), measured only on frames the pointer moved, none while a
  face is off screen or the window hidden (`useStill`), no touch. Reduced
  motion: it wakes and sleeps, the eyes don't travel. `watch={false}` opts a
  face out. `agent-gaze.test.ts`.
- **Sources** (`Sources {id, items}`, `ToolMeta.sources`, `lib/sources.ts`,
  `TurnSources.tsx`): claude 2.1.289's WebSearch line carries the pages in
  `tool_use_result.results[].content[] {title, url}` (probed with
  fake-anthropic answering the CLI's own search request with
  `web_search_tool_result` blocks); with Codex's live search the opened
  pages (`web_open` rows) count too. One closed "Sources N" line under the
  answer (`TurnSources`, a `Disclosure` from `AgentCard.tsx`: grid-row height
  transition, `visibility` hidden while closed, so it leaves the tab order),
  opening to a numbered row per page — title, host, no favicons: fetching
  one would tell each site the app read it; http(s) only, 12 at most; a
  click opens the in-app browser, ⌘/Ctrl-click outside. The
  answer's own citations come first: claude 2.1.289 drops `citations` from
  the whole assistant message it prints, but with `--include-partial-messages`
  (always on) the API's `citations_delta` reaches the stream (probed with
  `FAKE_CITE=<url>` on fake-anthropic) → `Sources {id: ""}` →
  `TurnMeta.sources`. Ready for any model that cites; today's Claude Code
  answers rarely do (its WebSearch is a client tool). No inline markers in
  the text (a citation's `cited_text` isn't tied to a position we keep).
  Image generation for any agent: see "Pictures for agents". Mock: `search the web`.
- **Thinking, citation chips, deploy cards** (2026-10-26; `ReasoningDisclosure.tsx`,
  `lib/citations.ts`, `lib/deploy.ts` + `DeployCard.tsx`, `locales/chat-blocks.ts`,
  `src/chat-blocks.test.ts`). The thinking a run of steps OPENS with is its own
  line (`StageRun`) while nothing followed it ("Thinking…": shimmer, open, the
  tail in view), when nothing else was done ("Thought for 8s", first row's ts
  to the next row's; plain "Thought" when unknown) and in the "Thinking" view;
  else it is the first row inside the steps line, with its first words. An answer's "[n]" becomes a chip
  naming the site of the turn's source n (`answerSources`: the turn's own
  `turnSources`, so citations, WebSearch results and opened pages count),
  built with DOM calls after the sanitized html (never in code, links or past
  the sources; `[^n]` and `[n](url)` stay text); while it streams the marks
  are plain. A deploy the agent ran is a card under the turn (and live under
  its steps): the hosts' own commands (`wrangler deploy|pages deploy`,
  `vercel`, `netlify deploy`, `fly deploy`, `firebase deploy`, `railway up`)
  or a project's `npm run deploy` whose output names a host's address; the
  address from a labelled line ("Production:", "Website URL:"…), else the
  host's own domain, never a dashboard; running → live / failed (its last
  two lines) / "no result" when the CLI reported no outcome. Read from the
  row only: nothing is fetched. The browser mock's `?demo` opens with
  "Sohbet öğeleri vitrini" (`dev/mock-showcase.ts`): every chat row in one
  transcript, and "vitrin" / "showcase" in a message streams them live with
  an approval card before the deploy. Not verified: a real CLI's deploy
  output beyond the shapes above, the Tauri window.
- **Agent activity** (2026-10-27, owner).
  Motion classes in styles.css (`.check-draw`, `.stagger-in` with `--i`,
  `.roll-in`, `.live-ring`, `.imggen-glow`), all still under reduced motion.
  Tool rows: the running title shimmers, a finished call's check draws once,
  a failure is `CircleAlert`; the opened row's input has an "Input" label and
  a copy button. **A finished turn's steps are one line** (owner, 2026-12-22;
  `StageGroup`, `lib/steps-line.ts`, `src/steps-line.test.ts`): "Worked for
  1m 8s", only that, from the turn's own `duration_ms` (`workedMs`; a run split
  by a message or an answer is timed from the rows; "N steps" when unknown and
  for a stopped turn, whose footer has the time), and beside it "1 step failed"
  when a call really failed (`stepFailed`: a search that found nothing or a
  diff that found a difference exits 1 and isn't one; quoted `|`, a shell
  around it and a code written over the output are read). Its text starts at the
  answer's text (`ml-10`), 18 px under the request: the request's own actions
  (right) and the line (left) share a band (`close`, not in a pane where they
  would meet: `@max-md`, `@max-lg` beside a failure or a name). Rows are keyed
  by session, so one opened here isn't open in the next session. No
  icon stack, step count or last command; opened: thinking and steps in order,
  rows stagger in. While the turn runs it counts: "3 steps". The working
  line is a plain status row (owner, 2026-10-27: the pill with a 14px
  provider logo in a spinning ring looked cheap): Renviel's own animated
  dot-matrix mark in the avatars' column, the step shimmering and rolling in,
  time and tokens muted. The plan card: "Plan · N steps", "done / total", a
  thin line, rings per state (`PlanMark`: empty, spinning arc, a disc with a
  drawn check, dashed while blocked), the active step shimmering. Sources:
  site marks from the host's first letter (no favicon fetch). A running
  `image_generate` shows `ImageGenCard` (a canvas of the picture's shape with
  a drifting glow, "Making the picture…", the prompt, the resolution), also
  under folded steps. Compare panes: a letter (A–D), "Finished first"
  (`firstFinished`: two or more done, the earliest last reply), the status
  shimmering, and time / tokens / cost as a three-column footer. Mock: "make a
  picture" in a message. Not verified: the Compare page on screen, the Tauri
  window.
- **Quoting an answer** (owner, 2026-12-22; `lib/quotes.ts` pure + tested,
  `Quotes.tsx`, strings `locales/answers.ts`). Text selected in a STORED
  answer (its body carries `data-answer`; not a request, not the streaming
  one, not two messages at once) shows two buttons over it: Quote (⌘L) and Ask
  on the side (⌘;, only where the account answers side questions). No Copy:
  ⌘C does that. The bar appears when the pointer is up or the keyboard moves
  the selection, follows it on scroll, and Esc puts it away without stopping
  the turn; it waits while a menu or dialog is open, whose Esc it is
  (`useFloatingOpen`). `quoteText` reads the selection's own nodes back to markdown: code
  keeps its backticks, a part of a code block its fence, a citation chip its
  number; controls and line numbers stay out; 4000 characters at most. Quotes
  are part of the draft (`drafts.ts Draft.quotes`: saved, moved to a session
  window, kept while an old message is edited) and stand above the message
  box, eight at most (a ninth is refused with a toast, none is dropped); from
  the second on each has a note line, and the newest is scrolled into sight. A click goes to
  the quote's place (`findSpan` over the body's text nodes, blanks aside;
  `::highlight(chat-quote)` marks it for 1.8 s); with its answer gone (a
  rewind) it says so. `withQuotes` puts them in front of the message as `> `
  lines, each note under its quote, a `/command` first; a quote with neither
  text nor a note isn't sent. The rail, the turn history and the queue name a request
  by the person's words, not the quoted ones (`ownWords`); a `/btw` with quotes
  shows them as a quote in the side panel (`splitQuotes`). ⌘L is one of the
  chat's fixed keys (`keybindings.ts APP_KEYS`): a shortcut someone had moved
  onto it goes back to its default. Not verified: the Tauri window (WKWebView
  has the Highlight API from Safari 17.2; without it the click only scrolls).
- **One row under an answer** (owner, 2026-12-22): its actions (copy,
  regenerate, second opinion, show as a visual, fork, pin) and the turn's
  details share one row without boxes (`AnswerFoot` → `TurnFooter actions`),
  still on hover or focus only; a message without a turn keeps its actions in
  the bubble. The model reads as people say it (`models.ts modelName`: "Opus
  5.6 · High"), its id and level as sent are on hover; a level nobody chose
  isn't named. **A stopped turn says so**: `TurnMeta.stopped` (not for a turn
  that ended at its usage limit), "Stopped · 7s" always in sight, on a bare
  `system/turn` row when it was stopped before a word; the wording is neutral
  because runners, workflows and goal loops stop turns too. A step that runs is
  said as it happens ("Running the tests", `tool-label.ts runningT`: a
  wording's `.now` twin), a finished one as done. The CLI's session id is no
  longer written into the chat.
- **The last turn's result** (`TurnResult.tsx`, `lib/turn-result.ts`; owner,
  2026-12-22): a turn that changed files leaves a card under the LATEST answer,
  always in sight: files and +/−, the check as a `StatusBadge` (`useTurnCheck`'s
  `badge`; its set-up offer stays on the hover row), Review (`onReviewTurn`: this
  turn's scope on "All diffs"; the main window only) and Commit…. It opens to the
  files, a pull or merge request (named by the host, none without one) and Undo.
  Commit and the request only write a sentence into the message box, once
  (`addToDraft` with `once`, off while an old message is edited there): the
  person sends it. A failed check is two words here, its code is in the panel. One `git_status` read per latest turn and
  git write decides them: Commit only while one of the turn's own files is
  uncommitted. While a turn runs, and on older answers, the files are on the
  hover row as before. An undone turn's card says so and offers nothing.
- **Quieter chat** (2026-10-27, owner): a turn's footer line (model, time,
  tokens, files, undo) shows only while its message row is hovered or has
  keyboard focus (`group/row` on the row, kept shown while its file list or
  check panel is open); while a turn runs the steps line no longer repeats the
  current step (the status pill says it); the composer's focus is a neutral
  border + faint halo in the theme's ink (`ui/input-group.tsx`, every input
  group), never the accent ring; the composer's Usage button is gone. A
  picked browser element goes in as an attachment (`pickFileName`, e.g.
  `button-dinle-3-42.md`, saved with `save_attachment`) instead of a page of
  text in the message box; chips hide save_attachment's 12-hex prefix
  (`attachmentLabel`). **The tray popover's glass** (`tray_appearance`): the
  macOS popover material follows the WINDOW's appearance, the system's unless
  set, so a light Renviel under a dark system drew its content over dark
  glass (a grey veil); TrayUsage reports the shown theme on every change of
  `<html class>` and Rust sets the window's theme (tray window only). Not
  verified: the real popover after the change. **The notch island's closed
  height** is the notch's own (the 3 pt `SETUP_ROOM` below it touched a
  full-screen app's top; the hover target is the notch's height too).
- **One card system** (2026-10-18, owner: cards looked longer than their
  content and each type looked different; `AgentCard.tsx`): every card in the
  transcript takes `CARD_W` — it starts where an agent's text starts (`ml-10`,
  past the avatar), is as wide as its content (`w-fit`), at least 20rem and at
  most 42rem or the column — and `CARD_SURFACE` (rounded-2xl, border,
  `bg-card`, a hairline shadow). Request / outcome cards (approval, question,
  error) share `CardHeader` (round icon tile, semibold title, mono
  line, description, `StatusBadge` + `CardCount` "1/3" at the right) in
  `CARD_HEAD`,
  `CARD_INSET` (what runs / changes / failed, always shown) and `CARD_FOOT` with
  `PILL.primary | soft | quiet` buttons. A card's edge is 16px on every side
  (owner, 2026-10-25: "Allow once" sat 16px from the left and 10px from the
  bottom): `CARD_HEAD` = 16px on top, `CARD_FOOT` `p-4`, `AgentSays` the same; the question card lost its sky tint
  (selection in `--ring`). The app's suggestions are `AgentSays` (same width;
  badges are `StatusBadge`): the usage limit (Sol), Cursor's permission card and
  — new — the folder-trust card (both Zuzu, security). Progress panels (plan,
  subagents, background tasks) are `PANEL` and a second opinion `ANSWER_W`, all
  on the same left edge. The compact offer above the composer uses the same
  pills. Checked in the browser mock at 1280px: every card's left edge equals
  the agent text's, the approval card 523px and the error card 485px wide for
  their content, the suggestions at 42rem. Not checked: the folder-trust card
  on screen (its render is unit-tested), the light theme.
- **Quiet cards** (2026-12-22: less colour, the app's own
  design language; draft A of three). Every card, dialog and toast sits on a
  neutral surface: no tinted fill, stroke, gradient or icon tile. The colour
  is only in (1) `StatusBadge`'s 6px dot — amber waits for the person, red
  failed, green done, neutral otherwise; a spinner while busy — beside a word
  in `--muted-foreground`; (2) the two faces, 22px, Lio on `SuggestionCard` and
  Duo on a second opinion, their names in the text colour (`.agent-text`,
  `faceText` and `faceColor` are gone); (3) an error toast's icon. The amber
  dot is `--warn-dot`: on the light theme `--warn` is dark enough for text and
  read brown, next to the red (the sidebar's "waits for you" dots use it too).
  Every icon tile is `CARD_TILE` (28px round). What a permission or a folder
  card says is its headline (`SuggestionCard title`), "Approval required" its
  status. A primary button that can't be pressed yet is the soft fill with
  muted words (`PILL.primary`, `Button`'s default), not a half-lit slab; both
  are one white in the dark theme (`--primary` = `--foreground`). The transcript's usage-limit line is muted, an error's text
  is in the text colour. **Dialogs**: 16px corners, every `Button` in one a
  pill, `DialogFooter` sets the cards' button size (32px, label size) whatever
  `size` a button names; Cancel is `variant="secondary"`. A warning or an
  error said in a dialog or a form is `NoteLine` (the icon carries the tone,
  the words the text colour); a chosen option is a `--ring` stroke on
  `bg-accent/40`, never a blue fill. The pages say a status the same way (a scheduled run
  through `RUN_TONE`, a workflow, an issue's check, a branch folder, a side of
  a comparison, a signed-in provider). `quiet-cards.test.ts` keeps all of it.
- **Agent cards and the message rail** (2026-10-10; `AgentCard.tsx`,
  `MessageRail.tsx`, `lib/message-rail.ts`). `ApprovalCard` and
  `QuestionCard` share a header (icon tile, title, status pill: "Approval
  required" / "Input required", a spinner and "Sending…" while the answer
  goes) and a bordered footer. What an Allow runs or changes (the command and
  its exact line, the file names and diff, the unseen-characters warning, the
  MCP-scope sentence, a file card's "root" line) is NEVER behind a toggle;
  only context sits behind "View details": the folder a command runs in and
  the agent's stated reason. Esc = Deny / Skip, focus rules and
  `showInvisible` are as before; the exact line keeps its line breaks
  (`whitespace-pre-wrap`: a newline separates commands, drawn as a space two
  commands would read as one; `approval-card.test.ts`). **Esc in the message box answers the card that
  waits** (2026-12-22, `useCardEsc`: the caret stays there after a send, and
  Esc stopped the whole turn while the card said "Esc to deny"); with no card
  it stops the turn, and a held key does neither twice. The line under a
  command is only what runs, shown when it differs from the command; Claude's
  own description of it is the card's reason. A question card with several questions
  shows one at a time (Back / Next, a dot each; Next needs the current one
  answered, Send needs all); answers are kept across steps. **Message
  rail**: ticks at the pane's LEFT edge (8px from the sidebar, 2026-10-10: not
  beside the column, too near the middle), vertically centred (the right
  edge holds the Beta handle and the scrollbar), one per
  request (user rows), drawn when the transcript overflows and holds ≥ 2
  requests; as many as fit 70% of the pane, at most 24rem
  (`railFit`: `RAIL_MAX` 16 ticks of `RAIL_PITCH`, measured with a ResizeObserver,
  never fewer than two) around the one in view, the longest tick
  is the one in view and they taper (`tickWidth`); hover / keyboard focus shows the
  request and the start of its answer to the rail's right (plain text,
  `railPreview`) and the tick grows (its width is a CSS variable so the hover
  rule can win); a click = `jumpTo`, the last tick = back to the live edge,
  and the clicked tick STAYS the active one (`railPin`) until the person moves
  the transcript themselves (wheel, swipe, a scroll key, the scrollbar), since
  where the scroll rests says nothing about which request they chose.
  It stays at the pane's edge whatever the column's width; where the column
  fills the pane it sits inside the content's own padding, so no message
  is covered.
  Since 2026-11-30 (owner: the ticks sat too far apart, and in a narrow chat
  the rail ran into the messages): a 12px pitch (`RAIL_PITCH`; each tick's
  ::after still makes a 24px-tall hit area), and no rail under the column's
  own width (`@max-4xl/chat:hidden`), where the column fills the pane.
  Since 2026-12-25 (still too far apart, and 4px over the messages where the
  column fills the pane): an 8px pitch, ticks 12px at most, each row taking only
  its own clicks (the overlapping areas gave a row's lower half to the next
  tick), and from 4xl on the column and the composer have `px-8` with a max
  width 1.5rem over `--chat-max`, so a tick ends 12px before the messages and a
  wide pane's text keeps its width.
  **Chat width**: the transcript's content and the composer's footer are a
  centred column, `max-w-4xl` (56rem; 48rem read as cramped, owner
  2026-10-10), the same padding
  each so they line up; the scroll viewport stays full width (its scrollbar
  at the window's edge) and the rail stays at the pane's edge. The follow-the-end rule changed with it: a wheel up, a swipe
  down or ↑ / PgUp / Home RELEASES following at once (`releasedRef`), which
  only a return to the very end (≤ 4px) or a scroll down while within 80px
  re-engages; before, a nudge under 80px was undone by the next streamed
  line. The "Jump to latest" pill stays. Verified: 8 vitest (`message-rail`),
  the browser mock (closed sources and their list, the approval card with its
  details, a two-question card stepping); **not verified**: the light theme,
  WKWebView / WebView2, the rail beside the Beta handle on a short window,
  touch scrolling, Windows.
- **Chat transcript**: `renderItems` builds day separators, `StageGroup`s
  (a turn's tool/thinking rows, ALWAYS collapsed to one line, see **Agent
  activity** — a click lists them; plan rows inside a run are held and shown after the
  group; the running turn's steps are one live group too, `liveSteps`,
  text and plan events stay outside it) and
  consecutive agent messages under one header (`compact`). Scrolling
  follows new content only while "stuck" to the bottom (ResizeObserver +
  `stuckRef`); otherwise a "Jump to latest" pill counts unseen items.
  **Only the reader's own move up lets go** (2026-12-22, `lib/chat-follow.ts
  readerMovedUp`): a transcript that gets shorter (a retry, an approval card
  that goes, rows measured as a session opens) makes the browser pull the
  position up, and the scroll event can come after it grew again; that move
  arrives with another `scrollHeight` than the one last seen, and counts only
  while the pointer is down. **A message brought into view stays there**
  (`showMessage`, `inViewRef`, and `settle`, which puts it there at once when
  the transcript is still for 200 ms, since WebKit drops a smooth scroll whose
  content changes height: a search match, ⌘K's message hit, a pin, the
  rail): each resize puts it back at the centre, until a press, the wheel or a
  key in the transcript, or the find bar closing (a visual that loaded late
  pushed the match off screen). Both measured in a WKWebView on the browser
  mock, before and after; WebView2 not checked;
  "show earlier" keeps the viewport anchored. The transcript draws the last
  `MSG_PAGE` (80) messages; since 2026-12-09 scrolling UP to within a screen
  of the top (`EARLIER_EDGE`, 600px or the viewport's height) adds the next
  80 on its own (`showEarlier`; the decision is `lib/chat-earlier.ts
  earlierDue`), so the first message is a scroll away. Only a move up the
  reader made counts (`readerUp`: wheel up, a finger down, ↑ / Page Up /
  Home, for 1s): a search match, the rail, a pin and "Jump to latest" scroll
  by code (`codeScrolls`; a load would cut their smooth scroll short) and a
  scrollbar drag would load page after page. One page at a time (while
  `anchorRef` is set), landing once the scroll is still (`EARLIER_IDLE`,
  120ms without a scroll event: a position moved under a WebKit momentum
  scroll may lose the anchoring). The scroller has `overflow-anchor: none`
  so Chromium's own scroll anchoring (WebView2) doesn't move it a second
  time. The "Show earlier" button stays for a scrollbar drag and a page too
  short to scroll. Momentum and WebView2 not yet checked in the app. `editUser`/`retryUser` are
  `useCallback` + refs so memoized `MsgView`s don't re-render per keystroke;
  old rows get `content-visibility:auto`. A finished turn's rows under its
  answer (`StageRun`, `TurnImages`, `TurnSources`, `TurnSubagents`,
  `DeployCards`, `TurnFooter`) are `memo` too, with stable props
  (`openLink` / `openOutside` / `openFile` / `turnSession` through a ref,
  `deploysOf` per `msgs`): every live event renders Chat, and their inline
  props redrew every shown turn per streamed piece (2026-12-09, WKWebView:
  2.8 → 0.9 ms per piece with 80 rows, 8.8 → 1.1 ms with 400). Errors = `ErrorCard` (a turn whose folder was moved or deleted says
  so with the folder, in the UI's language: main.rs `spawn_failure`,
  `lib/turn-error.ts`, 2026-12-22; 2026-10-18;
  its first look, a timeline of dots on a thread, read as unclear): built like
  the approval card — a red round icon, "The turn stopped with an error", the
  output's first line under it, an "Error" status — then the next lines as
  printed, in an inset box with their line numbers (4 shown, "N more lines"),
  and the footer: Retry (last error) and Copy at the left, "The turn didn't
  finish" at the right. Several approval / question cards in a turn = ONE shown
  at a time with "1/3" in its header (`lib/live.ts cardPosition`: every card the
  TURN has asked counts, so answering moves it to "2/3"; the count lasts the
  turn and the session, since 2026-10-25 — Claude asks one tool at a time, and
  with the old "batch ends when none waits" rule its later cards showed no
  count; one asked alone shows nothing, the next "2/2"); mock: "three
  approvals" (at once), a supervised session's WebFetch then git push (one by
  one).
  Sidebar session rows (`lib/session-row.ts`, pure + tested): a space lists
  its sessions with the worktree ones gathered under a branch node (⎇ + the
  branch without `renviel/`, its sessions on a tree under it), the most
  recently active first; each row = title, the providers it ran on as one
  avatar, then "+N" (all of them in a tooltip; `ProviderStack max`), the last activity (rows under a branch node or the
  folded scheduled runs show none: it is in the row's tooltip, "Title · 3h",
  so the title keeps the room) ("5m", "3h", "2d", then a date; newest message, else updated_at;
  a one-minute clock) and the status dot; on hover the ⋯ menu takes the time's
  place, the avatars stay. An installed MCP server's row opens Settings → MCP
  (where its command, keys and accounts are edited). Every tree there (a space's rows, a branch's,
  a turn's subagents) is `.sb-tree` / `.sb-node` in styles.css: each row hangs
  off the line on a curved elbow ending at its middle (`--sb-mid`), and the
  line goes on only while a sibling follows (`--sb-gap` bridges the list's
  gap). The selected session reads by its path:
  `data-path` "through" on every row above it and "end" on its own
  (and on the branch holding it) colour that stretch of line and the elbow in
  the foreground, traced from the top (`sb-trace`); the row itself has no filled
  background, only a bold title, and its branch's mark turns foreground.
  **One neutral colour** (owner, 2026-10-26): the sidebar's counts
  (Scheduled tasks, a folded folder, the inbox's "N new") are `lib/chrome.ts
  NAV_COUNT` (foreground at 10% behind foreground digits), the closed
  sidebar's corner mark is solid foreground, and the selected path is the
  foreground at 70% — no orange, blue or red per feature, in any palette
  (`sidebar-colors.test.ts`). The session rows' own marks (grey / orange /
  red dots) still say each session's state; Customize's MCP logos are mono
  (Playwright's picture greyed). The `?usage` mock puts about a third of its
  sessions on their own branch and gives every fifth two second opinions; usage limit = one-line marker +
  one actionable `UsageLimitCard` at the end (no top banner). One
  `WorkingLine` (shimmer label = current step or "Thinking…", elapsed
  time, "Esc to stop"). Live text streams: claude runs with
  `--include-partial-messages`, its `stream_event` deltas become
  `StreamEvent::TextDelta`/`ReasoningDelta` (App `appendLive` merges them)
  and the runner drops the final full message when it equals the streamed
  text. Tool rows with a body render as `EditorBody` (file header, line
  numbers, highlight, +/- counts for diffs). A command's row is named in
  plain words (`lib/command-label.ts commandLabel`, 2026-10-27, owner: raw
  `/bin/zsh -lc "cd /long/path && sed -n …"` lines confused people): the
  shell wrapper and a leading `cd … &&` go, the working part is read —
  "Read installer.rs", "Searched for “x”", "Ran the tests", "Built the
  project", "Checked the git status", else "Ran <program>"; files elsewhere
  by their name, a WebSearch by its query. Every other tool too (`lib/tool-label.ts toolPhrase`,
  owner 2026-10-27: `Glob {"pattern":…}` or `mcp__x__y {…}` read as code):
  files, searches, subagents, the plan, skills, MCP tools as "server: tool",
  else the tool's name in words, never its raw input (JSON cut short at 300
  characters is still read: `inputField`); the backend's running step
  (`$ cmd`, `Read · {json}`) and a subagent's step go through `stepLabel` in
  the working line, Tasks, the session column, the island, the tray and
  Compare, none in a code font. The working line no longer says "Esc to
  stop" (Esc still stops). The exact command is what the row opens to
  (`ToolCommand`).
  **What a turn made, in the chat** (2026-10-27, owner: asked for a chart, the
  agent wrote `chart.svg` + `index.html`, and the chat showed blue links that
  did nothing): `TurnOutputs.tsx` (over `lib/turn-outputs.ts`) draws the
  turn's new / changed pictures (svg, png, jpg, gif, webp; 4 at most) as
  thumbnails under the answer — `read_file_bytes` → a blob URL in an `<img>`,
  which runs nothing an SVG holds; a click opens the editor's viewer — and its
  HTML pages as "Open in browser" cards. Links in an answer to a local file
  (`[x](index.html)`, `file:///…`, an absolute or Windows path; `localLinkPath`)
  are rewritten by marked's `link` / `image` renderers to
  `https://file.renviel.invalid/?p=<path>` (`FILE_LINK`: https, so DOMPurify's
  SAFE_LINK keeps it) and the chat's anchor handler turns that back into a
  path: a page → `open_session_html` (Rust: a regular .html / .htm file whose
  real path is inside the session's folder or an extra folder, else
  `file:outside` / `file:missing` / `file:not-html`; then the OS opens it —
  agent HTML still never runs in the app's webview), anything else → the
  editor through `session_file` (the same containment: since 2026-11-26,
  a link may not open `~/.ssh/id_rsa`; a path on another machine, `\\host`
  or the macOS automounter's (also `/.vol`, `/.nofollow`, `/.resolve`, the
  kernel's root pseudo-folders, and Windows' NT-namespace `\??\UNC\…`), is
  refused from its text as `file:remote` before any lookup, and `read_file` /
  `read_file_bytes` refuse such paths too, plus any path with `..`
  (`file:dot-dot`, `refuse_dot_dot`: the editor, the explorer and the chat
  hand real paths; where a `..` lands after a link the text can't tell, macOS's
  own `/System/Cryptexes/App/../../..` is `/System/Volumes`). Symlinks on the
  way (since 2026-12-02, `link_walk.rs`): an agent's link
  (`main::session_walk`), a `show_visual` data file and the editor's and
  viewers' reads (`main::editor_walk`, `open_for_editor`) walk the path one
  name at a time from `/` and never follow a link before its target's text
  was judged: each path the walk would look up next is checked first
  (`deep_link::Machine::off`: `off_machine` plus the mount table), its entry
  is looked at with `lstat` (never following it), a link's text is read with
  `readlink` (the target is not looked up), joined to the link's folder when
  relative and walked the same way, at most 32 links. A `..` is the parent of
  the real folder reached so far, which is where the disk takes it
  (`lnk/../x`); Windows folds `..` from the text before any lookup, so there
  `lexical_path` comes first, and a junction's or symlink's `\??\C:\x` /
  `\\?\C:\x` target counts as `C:\x`, one naming a volume by its id
  (`\\?\Volume{guid}\`, the volume's root and nothing after it, what a
  volume mounted at an NTFS folder points to:
  Disk Management, `mountvol`) is that folder itself, passed by its own path
  as Windows passes it (`link_walk::names_a_volume`; until
  2026-12-02 it was refused as another computer's, so the editor, the
  viewers, chat links and data files under `C:\mnt\data` did not open), and
  any other `\\?\` form (a share, anything after the volume id, a folder
  in the volume included: Windows would follow a link among those names
  that the walk never looks at) is refused. So a
  symlink in the session's folder to `/net/<host>`, `/home/<name>`,
  `\\host\share` or a mounted share is `file:remote` before that place is
  asked about, wherever it sits (the file itself, a folder on the way, a
  folder before a `..`, the end of a chain). The mounts that count: for an
  agent's link and a data file every mounted network or automounter file
  system (`Machine::networked`), for the editor only the automounter's
  (`Machine::automounter`: a project on a NAS the person mounted still opens).
  On macOS every step goes by the open handle of the folder before it
  (`openat` with `O_NOFOLLOW`, `nofollow::imp::Dir`), the file is read from
  that handle (`link_walk::open`) and the real path comes from the handle
  (`F_GETPATH` for the folder, `getattrlistat`'s `ATTR_CMN_NAME` without
  following for the last name: the case the disk stores, as `realpath`
  gives it, so an agent's `src/app.ts` opens the explorer's `src/App.ts`
  tab, not a second one; `Dir::name_on_disk`), so a folder swapped for a
  link after it was judged is never passed. A session folder on a share is walked from itself: one named
  there (`/net/fileserver/proj`), and one the person reached through a link
  of their own (`~/proj` linked to `/Volumes/nas/proj`, `C:\proj` to
  `\\nas\share\proj`): when the walk from `/` is refused, the real folder
  of each of the session's folders is asked for (`main::walk_chosen`,
  `Disk::real_folder`: the person's links followed, as the CLI's own start
  there follows them; nothing is asked when the first walk passes) and a
  path inside one that is on a share is walked again from that real folder,
  named through the link or by its real path. The editor's reads do the same
  with every session's folders. A `..` out of it, or an absolute link (even
  one back into it), is `file:remote`. `..` has no count limit any more (each costs no lookup).
  `Volumes/<name>` counts as `/` only when no volume is mounted there
  (`deep_link::mounted_volumes`; the startup disk's entry is a link to `/`),
  so a USB disk's `/Volumes/USB/net/…` opens. Still open: on Windows the
  walk goes by path (`symlink_metadata`, `read_link`), so a folder swapped
  for a junction between two of its steps, or between the walk and the
  open, is a narrow race there; the editor still refuses a file in a
  folder linked into the automounter or to `\\host\share` that is no
  session's folder (as it refuses one named there); an HTML page the chat opens goes to the
  system's browser by its real path, and what the browser looks up after
  the check is its own. A session folder typed with `..` is stored as where
  it leads (`main::settled_workdir`), so the editor's `file:dot-dot` refusal
  never meets one). **The turn footer** (same day): no step count (the steps line
  above the answer opens to them), Undo is an icon (its name on hover), and tokens
  are a coins icon + the count; the split, the cache's share and the price
  are its hover (`CostLabel` only when there is a price and no count). ⌘F = in-session search (CSS Custom
  Highlight API `chat-search`) — no header button: the only search entry
  is the top-left ⌘K palette, whose "Search in this conversation" item and
  message hits open the ⌘F bar prefilled via `findRequest` (App → Chat);
  the bar belongs to the session it was opened in (`searchFor`), and
  ranges are built after `highlightIn(root)` (hljs rewrites code nodes).
  Every search box (⌘F, ⌘K + `search_messages`, History, category search)
  folds case with `lib/search.ts foldCase`/`foldIncludes` = Rust
  `main::fold_char`/`fold_text` — keep them in sync; İ/I/ı/i → i, ς → σ,
  length-preserving (`toLowerCase` turns "İ" into two units) so indexes
  drive DOM Ranges; searchable rows = `isSearchable` / `main::searchable`
  (user + agent + system except handoff/switch/turn). Empty session =
  `EmptySession` starters. `role="log"` + an sr-only live region announce
  turn end (`lib/live.ts turnEndAnnouncement`, only for the session whose
  turn ended). Drafts persist per session in localStorage
  (`renviel-draft:<id>`, a session window's `renviel-draft-w:<id>`);
  deleting a session removes its drafts in every scope (`DRAFT_SCOPES`; and
  the unmounting chat can't save it back: `removeDraft`), drafts of sessions
  that are gone are pruned once a launch, every window's, and moving to another session
  saves the last 300ms of typing. Approval and question cards take focus
  only when nothing holds it (never a button), Esc inside = Deny / Skip
  without stopping the turn; a finished plan starts closed; the composer
  grows with JS where `field-sizing` isn't supported; Stop shows Stopping…
  until the turn ends; Compare's side replies use the chat's code-block
  controls (`lib/code-controls.ts`). Composer: IME-safe Enter, Esc stops/cancels edit,
  ↑ edits last message (the unsent draft is stashed and restored),
  attachment-only send, 40vh cap; account switching lives only in the
  account menu (a session whose profile was removed shows a "Switch
  account" notice once `profilesLoaded`); `@container/chat` hides labels
  when narrow. Dictation: anything that replaces the whole draft (send,
  queue, session switch, edit/cancel, a picked /command, a starter,
  unmount; on the start view `putText` and its Start) calls `abortDictation`
  (`hooks/useDictation.ts`: detach + `abort()`); the mic button
  only `stop()`s so the final result lands. What is typed by hand while it
  listens stays (`lib/dictation-text.ts`: the next words were written over it
  until 2026-12-22; each box's `onChange` tells `typed`). `dictation_supported` only
  answers macOS TCC — WebView2 has webkitSpeechRecognition with no service
  behind it; `lib/dictation.ts dictationFailure` toasts every error but the
  person's own stop (Windows network/service-not-allowed disables the mic until
  relaunch). An `aborted` that reaches the handler came from the system (the
  person's stop and abort detach the handlers first) and is said with its
  reason. **macOS with Siri and Dictation both off refuses every recognition**
  even with both permissions granted: the speech service answers "Siri and
  Dictation are disabled" (kLSRErrorDomain 201, in the system's language; found
  in the system log 2026-10-22 — read it with `/usr/bin/log`, zsh's own `log` is
  a different command) and WebKit passes that text on: the toast says Dictation
  is off and its "Open settings" opens System Settings → Keyboard
  (`open_system_settings`: a fixed list — Keyboard, Privacy → Microphone /
  Speech Recognition, Windows' ms-settings privacy pages; the webview names a
  page, never a URL); a refused permission's toast opens Privacy & Security. `main.tsx` wraps App/TrayUsage in `AppErrorBoundary`. Fenced code =
  `.code-block[data-long|data-expanded|data-wrap]` with `.code-expand` /
  `.code-wrap` / `.code-copy` / `.code-open` / `.code-show` span[role=button]
  handled by the container's delegated handler (`lib/code-controls.ts`:
  Chat and Compare call `codeClick` / `codeKey` first, the side questions,
  subagent threads, PR inbox and release notes use `codeHandlers()`); an
  `<a>` that agent or PR markup leaves open around a block is unwrapped when
  the block goes in (`unwrapLinks`, 2026-12-02: Copy there followed the
  link to the system browser). "Show here" (`.code-show`) shows only under
  `[data-code-show]` (Chat's scroller, Compare's replies: they pass `onShow`
  → `visual_from_block`); without `onShow` it does nothing, never
  `preview_html`; `.code-body` = `pre.code-gutter` (line numbers,
  hidden when wrapped) + `pre.code-main` (copy reads only this). html/svg
  blocks get "Open in browser" → `preview_html` writes
  `~/.renviel/tmp/previews/preview-<hash>.html` and opens it with the OS
  handler (`shell_open`) — agent HTML never runs inside the webview; `lib/highlight.ts` lazily applies highlight.js after render.
  Pasted image attachments show thumbnails via the asset protocol, scoped
  to `$HOME/.renviel/attachments/**` (tauri `protocol-asset` feature).
  ⌘-click opens links in the system browser; mailto is allowed.
- **Motion**: `DotMatrixLoader` = SVG dot groups with CSS opacity waves
  (looping while something loads; `once` = one centre-out reveal, then
  still: the brand marks on Welcome and Onboarding's first step, since
  2026-12-09 — looping they repainted every frame, 5.2 % of a core in
  WebContent plus 6.0 % GPU at 64px, WKWebView harness). ≥40px uses `GRID_LG` (18×18, sampled from the real
  icon so the 4-pointed star reads); smaller uses `GRID_SM` (12×12 with a
  widened star). Welcome loops the sign-in backdrop and the edge light
  (the notch island's greys since 2026-11-27, `--edge-a/-b`; the app's
  composited `<EdgeLight />` on the card's border since 2026-12-09, the same
  pixels as the old `--wl-angle` conic ring, which repainted every frame:
  5.2 % + 7.0 % GPU before, 0.0 % + 0.0 % after); both pause while the window is hidden and, since 2026-12-09, while another window is in front (the edge light by styles.css `.wl .edge-light-spin` in the back list, the backdrop by `lib/frame-loop.ts`). Global
  `prefers-reduced-motion` stills everything. **Nothing moves for nobody**
  (2026-12-09): `lib/window-front.ts` (installed by `installAppearance` in
  every window) keeps `<html data-window>` = front / back (another window in
  front: Tauri's `onFocusChanged`, the page's focus until it answers — a blur
  into the page's own iframe keeps it) and `<html data-window-hidden>` apart
  (minimised, tray, another Space: an app switch must not flip the attribute
  the rule over every element reads, or the whole document restyles);
  styles.css holds EVERY animation while hidden and the decorative loops while
  back (the faces, the effort sheen, What's new's scenes, the floating marks,
  the update card's and Welcome's edge light — not spinners, working
  shimmers, attention dots, a running task's edge light). A window that can
  never take the focus (`NEVER_FOCUSED`: the island, the computer-use pills)
  is front whenever it shows, so the island's face moves. Canvases
  move only through `lib/frame-loop.ts` (a capped rate, slower when a frame
  is slow to draw, timer + one animation
  frame per drawn frame, nothing while unseen; `src/frame-loop.test.ts`
  counts the frames). **The spectral colours are a
  stroke only** (owner, 2026-10-21): no card or dialog is filled with them —
  Welcome's colour foil, the Automations banner's wash, the site's feature
  tiles' corner tint and the demo window's tinted glass sweep (now white) were
  removed; text gradients, focus rings and the mock UI's status colours stay.
- **The agents learn from the person's answers** (owner, 2026-11-30: the agents keep
  their faces and roles, personal avatars are to be a separate thing —
  so their look is untouched; `lib/agent-memory.ts` pure + store,
  `AgentSettings.tsx` in Settings → Avatars → "What the agents learned",
  `src/agent-memory.test.ts`). Memory, per agent name, in localStorage
  (`renviel-agent-memory`, shared by the windows through the storage event):
  shown / accepted / "not now" counts, the "not now" streak, a quiet spell,
  answers by hour, the context fills of the last 12 compact answers — no text.
  `AgentSays` records "shown" once a card and the answer from the pressed
  button's `data-outcome`; the compact offer and Rio's check chip record their
  own. What it changes, only how often and when: 3 "not now"s in a row → that
  agent's OPTIONAL suggestions wait 2 h, then 8 h, 1 d, 3 d at most, and one
  yes resets it (`isQuiet`: Rio's check chip, Echo's recap unless an
  approval waits, Mira's compact offer below 95 %); Mira's line is learned
  (`compactAt`: the median of accepted fills − 3, raised above the
  declined ones, 60–92 %, 85 by default) and goes into `shouldOfferCompact`'s
  `at`. Warnings (permissions, limits, folder trust, another session's
  message) always show and still count. Facts are worded on the page (quiet
  until, accepted n of m, the compact line, the busiest two hours); "Forget"
  per agent or all.
- **The person's own avatar** (owner, 2026-11-30). `lib/my-avatar.ts` pure +
  stores, `MyAvatar.tsx` (`MyAvatarRail`), `AgentSettings.tsx MyAvatarSection`,
  `src/my-avatar.test.ts`. The agents' kind of face (`AgentAvatar face={…}`:
  one of the eight shapes, a hue or grey, two eyes; gaze, sleep, boop all
  kept), separate from the suggestion agents: ONE face, the person's, at the
  top of the rail's foot (above Usage). No badge: its motion is the state of
  all sessions, the loudest by `ATTENTION_ORDER` (needs-you → wait, error →
  error, running → think until the first step, then work, done-unread → done,
  else idle). A turn that starts from rest is acknowledged: `think` for
  `ACK_MS` and one hop (`data-ack`). Hover (RailFlyout) lists the sessions
  with something going on, the loudest first, each with its RowState mark and
  the running step (`useRunningTurns`) or the attention label; a click goes to
  the loudest, with nothing going on it opens Settings → Avatars. Memory
  (`renviel-my-avatar-memory`, only while "Learn how I work" is on): turns
  started by hour, and how long the person took to answer a wait that ended in
  a running turn (last 20, 1 s–2 h). It changes one thing: a wait past
  `nudgeAfter` (3× the median answer, 1–30 min, 5 min until three answers)
  gets a nudge every 4.5 s (`data-nudge`); a request from a session not on screen opens its balloon (attention.md). Look in `renviel-my-avatar`: shown,
  name (default "Lio"), shape, hue, still, learn. Facts are worded in the
  settings with "Forget" each and "Forget everything". It never sends,
  answers or switches anything. Since 2026-11-30 it has a Settings tab of its
  own, Avatars (with "What the agents learned"); a look previews at once but
  is kept only on Save: the modal remembers it at open (`lookAtOpen`), counts
  a change as unsaved, and puts it back on Cancel, Esc or leaving the page
  (forgetting what it learned stays immediate). The main window writes the
  face's state and sentence to `renviel-my-avatar-face` (`publishFace`, only a
  change); `MyAvatarMark` shows the same face in the notch island's pill
  (before the dots, only when the pill shows) and under the tray window's
  header with its name and sentence. The tab's layout (owner, 2026-12-01): no
  intro or row of states; a stage (`.my-stage`: the dot grid, a soft light in
  the face's hue) with the face at 96 px, its name and where it shows, and the
  Show switch on its corner (hidden, the face fades); beside it the name, the
  eight shapes and the colours; then Motion, Learn and what it learned
  (superseded on 2026-12-02 by the next paragraph).
  **Shapes, colours, a tighter tab** (2026-12-02: a bigger face, a wider
  choice of shapes, any colour, a denser tab): the
  face at 144 px; sixteen shapes (`SHAPES`, picker order `SHAPE_ORDER`): the
  eight plus tall, triangle, shield, slant, leaf, bean, mochi, bubble, picked
  by a design workflow from 24 candidates — inside the box, area ~250–330,
  eyes ≥ 2.2 units from the edge, `at` on the outline, no two alike at 18 px
  (IoU ≤ 0.85); rejected: octagon/pentagon/arch/ghost/blob/flower (read as a
  circle at 18 px), cat/bear/robot/crown/star (mascot, emoji or "pro badge"
  reads). Colour = `{hue 0–359, sat 0–100}` in the look (`cleanColour`: an
  old hue keeps sat 80, old grey -1 → sat 0, so every stored look lands on
  its swatch); `MY_PALETTE` = the twelve bright hues, six quiet tones, grey;
  Custom (`AvatarColour.tsx`) is a Radix popover with two app-drawn sliders
  (hue, saturation; role slider, aria-valuetext with a named band, arrows,
  Shift ×10, PageUp/Down, Home/End), the face previewed on both themes
  (`AgentAvatar theme`), written on release / 250 ms after keys / close, not
  per move. No hex field and no lightness: the theme sets it (`fillL`): 64 %
  dark / 56 % light, moved only as far as 3:1 for the eyes on the fill and the
  fill on #1C1C1C / #F8F8F8 needs; `agents.test.ts` sweeps every hue × sat. On the dark
  theme today's colours are unchanged; on the light theme several (mint, lime,
  amber…) are drawn deeper, which is what makes them read on white. Motion
  sits along the same card's foot (no card of its own). The stage stands
  beside the controls from a 640 px card (`@min-[640px]`, a container query,
  so the twelve bright swatches keep one row), stacked below; the shapes are
  a radiogroup with one Tab stop and arrow keys (↑/↓ a row of eight), like
  the swatches; the chosen swatch is a shadow halo (styles.css hides ring
  shadows on click focus) and keyboard focus an outline outside it
  (`.colour-focus`); a slider's drag listeners go with the slider.
