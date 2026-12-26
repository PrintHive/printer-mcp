# Printer MCP

Ask your AI client “Which printers are running?” or “How far along is studio-1?” This local MCP server is read-only by default and talks directly to printers on your LAN. No PrintHive account, hosted API, or cloud relay is required. It cannot start a print. Pause and Stop require local opt-in and separate confirmation. Optional PrintHive cloud features are isolated from local printer access.

## Pair your first printer

Use a current Node.js 24 LTS release (24.15 or newer), npm and an unlocked macOS Keychain or Windows Credential Manager. Run these commands in a terminal.

```sh
git clone https://github.com/PrintHive/printer-mcp.git
cd printer-mcp
npm ci
npm run build
node dist/cli.js add
node dist/cli.js config
```

1. Pick a simple alias like `studio-1`. Choose a protocol from the table below. For Bambu, accept the optional five-second SSDP search or enter the IP shown on the printer. Other protocols use manual entry. Use a private IPv4 address and reserve it in DHCP.
2. Confirm the destination and enter the access code or API key at the hidden prompt. Keep credentials out of AI chats, command arguments and MCP configuration. The CLI saves the pairing and immediately tries a live status check.
3. Merge the JSON printed by `config` into a client that accepts `mcpServers`, then restart the client. For clients with separate fields, copy the command and arguments. Re-run `config` if you move the checkout or change Node installations.
4. Ask “Check the fleet and list any printers that did not respond.” No sample data is returned for unreachable printers.

On macOS, allow Local Network access when prompted on the first check. If the prompt outlasts the check, grant access in System Settings → Privacy & Security → Local Network for the app or Node, then refresh. Bambu status reads retry a temporary connection failure once after three seconds within the original ten-second deadline. Certificate and authentication failures and print commands are never retried.

| Choose | Device or firmware | Default | Status source |
| --- | --- | --- | --- |
| bambu | Bambu Lab with local MQTT enabled | TLS 8883 | LAN access code and status snapshot |
| moonraker | Snapmaker U1 or Klipper exposing Moonraker | HTTP 7125 | Printer objects query |
| octoprint | OctoPrint | HTTP 80 | Job API |
| prusalink | PrusaLink with API key support | HTTP 80 | v1 status |

These are protocol-level integrations tested against local emulators. Physical printer verification is pending. Snapmaker E1 compatibility is unconfirmed. Vendor-specific Creality Print, Elegoo SDCP and Flashforge protocols are pending. A device exposing a supported standard API can use that API. Firmware restrictions, expired certificates, reverse proxies requiring a path prefix and digest-only authentication may prevent access.

### Tools and local commands

- `list_printers` returns aliases, protocols and known Bambu models.
- `printer_status` takes a saved `name` and returns state, progress and available temperatures.
- `printer_monitor` opens the inline monitor for one saved `name`. It can return a job name and a camera still to the client.
- `fleet_status` checks up to four printers concurrently per batch. Connected means a valid response during this check. Saved counts entries, including offline printers.
- Run `node dist/cli.js discover` to listen for Bambu announcements, `list` to inspect endpoints or `remove studio-1` to forget a device and delete its local keyring record. Remove and pair again after credential, IP or certificate changes. A request already in flight may finish.
- For an installed command, run `npm install -g .` from the built checkout and use `printer-mcp` in place of `node dist/cli.js`.

## Inline Print Hive monitor

Ask **“Use printer_monitor to show studio-1. How long is left and are there any warnings?”** In Claude or another host with MCP Apps and local server support, the card refreshes every 15 seconds while visible. Use Refresh for an immediate check. Clients without Apps get a text summary and, when configured, a single JPEG. The local server must be running and able to reach the paired printer. Cloud Observer accounts alone cannot open a LAN monitor.

| Adapter | Job and timing | Camera options |
| --- | --- | --- |
| Bambu LAN | MQTT job, percent, remaining minutes, layers, HMS alert indicator and known model | Pinned JPEG over TLS on port 6000 for compatible firmware, or a local bridge for RTSPS |
| Moonraker / Klipper | File, layer info when supplied by the slicer, approximate ETA extrapolated from elapsed print time and file progress | Local MJPEG or JPEG, e.g. Crowsnest |
| OctoPrint | Job API, remaining time and optional temperatures from the printer API | Local MJPEG or JPEG |
| PrusaLink | Job number, remaining time and temperatures from v1 status | Local MJPEG or JPEG |

Timing is approximate. The card uses the viewer's clock and the text summary uses UTC. Missing readings are omitted or marked unavailable. Layer advancement requires two observations of the same job. Temperature status compares active heater readings to targets within 5 °C. A lack of reported alerts cannot rule out a failed print.

### Camera and model setup

Camera sharing is off by default. To opt in, create `~/.printer-mcp/monitor.json` with only your paired aliases and restart the server. Replace these examples with your own devices. Remove an entry before reusing its alias for a different printer.

```json
{
  "studio-1": {
    "model": "Voron 2.4",
    "stream": "http://192.168.1.42:8080/?action=stream",
    "snapshot": "http://192.168.1.42:8080/?action=snapshot"
  },
  "workbench": { "stream": "bambu" }
}
```

Each field is optional. Use `"bambu"` only with a compatible Bambu JPEG camera that presents the paired certificate. For other cameras use an MJPEG stream or JPEG still on a trusted private IPv4 address or 127.0.0.1. Use HTTP or HTTPS, no passwords, tokens or redirects. Keep frames below 512 KiB. The first tool call returns a still and releases the camera. The visible card opens the live stream through the MCP server so that separate host processes do not compete for one camera connection. The widget never connects to the LAN directly. Live preview samples the latest frame about every 750 ms, subject to host limits. The stream closes after six seconds without a viewer. If streaming fails, the card tries the snapshot endpoint.

Non-stdio transports default to periodic stills and read-only operation. For remote bridges wrapping stdio, set `PRINTER_MCP_HOSTED=1` in the server environment. This forces periodic stills and disables controls. Provide a snapshot URL when possible. Otherwise the server takes one frame per refresh. Stdio cannot determine where a bridged viewer is located. An agent, host or AI provider may see job names and images, including the room around a printer. Use `printer_status` for a check without names of jobs or images. Neither monitor nor camera calls send usage metrics.

**Optional camera watch.** Add `"watch": "http://127.0.0.1:9000/check"` to an alias only if you run a trusted local analyzer. Each full check posts one JPEG as `image/jpeg`. Return JSON such as `{"finding":"spaghetti"}` within two seconds. Allowed findings are `clear`, `spaghetti`, `filament_tangle` and `anomaly`. Watch failures are shown separately. No detector is bundled. Native printer warnings appear independently. Alerts never trigger commands.

### Optional local controls

Set `PRINTER_MCP_ALLOW_CONTROL=1` only for a trusted local MCP client, then restart the server. This enables controls for **all paired printers** with suitable firmware and permissions. Remove the variable and restart to restore read-only mode. The client must support form elicitation and App tool calls. A user must explicitly confirm each command in the client. Stop cancels the print and cannot be undone. Check the alias and job before confirming.

Controls require a fresh, single-use monitor ticket and an identifiable active job. The server reads the job again after confirmation and refuses a changed job or regressed progress. Some printers identify jobs only by filename, so same-name restarts may be indistinguishable. The check and command are separate operations. If a command times out, verify on the printer before trying again. Never rely on the widget for emergency stops or unattended safety.

### Trust and privacy

Pair only on a trusted network. Bambu uses trust on first use. Verify the serial on the device and the displayed certificate fingerprint when available. The first TLS handshake reads the public certificate without credentials. Later connections require the enrolled certificate and validate it before sending the access code. HTTP protocols use cleartext on the LAN, including any API key. Isolate these printers and keep their addresses stable. Redirects are refused.

The server stores profiles, including addresses, public certificates and serials, under `~/.printer-mcp`. A separate OS keyring record binds each secret to its exact profile. Keyring failure prevents access. There is no plaintext fallback. Protect the local account and backups. Other software running as your user may have keyring access. Only connect trusted MCP clients. Your AI provider may see aliases and tool results. The tools expose no pairing, arbitrary URLs, credential retrieval, raw printer responses or migration export.

## Move to PrintHive

For an account alone, ask “Help me sign up for PrintHive” or “Help me sign in.” The `printhive_account` tool offers the official page. Complete signup in your own browser. Signing up does not grant access or upload inventory.

### Optional read-only connection

Ask “Connect my PrintHive farm read-only.” The `printhive_connect` tool requests a client-hosted email prompt and browser approval. If the client lacks either prompt or times out, run `node dist/cli.js connect` in a local terminal. Use the terminal if you prefer to keep your email out of the MCP client. The client sees the pairing prompt. Never share a password, email verification link, recovery credential or login code in chat.

1. Confirm submission of your email to PrintHive. Only the Observer profile is accepted. Older PrintHive deployments offering broad permissions are rejected before email submission.
2. Follow the displayed link to app.printhiv3d.com. Sign up or sign in, select the farm, verify Printer MCP and `printers:read`, and enter the six-digit pairing code within ten minutes. You may decline without losing your account.
3. Once approval completes, ask “List my PrintHive printers.” The `printhive_printers` tool returns names, connectivity and state for up to 200 printers. The cloud permission covers the hosted printer read scope, which includes more detail than this local tool returns. Local printer status and telemetry never use cloud results.
4. The OS keyring stores one cloud assertion per OS login, separate from printer credentials. Any trusted MCP client running this server as you can use the connection. Access expires within 24 hours of registration. Disconnect under **Settings → Connected agents**. Run `node dist/cli.js forget-cloud` to erase the local copy before reconnecting. Local deletion alone does not revoke the grant.

These features need the companion PrintHive API migration and web release. No public deployment is assumed. See [Account handoff](ACCOUNT-HANDOFF.md) for the protocol.

### Import printers locally

Run `node dist/cli.js migrate printers.json` to create a private, credential-free inventory. It contains aliases, protocols, addresses, ports and available serials. Nothing is uploaded. Keep the file private and delete it after setup.

1. Follow [Getting started](https://www.printhiv3d.com/docs/getting-started) to install Hive Link and sign in.
2. In **Printers → Import from Printer MCP**, choose the JSON file. Review matching discovered devices. Enter credentials directly in Hive Link. For unmatched devices or older builds, use manual setup. The importer does not automatically configure or transfer any device.
3. Verify live status in the [dashboard](https://app.printhiv3d.com), check camera compatibility and plan limits, then remove local pairings if desired. See [pricing](https://www.printhiv3d.com/pricing) for current terms.

The CLI suggests migration locally when adding a second or subsequent printer. No tracking is required.

## Optional usage counts

Off by default. No collector is preconfigured. Run `node dist/cli.js metrics on` to choose a trusted HTTPS origin and confirm, or `metrics off` to revoke. A nonempty `DO_NOT_TRACK` or `PRINTER_MCP_NO_TELEMETRY` suppresses reporting. The first fleet check per UTC day with consent attempts one POST to `/trpc/count`. A local daily marker prevents duplicate attempts. No retries that day, even after a network failure.

The complete payload looks like `{"saved":"3-5","connected":"2"}`. Allowed ranges are 0, 1, 2, 3–5 and 6+. No installation ID, account, alias, device identifier, job, prompt, address or error text is included. The receiver can see network metadata including the source IP. Reports measure fleet checks by range, not unique users. The service cannot identify or contact a particular user.

The optional Fastify/tRPC service is a separate install. Run `npm ci --prefix collector` then `npm --prefix collector start` with Node 24 LTS. It binds to loopback port 3000 and increments daily SQLite totals in the collector directory. For deployment, put it behind HTTPS, disable access logs at every layer, rate-limit submissions, define retention and publish the privacy notice before inviting opt-ins. Counts are unauthenticated and can be inflated. No hosted service is included.

## Verify and contribute

```sh
npm ci
npm ci --prefix collector
npm run check
npm test
npm --prefix collector test
cd spec
java -cp /path/to/tla2tools.jar tlc2.TLC -workers 2 Fleet
java -cp /path/to/tla2tools.jar tlc2.TLC -workers 2 Delegation
```

Tests use OpenSSL for temporary TLS fixtures. Set `TEST_NATIVE=1` to create, read and remove a random test credential in a separate namespace. CI pins TLC 1.7.4 by SHA-256. The two-device TLA+ model checks binding, consent, daily attempt limits and disjoint pending/completed reads. It abstracts fresh identity allocation, an atomic daily claim and credential lookup. It does not prove the TypeScript, TLS implementation, operating system or hardware correct.

Public MIT components include [mqtt](https://github.com/PrintHive/mqtt), [lanscout](https://github.com/PrintHive/lanscout) and [bambu-models](https://github.com/PrintHive/bambu-models). Keep the production app, accounts and private workspace packages out of this dependency tree. See [release notes](RELEASE.md) for remaining verification.
