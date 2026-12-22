# Replay cases

`pnpm eval -- --replay` reads every `*.json` file under this directory as a
`ReplayCase` from `@stavka/inference-api`:

```json
{
  "version": 1,
  "name": "arland-first-contact",
  "requests": [{ "operation": "decide", "request": { "...": "a DecideRequest" } }],
  "recordings": {
    "<requestHash>": { "operation": "decide", "result": { "...": "a DecideResult" } }
  }
}
```

Each request is hashed with `requestHash` and must have a recording under that
hash. A request without one is a replay miss and fails the run; nothing here
calls a provider. This directory may be empty.

Cases are captured from real sessions (`PRODUCT.md` section 5.4). There are
none yet. Never put credentials or bearer values in a case.

`pnpm eval -- --replay --fixtures <dir>` reads another directory, relative to
where the command is run, and fails when there is no case in it. After the
corpus check, every workspace package with an `eval:replay` script runs it.
