# Architecture

How the code is organised, what happens to one request, and why the main
decisions were made. For setup and configuration, see the [README](../README.md).

## One `route_and_complete` call

```mermaid
sequenceDiagram
    participant C as MCP client
    participant R as routeAndComplete
    participant M as callChatCompletion
    participant B as token_budget (SQLite)
    participant P as LiteLLM / OpenRouter

    C->>R: taskType, prompt
    R->>R: look up the route in config.yaml
    R->>M: primary model
    M->>B: reserve input estimate + max_tokens
    alt budget would be exceeded
        B-->>C: refused, no model called, no fallback
    else reserved
        M->>P: POST /chat/completions
        alt answer
            P-->>M: text + usage
            M->>B: correct the reservation to real usage
            M-->>C: text, model, latency, tokens
        else error, timeout or empty answer
            P-->>M: failure
            M-->>R: error
            R->>M: fallback model, if configured (new reservation)
        end
    end
```

`run_eval` and its optional judge use the same `callChatCompletion`, so every
model call passes the same budget check.

## Code map

| Path | Responsibility |
|------|----------------|
| `src/index.ts` | Startup: config, database, choice of transport |
| `src/server/createServer.ts` | The four MCP tools: input schemas and output text |
| `src/router/routeAndComplete.ts` | Route lookup, fallback, call log |
| `src/lib/openaiClient.ts` | The only place that calls a model: limits, timeout, error handling |
| `src/lib/budget.ts`, `src/lib/limits.ts`, `src/lib/db.ts` | Budget reservations, cost limits, SQLite |
| `src/eval/runEval.ts` | Eval runs: bounded parallelism, checks, judge, summaries |
| `src/usage/usageProviders.ts`, `src/models/availableModels.ts` | Spend and model list from the provider |
| `src/transport/` | stdio and HTTP, Bearer authentication, cancellation over HTTP |
| `src/config/` | `config.yaml` loading and validation (zod), startup checks |

## Design decisions

### Complement LiteLLM instead of replacing it

LiteLLM and OpenRouter already have keys, provider adapters and spending caps.
The router speaks only the OpenAI-compatible API and reads spend from the
provider. **Cost:** it cannot do more than that API exposes, and its own budget
does not see calls made by other clients.

### Reserve budget before the call, correct it afterwards

Counting tokens after each answer would let parallel calls pass the limit
together. The check and the reservation are therefore one `BEGIN IMMEDIATE`
transaction, which also holds between processes that share the database file.
If the real usage is unknown, the reservation stays. **Cost:** timeouts use up
budget even when the model did nothing, so many failures can close the router
for the rest of the day.

### Budget errors and cancellations never start the fallback

The fallback is for a failing model. A refused budget is not a model failure,
and after a cancellation nobody is waiting for the answer. Both have their own
error class, so the router can tell them apart from provider errors.

### Stateless HTTP, with one exception

Each HTTP request gets its own server object, so agents can call in parallel
and there are no sessions to clean up. The exception is a small in-memory list
of running requests (`src/transport/inFlight.ts`): MCP clients send a
cancellation as a separate request, and without the list the paid model call
would run to the end. **Cost:** clients that share an address and a request id
cannot be told apart. In that case nothing is cancelled.

### Bookkeeping must not change the result

A failed write to the call log or the eval results is reported on stderr, and
the call still succeeds. Otherwise a full disk would look like a model failure
and trigger a second paid call. The budget reservation is the opposite case: if
it cannot be written, no call is made.

## Testing

- **Unit tests** replace the provider with HTTP mocks (undici) and cover error
  bodies, timeouts, missing usage and similar cases.
- **End-to-end tests** (`test/*.e2e.test.ts`) start the real server and connect
  with the official MCP client over stdio and HTTP.
- **Recorded model answers** (`test/cassettes/`) are replayed in CI against a
  baseline, so a change in the evaluation logic is caught without paid calls.
- **[mcp-doctor](https://github.com/tonyweckstrom1987/mcp-doctor)** checks the
  MCP handshake and the tool schemas in CI.

No test needs an API key.
