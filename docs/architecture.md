# OpenDual architecture

OpenDual is a digital counterpart: a second presence of its owner. It works for the owner, attends meetings alongside them or on their behalf, follows through on commitments, and learns how they work. This document describes how the system is built today and the architecture it is moving toward.

- [Current architecture](#current-architecture)
- [Target architecture](#target-architecture)
- [Design decisions](#design-decisions)
- [Invariants](#invariants)

---

## Current architecture

```mermaid
flowchart TB
  subgraph clients["Clients"]
    direction LR
    DR["Desktop renderer<br/>React UI"]
    CLI["Terminal client<br/>pnpm chat"]
    PH["Android app<br/>Expo"]
  end

  subgraph desktop["Desktop app · Electron main process"]
    DM["Main process<br/>IPC bridge · Settings"]
    CRED["Credentials<br/>OS-encrypted keys"]
    SUP["Supervisor<br/>starts host and companion"]
  end

  subgraph companion["Companion process"]
    CMP["Companion<br/>pairing · device tokens"]
  end

  subgraph host["Host process · loopback only · token auth"]
    API["HTTP API<br/>+ live events over SSE / WebSocket"]
    RM["Run adapters<br/>SQLite queue · clock · memory · Codex process"]
    subgraph harness["Agent harness · packages/core"]
      ORCH["Orchestrator<br/>trigger → runner · one queue per conversation"]
      LOOP["Agent loop"]
      CXR["Codex runner<br/>app-server protocol"]
      GRD["Guards<br/>steps · budget · deadline · loops · breaker"]
      POL["Policy and approvals<br/>read · write · external · commitment"]
    end
    CODEX["Codex process<br/>starts the owner's Codex app-server"]
    MEM["Memory<br/>owner.md · facts · compaction"]
    SCH["Scheduler<br/>reminders · routines · commitments"]
    TOOLS["Tools<br/>workspace · web · shell · MCP"]
    DB[("SQLite<br/>conversations · runs · messages · approvals<br/>events · settings · memory · routines · Codex threads")]
  end

  subgraph models["Model providers"]
    ANT["Claude<br/>Anthropic API"]
    OAI["OpenAI<br/>Responses API"]
    CMPAT["OpenAI-compatible<br/>OpenRouter · Groq · Gemini · …"]
    LOCAL["Local<br/>Ollama · LM Studio"]
  end
  CXA["Codex<br/>ChatGPT plan"]
  MCPS["MCP servers"]

  DR -- IPC --> DM
  DM --> CRED
  DM --> SUP
  SUP -. starts .-> host
  SUP -. starts .-> companion
  DM -- "loopback + token" --> API
  CLI -- "loopback + token" --> API
  PH -- "end-to-end encrypted · QR pairing" --> CMP
  CMP -- "loopback + token" --> API

  API --> ORCH
  RM -. adapters .-> ORCH
  ORCH --> LOOP
  ORCH --> CXR
  CXR --> CODEX
  LOOP --- GRD
  LOOP --- POL
  POL -- "approval requests" --> API
  LOOP --> TOOLS
  LOOP --> ANT & OAI & CMPAT & LOCAL
  CODEX --> CXA
  TOOLS --> MCPS
  RM --> MEM
  SCH -- "submit due runs" --> ORCH
  RM --> DB
  MEM --> DB
  SCH --> DB
```

### How the harness is connected today

- **The harness is `packages/core`.** It holds the orchestrator, the runners (the agent loop and the Codex runner), the guards, the approval policy and the model providers. It is portable: it imports no Node built-ins, so it runs in Node, Electron and React Native. It knows nothing about HTTP, SQLite or Electron.
- **The orchestrator decides what runs.** The [orchestrator](../packages/core/src/orchestrator.ts) takes each trigger and queues it, one run at a time per conversation lane. It picks the lane and the runner from the trigger's origin, and it handles approvals, stopping and recovery after a crash. Every runner reports through the same events and run log.
- **Every run records what started it.** A trigger carries an origin: a typed message or speech (with the kind of presence that sent it), a scheduled routine, reminder or follow-up, or a hand-off from a live turn. The run keeps the origin, and a new source adds an origin rather than a new path through the orchestrator.
  - **Hand-offs ask first.** Work a live turn hands off asks before every write, external or commitment action, whatever the owner's policy allows. Reads follow the owner's policy. Under Codex, which cannot ask, handed-off work is refused.
  - **Agent runner:** OpenDual's own loop, with the model provider, the tools, the compacted history and the approval policy.
  - **Codex runner:** with Codex selected, the whole run goes to the owner's own Codex. Codex runs its own loop and tools under its own sandbox.
  - **Scheduled runner:** with Codex selected, reminders and follow-ups are delivered without a model, because Codex cannot ask for approvals.
- **The host supplies adapters.** The run manager (`apps/host/src/run-manager.ts`) only wires them in: the SQLite run queue and log, the clock and ids, memory (the owner profile and compacted history) and the Codex process.
- **Scheduled work joins the same queue.** Reminders, routines and follow-ups never call a runner directly. The scheduler submits them to the orchestrator next to the owner's messages.
- **Every interface talks only to the host.**
  - The desktop app and the terminal client connect over loopback with a token.
  - The phone goes through the companion over an end-to-end encrypted channel.
  - The host never faces the network.

### Where the current design falls short of the target

- **Two lanes, no preemption.** Each conversation has a normal lane and a real-time lane, one run at a time in each. Owner speech takes the real-time lane, so a live reply never waits behind a long run. A live reply is not yet cut off when someone speaks.
- **Runs start from four sources:** an owner message or speech, a scheduled routine, a hand-off from a live turn, and a new email from the Gmail watch. Meeting and proactive watcher triggers arrive with the work that needs them.
- **App events are polled, not pushed.** Composio delivers app events only to a public webhook, and the host listens on loopback, so the host checks Gmail and Google Calendar every five minutes. Only those two apps are watched, and all calendar meetings share one conversation, so its prep cache holds the next meeting only.
- **Meeting events are not handled yet.** The [presence API](presence-api.md) defines them. The real-time lane and the approval gate on hand-offs exist, but meeting turns reach them only with the Claude Meet integration.
- **Meetings are prepared only when the owner schedules them.** A meeting the owner (or the assistant, with approval) schedules is prepared 15 minutes before it starts, and live turns in its conversation read that cache. With the calendar watch on, meetings on Google Calendar are prepared the same way. Meeting transcripts and documents are not indexed yet.

---

## Target architecture

The orchestrator moves into the harness and sits on top of agent runs. The host keeps what depends on the network, storage and the operating system, and hands those to the harness as adapters. Dashed boxes are planned.

```mermaid
flowchart TB
  subgraph presences["Presences · how the Dual shows up"]
    direction LR
    DESK["Desktop app"]
    PHONE["Phone apps<br/>Android · iOS planned"]
    TERM["Terminal"]
    VOICE["Voice<br/>planned"]:::planned
    MEET["Meeting harness<br/>Claude Meet · separate project<br/>planned"]:::planned
  end

  subgraph edge["Network edge"]
    COMP["Companion<br/>paired devices · encrypted"]
    RELAY["Remote relay<br/>outside home network · planned"]:::planned
  end

  subgraph host["Host · apps/host · the owner's machine"]
    PAPI["Presence API<br/>one contract for every presence"]
    subgraph adapters["Adapters given to the harness"]
      QUEUE["Run queue<br/>SQLite"]
      CLOCK["Clock and scheduler storage"]
      PROC["Engine processes<br/>Codex"]
      STORE[("SQLite · files<br/>vector index planned")]
    end
    subgraph harness["Agent harness · packages/core · portable"]
      ORCH["Orchestrator<br/>trigger → lane → runner → model"]
      subgraph runners["Runners"]
        AGENT["Agent runs<br/>loop · guards · policy"]
        RT["Real-time runner<br/>fast model · live lane"]
        ENG["Engine runners<br/>Codex"]
      end
      MEMI["Memory interface<br/>profile · facts · semantic retrieval"]
      PRO["Proactive engine<br/>watchers · gatekeeper"]:::planned
    end
    subgraph actions["Action layer"]
      TL["Built-in tools<br/>workspace · web · shell"]
      MCPX["MCP client"]
      CONN["Connectors via MCP<br/>email · calendar · messaging · docs · planned"]:::planned
    end
  end

  subgraph world["The owner's world"]
    LLM["Model providers<br/>Claude · OpenAI · compatible · local"]
    CXA["Codex<br/>ChatGPT plan"]
    APPS["Apps<br/>through Composio or official MCP servers"]
    CALLS["Meetings<br/>Zoom · Meet · Teams"]
  end

  DESK & TERM --> PAPI
  PHONE --> COMP --> PAPI
  RELAY -.-> COMP
  VOICE -.-> PAPI
  MEET -.-> PAPI
  MEET -.-> CALLS
  PAPI --> ORCH
  CLOCK --> ORCH
  PRO -.-> ORCH
  ORCH --> AGENT & RT & ENG
  ORCH --- QUEUE
  AGENT & RT --> MEMI
  AGENT & RT --> actions
  AGENT & RT --> LLM
  ENG --- PROC
  PROC --> CXA
  MEMI --- STORE
  CONN -.-> APPS
  MCPX --> CONN

  classDef planned stroke-dasharray: 5 5
```

### Layers

| Layer | Lives in | Responsibility |
|---|---|---|
| **Presences** | Desktop, phone, terminal, voice, meeting harness | How the owner and the outside world reach the Dual. They hold no logic of their own. |
| **Network edge** | `apps/companion`, later a relay | The only parts that face a network. They speak to paired devices over encrypted channels. |
| **Presence API** | `apps/host` | [One contract](presence-api.md) for every presence. Events come in (a message, speech, "meeting started", "someone asked a question"). Actions go out (say, show, ask for approval). It translates events into orchestrator calls and runs no agent logic itself. |
| **Orchestrator** | `packages/core` (harness) | Decides what happens. For each trigger it picks a lane, a runner and a model, and it manages priority, cancellation and sub-tasks. It is pure and portable, and uses the adapters it is given for storage and time. |
| **Runners** | `packages/core` (harness) | They execute work. The agent loop handles normal runs. The real-time runner handles live turns: owner speech now, meeting turns later. Engine runners (Codex) hand work to an external agent. All of them share guards, policy and events. |
| **Memory** | Interface in the harness, storage in the host | Profile, facts and semantic retrieval behind one interface. The SQLite store and the vector index are host adapters. |
| **Action layer** | `packages/tools`, the host | Built-in tools and the MCP client. Connectors arrive as MCP servers, so they inherit the same approvals. |
| **Adapters** | `apps/host` | The SQLite run queue, the clock and scheduler storage, engine processes, and the database. These are the parts that depend on storage and the operating system. |

### Why the presence API sits outside the harness

The harness must stay portable and transport-agnostic. The presence API deals with HTTP, sockets, audio streams and authentication, which are host concerns. The harness receives "an owner message arrived" or "a meeting participant asked a question". It never knows which presence the event came from.

### Why the orchestrator sits inside the harness

The orchestrator decides which runner handles a trigger, in which lane, with which model. Those decisions are pure logic, and every host needs them: the desktop host, a future phone-only mode, and the meeting harness. Keeping them in the harness makes them reusable and testable without a database. Persistence (the queue in SQLite), time (timers) and processes (starting Codex) stay in the host and are passed in as adapters, so the harness stays portable.

---

## Design decisions

### Runs start from anything

Any trigger can start a run: a presence event, a schedule, a hand-off, and later a meeting event, a connector event such as a new email, or a proactive watcher. Every run goes through the orchestrator as one trigger type, gets the same guards, policy and run log, and records its origin. Adding a source means adding an origin, not changing the run manager.

### Real-time lane for meetings

- **Separate lane:** meeting turns run in their own lane and never wait behind a long run in the same conversation.
- **Fast model for live replies:** the live voice should not spend the meeting thinking. A stronger model works in the background on notes, follow-ups and anything that needs deeper reasoning.
- **Latency budget:** speed is more than the model. It also needs streaming speech-to-text, a short prompt, and context prepared before the meeting.
- **Interruption:** the live reply can be cut off when the owner or a participant speaks.

### Semantic memory, built for meetings first

- **Why:** retrieval during a meeting must be fast, so semantic memory is added with meetings as the first user.
- **Meeting prep:** before a meeting starts, the Dual pulls what memory holds about its title and participants (facts and past discussions, later documents) into a small cache for that conversation. It runs as a scheduled run without a model, under any provider. Live turns read only that cache, as a host note that is context rather than instructions, never a full memory search, and stop seeing it four hours after the meeting starts. Forgetting a fact removes it from the cache too.
- **Storage:** the vectors live in the same SQLite database: local, with no new server. While memory is small (facts and conversation summaries) a search compares every stored vector, which takes about a millisecond. `sqlite-vec` replaces that scan once meeting transcripts and documents are indexed.
- **Embeddings:** any OpenAI-compatible embeddings server the owner names, including a local one such as Ollama. Every fact and summary is sent to it, so there is no default server. Search by meaning keeps only memories above a similarity floor, and a text the server refuses is found by keyword only. With none chosen, or while the index is rebuilding for a new model, recall falls back to keywords.
- **Hybrid search:** semantic search runs alongside keyword search (SQLite FTS5), because names, numbers and project codes are often found better by keywords. For reference, OpenMausBot uses FTS5 keyword search only.

### Connectors are MCP-first

- **One integration path:** OpenDual already has an MCP client, so every connector plugs in the same way and inherits approvals and the run log.
- **Composio as the first source:** it covers many apps through MCP and manages the sign-ins.
- **Official MCP servers** are preferred where an app publishes its own, because there is no middleman.
- **Self-hosted option:** if keeping app sign-ins and tokens on the owner's machine becomes important, Nango (open source, self-hostable) is the candidate.
- **Trade-off:** Composio is a hosted service, so data from connected apps passes through it. That is acceptable for breadth now, and is revisited when privacy is the priority.
- **Classes per app tool:** one Composio tool runs every app tool, so each call is classed by the app tools it runs: the owner's class from Settings, else read for a tool Composio marks read-only that does not reach the open world, in an app the owner connected, else external. Reading mail runs without asking; sending, creating and deleting ask first.
- **Watches:** the host checks connected apps itself, outside any model run. New email in the Primary inbox, since the watch was turned on, starts a run in a conversation of its own, with the senders' words framed as data. Like a hand-off, that run asks before anything beyond a read; the watch starts one at a time, at most 20 a day, and none under Codex. An upcoming meeting the owner accepted gets meeting prep, kept in step as the meeting is edited, moved or cancelled.

### Proactive engine (to be designed)

A starting shape, to be refined:

1. **Triggers:** time, connector events, meeting start and end, and commitments coming due.
2. **Gatekeeper:** a cheap, fast model decides whether a trigger matters. It is rate-limited, has a daily budget, and respects quiet hours.
3. **Three levels of action:**
   - **Notify:** tell the owner something.
   - **Prepare:** draft a reply, build a meeting brief.
   - **Act:** only for action classes the owner allowed.

   Notify and prepare come first.
4. **Watchers:** saved rules, stored like routines. For example: "brief me 10 minutes before every meeting with an external person".
5. **Feedback:** the owner can mark a suggestion as not useful, which tunes the gatekeeper. Noise is the main risk.

### Permissions (deferred)

Detailed permissions (per app, per person, disclosure, an audit trail) are deferred. One rule holds from the start: in meetings, the Dual does not speak or send anything external on its own. It suggests, and the owner confirms.

---

## Invariants

These hold in every version of the architecture.

1. **The host is the one brain.** Every presence talks to the same host, so memory, permissions and history are shared everywhere.
2. **The host never faces the network.** Only the companion (and later the relay) does, and only to devices the owner paired.
3. **Anything done as the owner needs the owner's permission.** The action classes and approvals apply in chat, in meetings and in connected apps.
4. **The harness is portable.** It imports no Node built-ins and receives its adapters, so new presences and hosts reuse it.
5. **Models are swappable.** Any provider, the owner's ChatGPT plan through Codex, or a model running locally on the owner's machine.
6. **The owner's data stays local.** Conversations, memory and logs live in local storage. The only exceptions are calls the owner chose: model providers and connectors.
