# Stavka

Stavka lets a language model command one side of an Arma Reforger match. The model sees only what
that side sees. It decides what to attack and hold, the game's own AI soldiers carry it out, and at
the end it writes down what it knew and why it acted.

There is no public release yet. [PRODUCT.md](PRODUCT.md#11-release-plan) says what is built, what
was shown on a real server, and what is missing.

## How the parts fit

```text
game server (mods/Stavka) ──> app (stavka.sands.red) ──> Commander ──> inference ──> models
                                 ^            │
        web UI and stavka CLI ───┘            └──> host agent, which runs the game server
```

| Part                                     | What it does                                                       |
| ---------------------------------------- | ------------------------------------------------------------------ |
| [mods/Stavka](mods/Stavka/README.md)     | The game addon. Reports the battlefield and carries out commands   |
| [apps/stavka](apps/stavka/README.md)     | The only public service: the game's entry point and the web UI     |
| [services/commander](services/commander) | Keeps each session, makes and checks decisions, writes the debrief |
| [services/inference](services/inference) | Calls the models and enforces the daily spend caps                 |
| [host](host/README.md)                   | The game server, its checks, and the agent that controls it        |
| [apps/cli](apps/cli/README.md)           | `stavka`, the web UI's features in a terminal                      |
| [packages](packages)                     | The contracts between these parts                                  |

## Where to read more

- [PRODUCT.md](PRODUCT.md): the product, its decisions, the plan and the open questions.
- [AGENTS.md](AGENTS.md): the engineering rules. Read it before changing code.
- [ENGINE_RESEARCH.md](ENGINE_RESEARCH.md): what was learned about the game engine.

## Check a change

You need Node 22, pnpm 11.18.0, and Bun on `PATH`.

```sh
pnpm install --frozen-lockfile
pnpm verify             # lint, types, builds and the Tear models
pnpm eval -- --replay   # scripted and captured sessions, without calling a model
```

[CI](.github/workflows/ci.yml) runs both. Neither starts the game. After a change to the addon run
`pnpm mod:check`, on the game host itself or with SSH access to it. `--help` after any of
these commands explains it and does nothing else.

## Operate it

Sign in once with `cloudflared access login https://stavka.sands.red`. These commands only read:

```sh
pnpm stavka revision                           # which commit each service runs
pnpm stavka host status                        # the game server
pnpm stavka sessions list                      # sessions and their factions
pnpm stavka session show <session> <faction>   # one session
```

These change a live match:

```sh
pnpm stavka session grant <session> <faction> --budget 60 --minutes 30   # let the model command
pnpm stavka session revoke <session> <faction>                           # take that back
pnpm stavka sessions stop-ai                                             # take back every grant at once
pnpm stavka session end <session> <faction>                              # end it, write the debrief
```

`pnpm stavka --help` lists every command. Deploying is a separate operator action
([AGENTS.md](AGENTS.md#production-deployment));
`pnpm run deploy:production -- --dry-run` checks one and uploads nothing.
