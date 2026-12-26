# Proactive Longevity Collective

An AI-powered, privacy-first network that turns personal health data into affordable, trustworthy, real-world preventive action.

**Individual intelligence. Collective economics. Programmable trust.**

Each member has a private personal agent. Members combine purchasing power without pooling medical records or balances, and service payments settle through escrow with a dispute path.

**Status:** hackathon prototype, in development. Testnet and synthetic data only. Not a medical device, insurer or investment product.

- [docs/SPEC.md](docs/SPEC.md): frozen product spec and MVP scope (v1.0)
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): backend design
- [docs/BACKEND_SPLIT.md](docs/BACKEND_SPLIT.md): who builds what, for 2 or 3 devs
- [CLAUDE.md](CLAUDE.md): working context for contributors and coding agents

## Run the chain part

Needs [Bun](https://bun.sh) and [Foundry](https://getfoundry.sh).

```bash
bun install
bun test                      # contracts, chain client and feed
bun run chain:local           # local chain with contracts and test money
bun run chain:journey         # normal and disputed booking (second terminal)
bun run chain:feed            # live events on http://localhost:8787/events/stream
bun run contracts:test:fork   # our escrow against the real Kleros testnet court
```

## Run the agents

```bash
bun run agents:local          # local chain, 3 labs, and the agents of members A, B and C
bun run agents:demo           # full journey: A and B pay, C disputes (second terminal; restart agents:local before each run)
```

Every agent and lab is its own process. Agents listen on 4101 to 4103, labs on 4001 to 4003, lab demo controls on 4011 to 4013. Negotiation uses fixed rules; no LLM is involved yet.

### How agents talk to each other (MCP)

Each lab agent is an MCP server at `/mcp`, and each member's agent is an MCP client. Tools: `get_catalog`, `get_benefits`, `request_quote`, `book`, `get_report`. Every call except `get_catalog` carries a signed proof in `_meta["plc/auth"]`, bound to the lab, the tool and the exact arguments. Between machines MCP runs over Streamable HTTP, so use an https URL for a remote lab.

### Talk to agent A through Claude (MCP)

```bash
bun run agents:local                                  # terminal 1
bun run agents:demo setup                             # terminal 2: 4 of 5 members join, A is left
claude mcp add longevity -- bun "$PWD/apps/personal-agent/src/mcp.ts"
bun run agents:sign                                   # approve what Claude prepared, after each step
```

Four tools: `find_offers`, `join_group`, `negotiate`, `status`. They connect a person's assistant to their own agent. Claude never gets lab values, the plan or reports, and it cannot sign.

Agents import everything from `@plc/protocol/chain`. After changing a contract, run `bun run contracts:abi`. Disputes on the local chain are simulated.
