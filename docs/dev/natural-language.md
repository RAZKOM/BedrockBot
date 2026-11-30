# Natural language: how it works

The front end that turns plain words into a plan of existing chat commands: the plan schema the answer must pass, the
checks on it, how the executor knows a step finished, the prompt, and the two providers (the Claude API and Ollama)
with their request and answer shapes. Set-up, commands, replies and failures are in the user guide,
[../natural-language.md](../natural-language.md). Decision: [0020](../decisions/0020-natural-language-front-end.md)
(with its addendum on the Claude API).

## Files

`bot/src/nl/` (provider.ts, ollama.ts, anthropic.ts, fake.ts, plan.ts, prompt.ts, executor.ts),
`bot/src/chat/commands-nl.ts` (`!do`, `!yes`, `!no`, addressed chat; registered by the afk task), `bot/scripts/nl-try.ts`.
The `nl` config block is resolved in config/resolve.ts (`resolveNlConfig`) and handed to the task in its values
(`$nl`); tests inject a provider as `$nlProvider`. `commands-nl.ts` wraps the chat instance's `say` so the executor
sees every reply (`observeReply`); another wrapper must call through.

The defaults (`nl/provider.ts`): `DEFAULT_NL_URL` `http://127.0.0.1:11434`, `DEFAULT_NL_MODEL` `qwen2.5:7b`,
`DEFAULT_NL_TIMEOUT_MS` 60000, `DEFAULT_ANTHROPIC_MODEL` `claude-haiku-5-5`, `DEFAULT_ANTHROPIC_TIMEOUT_MS` 30000,
`DEFAULT_NL_MAX_TOKENS` 2048; `provider` defaults to `none`.

## The plan schema

`bot/src/nl/plan.ts` (zod 4). `{ "steps": [ step, ... ] }`, 1..8 steps (`MAX_STEPS`), strict objects (`STEP_SCHEMAS`,
`StepSchema`). The same schema is the JSON schema the model is given (`planJsonSchema`, `z.toJSONSchema`, draft-7) and
the validator of its answer (`parsePlan`); `node scripts/nl-try.ts --schema` prints it.

| `command` | Arguments | Chat command |
|---|---|---|
| `goto` | `waypoint`: name (`[a-z0-9_][a-z0-9_-]{0,31}`) | `!goto <name>` |
| `goto_xyz` | `x`, `z`: integers within 30 000 000; `y`: -64..320 | `!goto x y z` |
| `come` / `follow` | `player?`: one word, 1..16 (`[A-Za-z0-9_]`) | `!come [player]` / `!follow [player]` |
| `stop` | | `!stop` |
| `guard` | `mode`: on / off; `radius?`: 2..64 (on only) | `!guard on/off` / `!guard <radius>` |
| `kill` | `type`: mob id (not `player`); `count`: 1..64 | `!kill <type> <n>` |
| `gather` | `count`: 1..2304 logs | `!gather <n>` |
| `mine` | `block`: block id; `count`: 1..256; `more?`: up to 8 more `{block, count}` (one trip) | `!mine <block> <n> [<block> <n> ...]` |
| `farm` | `radius?`: 1..32 | `!farm [radius]` |
| `food` / `eat` / `equip` | `food`: `pen?` true | `!food [pen]` / `!eat` / `!equip` |
| `get` | `item`: item id; `count?`: 1..2304; `more?`: up to 8 more `{item, count}` (1..256) | `!get <item> [n] [<item> <n> ...]` (with `more`, the first count defaults to 8) |
| `breed` | `type?`: cow / mooshroom / sheep / pig / chicken / rabbit; `pairs?`: 1..8 | `!breed [type] [n]` |
| `panel` | | `!panel` |
| `drop` | `what`: all / items (everything but food, armour, tools and weapons) | `!drop all` / `!drop items` |
| `build` | `shape`: fill / clear / wall / floor / pillar / file; `x y z x2 y2 z2?`, `height?` 1..64, `block?`, `name?` (a file) | `!build ...` (`buildStepText`) |
| `unload` | `all?` | `!unload [all]` |
| `stock` | `item?` | `!stock [item]` |
| `chests` | `scan?` | `!chests [scan]` |
| `explore` | `radius?`: 16..1024 | `!explore [radius]` |
| `bring` | `item`; `count?`: 1..2304; `to?`: a player or `home` | `!bring <item> [n] [to <player>\|home]` |
| `nether` / `overworld` | | `!nether` / `!overworld` |
| `craft` | `item`; `count?`: 1..2304 | `!craft <item> [n]` |
| `fly` | `to?`: home / me / a waypoint; `player?`; `x y z?`; `land?` | `!fly <x y z>\|<waypoint>\|<player>\|home`, `!land` |
| `wp_set` | `name`; `x y z?` (all or none) | `!wp set <name> [x y z]` |
| `wp_del` | `name` | `!wp del <name>` |
| `set` | `key`: a runtime setting (`NL_SETTING_KEYS`: not `nlConfirm`, `lastWelcomed` or a Discord door key); `value`: within its bounds | `!set <key> <value>` |
| `sleep` / `pause` / `resume` | | `!sleep` / `!pause` / `!resume` |
| `question` | `text`: 1..200 characters | replied verbatim; ends the plan; last step only |
| `answer` | `text`: 1..200 characters | a reply about the bot (what it can do); nothing runs; the only step |

The refinements (`PlanSchema.superRefine`): a `question` must be the last step, an `answer` the only one; an endless
step (`follow`, `farm`) only the last; a radius needs guard on; `wp_set` takes all of x y z or none; a `set` value
passes `parseSettingValue`; `kill` never `player`. `NL_SETTING_KEYS` leaves out the Discord keys because a plan's steps
run through `chat.handle` as copies of the `!do` line, past the Discord refusal, so `!do` from Discord could otherwise
widen its own allow-list (decision 0118).

**The checks** (`checkPlan` in `nl/executor.ts`), after the schema: a step whose chat command the bot does not have is
`not available: <command>`; a waypoint not on this server becomes the question `I know no waypoint "<name>" (known:
<up to 8>). Which one, or which x y z?`; coordinates (goto, wp set) and radii (guard, farm) must be numbers in the
owner's text, else `Which coordinates? Say x y z.` / `Which radius?`; a named player must be in the text, else `Who
should I come to?` / `Who should I follow?`. A plan of one `question` or `answer` is said verbatim and nothing runs.

### How a step finishes

`COMMAND_SPECS` in plan.ts gives each step its chat command and how the executor (`NlFrontEnd`) knows it finished:

- `process`: done when the process manager has no user process left, or a done reply matched: `goto` (`arrived at `),
  `come` (`here (`), `kill` (`kill <type>: `), `gather`, `food`, `sleep`, `get`, `breed` (`breed: fed `), `build`,
  `unload`, `chests`, `explore`, `bring` (`brought `), `nether` / `overworld` (`in the nether`, `already in the
  nether`, ...), `fly` (`landed `), `craft` (`crafted `);
- `reply`: done when its end reply comes: `mine` (`mine <block>: `), `eat` (`ate ` / `eat: `), `equip` (`equip: `),
  `drop` (`dropped N items of `, `drop: inventory empty`, `drop: nothing but`);
- `none`: done once it answered (after a settle of 400 ms): `stop`, `guard`, `wp`, `set`, `pause`, `resume`, `stock`,
  `panel`;
- `endless`: done once started: `follow`, `farm`.

A reply that matches `COMMON_FAIL` (starting with `usage: `, `unknown command `, `refused`, or containing
`needs a task that can walk` or `not available`) or the step's own failure (`goto: unreachable`,
`come: I cannot see Steve`, `no waypoint `, `<key> must be ...`, `get: `, `fly: `, `elytra worn: `, `craft: `, ...)
ends the plan: `plan stopped at step 1/2 (goto home): goto: unreachable`. A step may take at most 10 minutes (`stepTimeoutMs` 600 000).

While a plan runs, an owner's own command named in `ABORT_ON` (`stop`, `goto`, `come`, `follow`, `kill`, `gather`,
`mine`, `farm`, `food`, `sleep`, `home`, `top`, `nether`, `overworld`, `fly`, `land`) ends the plan; the plan's own
dispatches do not. A waiting plan is dropped after 60 s (`confirmMs`). The executor's own lines (plans, questions,
answers, their ends) are said at the `quiet` level.

## The prompt

`bot/src/nl/prompt.ts` (`buildSystemParts`). The system prompt, in three parts, the steadiest first, so a model that
caches a prompt prefix (the Claude API, Ollama's own prompt cache) reuses them:

1. the rules (commands only, no invented targets, ask when unclear, `answer` only when no action is asked for), the
   command reference (each step kind's JSON form and meaning from `STEP_DOCS`, and the bot's own help text, e.g.
   `[chat: !goto <waypoint> | x y z (walk to a waypoint or a feet block)]`, or `(not available on this bot)`), every
   command's help, the worked examples (`EXAMPLES`, which also serve as `FakeProvider` answers) and the plan's JSON
   schema;
2. the settings with values and the waypoint names;
3. the bot state (status line with position and behaviour, process stack, inventory summary from `!inv`).

The user message: `request from <sender>: <text>`. `node scripts/nl-try.ts --prompt "..."` prints it. Ollama gets the
parts joined.

**Size.** On the full afk command set the system prompt is about 39 000 characters (roughly 10 000 tokens at about 4
characters a token: an estimate, tokens cannot be counted without the API): the first part 37 000 characters, the
second 2 500, the live state about 120.

## The Claude API request

`bot/src/nl/anthropic.ts`; unit tests with a fake `fetch` in `bot/test/unit/nl/anthropic.test.ts`.

`POST https://api.anthropic.com/v1/messages` with Node's own `fetch` (no SDK), headers `x-api-key`,
`anthropic-version: 2026-10-21` (`ANTHROPIC_VERSION`), `content-type: application/json`; the body has
`output_config: { effort: "low" }` and three system blocks, the first two with `cache_control: { type: "ephemeral" }`
(prompt-cached for 5 minutes, so a `!do` within 5 minutes of the last one pays a tenth of the input price for them).
Structured outputs (`output_config.format`) are not used: they do not take the plan schema's number and length bounds.
The schema goes into the cached prompt instead, a ```` ```json ```` fence round the answer is taken off, and the answer
passes the same plan schema and checks as Ollama's.

- The key: env `ANTHROPIC_API_KEY`, else `anthropic-api.key` next to the config file (`loadApiKey`, `keyText`), read
  at every call, scrubbed from every error text, never logged.
- One call in flight at a time (`still waiting for the last answer from the Claude API`), and calls start at least
  `MIN_GAP_MS` (2000) apart. Nothing is retried.
- Each HTTP status and network error becomes one plain line (`NlProviderError` with `plain`); the table is in the user
  guide's "When it fails".
- The log has one line per call with the usage the API reports: `nl: claude-haiku-5-5 usage: input N, cache read N,
  cache write N, output N, stop end_turn (N ms)`.

**Cost**, from the prompt size above and the list prices when this was written (Haiku 5.5 $0.10 per million input
tokens, $0.50 per million output tokens): a cold call about $0.0015, a warm one about $0.0003; Sonnet 5.5 about $0.03
and $0.005.

## Ollama request and response

From the Ollama API documentation (`POST /api/chat`, "Structured outputs"); checked live (decision 0020 "Measured").
The unit tests check the parsing against the recorded shapes.

```jsonc
// POST http://127.0.0.1:11434/api/chat
{
  "model": "qwen2.5:7b",
  "messages": [
    { "role": "system", "content": "<system prompt>" },
    { "role": "user", "content": "request from Steve: walk home then guard" }
  ],
  "stream": false,
  "format": { "type": "object", "properties": { "steps": { ... } }, "required": ["steps"], "additionalProperties": false },
  "options": { "temperature": 0 },
  "keep_alive": "30m"
}
// 200
{
  "model": "qwen2.5:7b",
  "created_at": "2026-10-29T12:00:00.000000Z",
  "message": { "role": "assistant", "content": "{\"steps\":[{\"command\":\"goto\",\"waypoint\":\"home\"},{\"command\":\"guard\",\"mode\":\"on\"}]}" },
  "done": true,
  "done_reason": "stop",
  "total_duration": 2812000000, "load_duration": 21000000,
  "prompt_eval_count": 1450, "prompt_eval_duration": 1900000000,
  "eval_count": 31, "eval_duration": 880000000
}
// errors: 4xx / 5xx with { "error": "model \"qwen2.5:7b\" not found, try pulling it first" }
```

The bot reads `message.content` and rejects `done: false` (a streamed answer) and `done_reason: "length"` (cut off).
Transport errors become one chat line: `nl: ollama: cannot reach http://127.0.0.1:11434: connect ECONNREFUSED ...`,
`nl: ollama: no answer within 60000 ms`.

## Adding a command

1. `bot/src/nl/plan.ts`: a strict object in `STEP_SCHEMAS` (bounded arguments), the same object in the `StepSchema`
   union, a `COMMAND_SPECS` entry (chat command, how it finishes, its failure reply), and its text in `stepCommand` if
   it has arguments.
2. `bot/src/nl/prompt.ts`: a line in `STEP_DOCS` (JSON form and meaning); an example only if the mapping is not
   obvious.
3. If the owner's words must back an argument (coordinates, names), add the check to `checkPlan` in
   `bot/src/nl/executor.ts`. If it moves the bot, add its chat name to `ABORT_ON` there.
4. Tests: a phrasing in `bot/test/unit/nl/phrasings.test.ts`, bounds in `plan.test.ts`.

A step whose command a tree does not register answers `not available: <command>` at run time, so the schema may name
commands ahead of them.

## Tests

- Unit (`pnpm -r test`, `bot/test/unit/nl/`): 20 phrasings to plans and chat commands and 3 ambiguous ones to
  questions (FakeProvider), schema bounds and made-up commands, the Ollama shapes, the Claude API's request (headers,
  model, cached blocks), answers, every error class and the key never logged, the executor (waiting for processes,
  failures, `!no`, timeouts, `not available`), the real Chat wiring.
- e2e `nl-core` on bds-core (`BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e nl-core --silent=false`,
  ~25 s): `!do walk home then guard` + `!yes` walks home then turns guard on; `!no` drops a plan (from `!do` and from
  `say <bot>, walk home`); an unknown waypoint yields a question. Timings: decision 0020 "Measured".
- Manual with Ollama: the 20 phrasings of phrasings.test.ts through `nl-try.ts`, then `!do` on the server.
