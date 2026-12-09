# Natural language

Talk to the bot in plain words: `!do walk home then guard`, or `Bot, go to the mine`. A model (the Claude API with
your own key, or a local Ollama) turns the request into a plan of the bot's own chat commands; the bot shows the plan,
waits for `!yes`, then runs the commands one by one exactly as if you had typed them.

The model never moves the bot, never picks coordinates or names you did not say, and can only choose from the bot's
commands. Without a model set up, `!do` answers `natural language is off (nl.provider is none; ...)` and the `!`
commands work as always.

```
Steve: !do walk home then guard
Bot:   plan: goto home, then guard on (!yes to run, !no to drop)
Steve: !yes
Bot:   walking to home (10 -60 3)
Bot:   arrived at home (10 -60 3)
Bot:   guard on, radius 16
Bot:   plan done (2 steps)

Steve: Bot, go to the castle
Bot:   I know no waypoint "castle" (known: home, spawn, mine). Which one, or which x y z?
```

## Setup with the Claude API

1. Make an API key in the Claude Console (console.anthropic.com, API keys) and put it **outside the repository**:
   either the environment variable `ANTHROPIC_API_KEY`, or a file `anthropic-api.key` next to the config file (its
   first line that is not blank or a `#` comment). The environment wins. The key never goes in config.json (the `nl`
   block refuses unknown fields), is never logged or said in chat, and is read at every call, so a file put in place
   works without a restart.
2. Add `"nl": { "provider": "anthropic" }` to the config file. Optional fields: `"model"` (default
   `claude-haiku-5-5`, the cheapest; `claude-sonnet-5-5` follows unusual requests better at about 20 times the price),
   `"maxTokens"` (default 2048: the answer's limit, the model's short thinking included) and `"timeoutMs"` (default
   30000).
3. `pnpm bot:check` says `key set (ANTHROPIC_API_KEY)`, `key set (anthropic-api.key)` or warns that it is missing (it
   never reads or contacts anything). `cd bot && node scripts/nl-try.ts --provider anthropic "walk home then guard"`
   makes one real call and prints the plan and the token usage.

**What a call costs.** With Haiku 5.5 ($0.10 per million input tokens, $0.50 per million output tokens, the list
prices when this was written) a call costs about $0.0015, or about $0.0003 within 5 minutes of the last one (the bot's
instructions to the model are cached that long); with Sonnet 5.5 about $0.03 and $0.005. 1 000 calls with Haiku are
about $1.50. The bot's log has one line per call with the token counts (`nl: claude-haiku-5-5 usage: input N, cache
read N, cache write N, output N, stop end_turn (N ms)`), never the key or the text; the first live call's line gives
the real counts.

**Rate.** One call at a time, and calls start at least 2 s apart (a second `!do` right after the first waits out the
rest). Nothing is tried again by itself: a failed call says one line and runs nothing; type `!do` again.

**The same key designs builds.** `!design` (build.md "Design") reads this key from the same two places; it needs no
`nl` block, has its own model, limits and monthly budget in the `design` block, and its spend is counted apart from
`!do`'s.

## Setup with Ollama

Ollama runs a model on your own machine (or another one on your network): no account, no key, no cost per call.

1. Install Ollama (https://ollama.com, the macOS app or `brew install ollama` on a Mac) and start it (the app runs the
   server on `http://127.0.0.1:11434`).
2. Pull the model: `ollama pull qwen2.5:7b` (about 4.7 GB; any model with structured-output support works, e.g.
   `llama3.1:8b`, set with `model`).
3. Add the `nl` block to the bot's config file (`%LOCALAPPDATA%\bedrockbot\config.json` on Windows,
   `~/.bedrockbot/config.json` on a Mac; runbook "Configuration"):

   ```jsonc
   "nl": {
     "provider": "ollama",              // "none" (default) = off
     "url": "http://127.0.0.1:11434",   // default; another machine: http://<its address>:11434 (OLLAMA_HOST=0.0.0.0 there)
     "model": "qwen2.5:7b",             // default
     "timeoutMs": 60000                 // default; the first call loads the model (several seconds)
   }
   ```

4. Try it without a bot: `cd bot && node scripts/nl-try.ts "walk home then guard"` prints the model's raw answer, the
   checked plan and the commands it would run. Options: `--waypoints home,base,mine`, `--model`, `--url`, `--prompt`
   (print the instructions the model gets), `--schema` (print the JSON schema), `--fake` (no model: the worked
   examples), `--no-config`.
5. Start the bot as usual; the log says `natural language: ollama qwen2.5:7b (!do, or "Bot, ...")`. Then on the
   server: `!do come here`, `!yes`.

A loaded 8B model answered in about 6 to 8 s on a Mac; the first call, which loads the model, took about 23 s.

## Commands

| Typed by an owner | What happens |
|---|---|
| `!do <text>` | the plan line, or a question, or `not available: <command>` |
| `<botname>, <text>` / `<botname>: <text>` / `@<botname> <text>` | the same as `!do` (only when `nl.provider` is not `none`) |
| `!yes` | runs the waiting plan (only the owner who asked; within 60 s, else `plan dropped (no !yes within 60 s)`) |
| `!no` | `plan dropped`; during a run: drops the rest (`plan dropped after step 1/2 (the running command goes on; !stop ends it)`) |
| `!set nlConfirm off` | plans run without `!yes` (the plan line is still shown). Only an owner's `!set` changes it, never a plan |

Only owners: non-owner chat is ignored like every command. While a plan runs, another `!do` gets
`busy with a plan (!no drops the rest)`; your own `!stop`, `!goto`, `!come`, `!follow`, `!kill`, `!gather`, `!mine`,
`!farm`, `!home`, `!top`, `!food`, `!sleep`, `!fly`, `!land`, `!nether` or `!overworld` ends the plan (the command
itself runs as usual). With no plan waiting, `!yes` and `!no` answer a question the bot asked you ([away.md](away.md)
"Ask the owner").

| Setting | Default | What it does |
|---|---|---|
| `nlConfirm` | on | show the plan and wait for `!yes` before running it |

## What you see

- `plan: goto home, then guard on (!yes to run, !no to drop)`: the plan; nothing runs yet.
- A question instead of a plan when the request is unclear or names something the bot does not know:
  `I know no waypoint "castle" (known: home, spawn, mine). Which one, or which x y z?`.
- An answer when you ask about the bot and for no action (`Bot, can you cook?`): one line from what its commands can
  do; nothing runs.
- Each step's own replies, as if you had typed the command; then `plan done (2 steps)`.
- `plan stopped at step 1/2 (goto home): goto: unreachable`: a step failed; the rest is not run.
- `still thinking about the last request`: the model has not answered yet.
- `no plan waiting (!do <what to do>)`, `the waiting plan is Steve's`, `nothing to drop`.

## Safety rules

- **Only the bot's commands.** The model's answer must be a plan of known commands with arguments in their limits;
  anything else is refused with `I could not make a plan of that (...); the ! commands work as usual (!help)`, and
  nothing runs.
- **No invented targets.** Waypoints must exist on this server; coordinates and radii must be numbers you typed; a
  named player must be in your text (`come` / `follow` without a name mean you). Otherwise the bot asks.
- **The same path as typed commands.** Each step is run as if you had typed it, so every rule applies: owners only,
  `!kill` never attacks players, guard, flight from danger and the night keep priority, `!pause` / `!stop` work.
- **Confirmation by default** (`nlConfirm` on), one plan at a time, at most 8 steps; a command that never ends by
  itself (`follow`, `farm`) and a question can only be the last step.
- **Only the configured model.** Ollama: the configured address (default 127.0.0.1). The Claude API:
  api.anthropic.com only, with your key; the model sees the request and the bot's state (position, jobs, inventory,
  settings, waypoint names), nothing else.
- A plan never changes `nlConfirm` or the Discord bot's settings.

## When it fails

Every failure is one chat line, and nothing runs.

| Cause | Line |
|---|---|
| no model set up | `natural language is off (nl.provider is none; docs/natural-language.md)` |
| no key | `the Claude API key is not set: put it in env ANTHROPIC_API_KEY or in anthropic-api.key next to config.json` |
| 401 | `the Claude API refused the key: check ANTHROPIC_API_KEY` (or `anthropic-api.key`) |
| 429, spend limit | `the Claude API spend limit is reached: it resets with the month, or raise it in the Claude Console; ...` |
| 429 | `the Claude API is limiting calls with this key: try again in 17 s` |
| 529 | `the Claude API is overloaded: try again in a minute` |
| 5xx | `the Claude API had an error (HTTP 500): try again in a minute` |
| 400, 402, 403, 404 | the API's reason (`credit balance is too low`), billing, the key's workspace, `does not know the model "x": check nl.model` |
| network, timeout | `cannot reach the Claude API (...): check this machine's internet connection`, `did not answer within 30 s` |
| refusal, cut off | `the Claude API declined that request: ...`, `the Claude API answer was cut off at 2048 tokens: raise nl.maxTokens` |
| Ollama not running | `nl: ollama: cannot reach http://127.0.0.1:11434: connect ECONNREFUSED ...`: start Ollama |
| Ollama too slow | `nl: ollama: no answer within 60000 ms`: the first call loads the model; try again, or raise `timeoutMs` |
| Ollama model missing | the error names it (`model "qwen2.5:7b" not found, try pulling it first`): `ollama pull` it |
| a wrong plan | `I could not make a plan of that (...)`: say it another way, or type the `!` commands |
| a command this bot lacks | `not available: <command>` |

## What it does not do

- It does not take actions the bot has no command for, and never guesses coordinates, waypoints or player names.
- It runs one plan at a time, of at most 8 steps; a step that takes more than 10 minutes ends the plan.
- The plan is only as good as the model: a small local model asks more needless questions than the Claude API.

How it works: [dev/natural-language.md](dev/natural-language.md). Decision
[0020](decisions/0020-natural-language-front-end.md).
