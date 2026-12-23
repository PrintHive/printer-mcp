# Agent-assisted PrintHive signup and user handoff

Cloud pairing requires a PrintHive deployment that advertises Observer access. Local printing status works independently.

## What the user experiences

> **You** — Set me up with a PrintHive dashboard for these two printers.
>
> **Assistant** — I can open PrintHive signup. You’ll verify your account there. Your printers stay local until you choose to connect them. Do you already have an account?
>
> **PrintHive in your browser** — Create an account or sign in. Verify your email if required. Select or create your farm.
>
> **Optional permission screen** — Allow Printer MCP to read printer status in Studio? It can see printer names and status. It cannot start jobs, access cameras or manage your account. Choose **Allow** or **Continue without connecting**.

The account tool offers signup or login without observing completion. The separate connection tool waits for a server-confirmed grant. A user who only wants the dashboard can skip granting agent access entirely.

## What is implemented

The local MCP remains optional and account-free. For code-based pairing it uses the existing PrintHive service-auth extension through a trusted helper. The helper checks the exact PrintHive issuer, endpoint and Observer offer, collects consent, keeps claim material in memory, and saves a time-limited assertion in the native keyring only after approval. A local terminal is available when a client lacks elicitation support. The hosted MCP client exchanges the assertion for a short-lived resource-specific token and calls only `printers_list`. No credentials enter tool results.

## Four separate decisions

| Decision | Who decides | What it establishes |
| --- | --- | --- |
| Start setup | User requests help, agent offers a link | Intent to visit PrintHive |
| Create or recover an account | Human completes PrintHive's own process | Who owns the account and controls recovery |
| Connect an agent | Authorized user approves a client, farm, permissions and duration | A revocable delegation |
| Connect printers | User reviews devices in Hive Link and pairs them | Which hardware the farm can reach |

An email address is a hint. Verification proves control of a mailbox. A pairing code matches two screens. Neither by itself grants farm access. OAuth client registration identifies a software client. It does not create a human account. These distinctions matter when someone already has an account, belongs to multiple farms, or loses a laptop.

## Which flow should we use?

**Local printer MCP.** Keep stdio account-free. The implemented `printhive_account` tool accepts only `signup` or `login`. It asks compatible clients to offer an official URL. Other clients get a fixed link. Decline and cancel end the flow. The tool sends no inventory, email or credentials, and navigation acceptance never implies login. Keep the local credential store separate from cloud sessions.

**Cloud access from an MCP client.** Prefer a separate connection to PrintHive's hosted MCP using the client's standard HTTP MCP authorization support. This keeps cloud tokens out of the local printer package. Use authorization code with PKCE S256. The client creates a one-use verifier and sends a derived challenge. A returned authorization code can only be redeemed with the verifier. Bind the request to the expected issuer, callback and transaction, use a fresh state value, request the exact resource and validate token audience. Public desktop clients cannot keep an embedded client secret confidential. Use the system browser and registered redirect destinations. Keep tokens in the client's secure credential store, outside model context.

**Headless or chat-only clients.** Use PrintHive's existing claim extension only with a trusted helper that can keep claim material outside prompts and logs, scope down the grant and revoke it fully. Show a recognizable client, farm, permissions and expiry. The user enters the pairing code on PrintHive. Never ask them to relay an email code, password or recovery link to the assistant. Respect polling intervals, slowdown, denial and expiry. The claim extension resembles OAuth device authorization, but PrintHive does not advertise the RFC 8628 device grant. Avoid promising generic device-flow compatibility.

## What “takeover” means here

For a legitimate handoff the human owns the identity from the start. An agent can prepare a draft setup. The person verifies identity, reviews the draft and chooses whether the agent stays connected. Avoid creating an agent-owned account and emailing the user a password. Do not merge accounts solely because an email string matches.

For suspected unauthorized access, let the person use the official recovery process from a trusted device, review recovery methods, end unrecognized sessions and revoke agent grants. Recheck farm membership and recent machine actions. Keep an independent route to support. Cloud revocation does not erase a local printer access code on a lost computer. Rotate affected device credentials separately where appropriate.

## Sources and why they matter

- [MCP authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) and [URL elicitation](https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation) distinguish HTTP authorization from a browser interaction initiated by a local tool.
- [WorkOS Agent Auth](https://workos.com/docs/agent-auth) and [agent registration](https://workos.com/docs/authkit/agent-registration) distinguish MCP OAuth from chat-based claims. These are vendor patterns, not universal OAuth grants.
- [OAuth Security Best Current Practice, RFC 9700](https://www.rfc-editor.org/rfc/rfc9700), [native apps, RFC 8252](https://www.rfc-editor.org/rfc/rfc8252) and [Supabase redirect guidance](https://supabase.com/docs/guides/auth/redirect-urls) inform browser choice, redirect handling, PKCE and refresh protection.
- [Device authorization, RFC 8628](https://www.rfc-editor.org/rfc/rfc8628#section-5) covers code matching, expiry and user confirmation. [Revocation, RFC 7009](https://www.rfc-editor.org/rfc/rfc7009#section-2.1) describes the difference between revoking a token and its underlying grant.
- [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html) provides guidance on human authentication, recovery and notifications.
