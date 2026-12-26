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

### Choose where to slice

Ask “Show my slicing options” to call `slice_options`. Pick a provider for each run. A saved key only indicates local setup. The server never switches providers on failure or forwards local model files to a service.

| Choice | Source | Result |
| --- | --- | --- |
| Local (default) | Audited Bambu Studio project on this machine | `bambu_slice` writes a local sliced archive |
| Print Hive CloudSlice | STL or 3MF already in your Print Hive library | `slice_submit` with `cloudslice` returns a request ID |
| SliceLab (experimental) | Source ID from a running isolated Print Hive lab | `slice_submit` with `slicelab` returns a lab request ID. A stub executor may simulate completion. |

**CloudSlice.** In your Print Hive account, create an organization API key with read and Library write (`models:write`) access. See [Print Hive MCP authentication](https://www.printhiv3d.com/docs/mcp). Run `node dist/cli.js slice-connect cloudslice` in your own terminal and enter it at the hidden prompt. This connection uses `https://api.printhiv3d.com/v1/mcp`. The existing Observer connection cannot create slices and retains its original permissions.

**SliceLab.** Start your isolated lab separately with its MCP server on `http://127.0.0.1:13042/v1/mcp`. Run `node dist/cli.js slice-connect slicelab` with that lab's own temporary MCP key. Never enter a production key here. Use only lab fixtures. A loopback endpoint can still dispatch compute elsewhere depending on the lab configuration. Check the executor before submitting.

The keys occupy separate OS keyring entries. Keep them out of prompts, environment variables and command arguments. Only connect trusted clients. Any client running this server as your OS user can use saved slicing access. Remove it with `node dist/cli.js slice-forget cloudslice` or `node dist/cli.js slice-forget slicelab` and revoke the corresponding key at its issuer. These options work without a local model directory or Bambu Studio installation.

Try “Use CloudSlice to find bracket.3mf in my library. Show me compatible P1S profiles for PLA. Ask before using compute.” For the lab, specify SliceLab and a lab source ID instead.

1. `slice_sources` lists recent CloudSlice library files, optionally filtered by model ID. Upload missing files in Print Hive first.
2. Use a saved profile set or call `slice_profiles` for the selected provider and engine (`bambu_studio` or `orca_slicer`). Choose a printer first, then filter filament and process profiles by printer profile ID.
3. Review the source, provider, engine, profiles and possible compute usage. Only after approval, call `slice_submit` with `confirm: true`. Confirmation is supplied by the MCP client. Enable client-side approval for this tool.
4. Call `slice_status` with the same provider and request ID for progress, quality and the output file ID. If submission was interrupted, check recent requests with the source file ID before retrying. Inspect completed output in the provider. No slicing tool queues or starts a print.

### Model preflight, AMS and local Bambu Studio slicing

Ask “What is loaded in studio-1’s AMS?” with a paired Bambu printer. `ams_inventory` reads occupied standard four-tray units A1 through D4. `ams_plan` validates an explicit mapping using supplied inventory, material, requested RGB and optional required and remaining grams. A percentage alone cannot establish supply in grams.

For model tools, create a dedicated folder for trusted projects. Add an `env` entry to the local printer-mcp server configuration, replacing the example path, and restart the client.

```json
{
  "env": {
    "PRINTER_MCP_MODEL_DIR": "/absolute/path/to/approved-models",
    "PRINTER_MCP_ENABLE_SLICING": "1"
  }
}
```

Omit the second variable for inspection only. Anyone using this server can inspect supported files in that folder and, if enabled, run local slices. Keep downloads and unrelated files out of it. Model geometry stays local. Your AI client receives summaries including profile, dimensions, fingerprint and filament data.

1. Ask “Audit bracket.3mf and explain the mesh and stability warnings.” `model_audit` checks binary or ASCII STL in millimeters and 3MF build geometry including nested components, units and transforms. It reports open edges, degeneracy, duplicates, winding, bed contact and steep overhangs. It estimates center of mass and tipping for a single uniform solid. Rectangular profile bed and exclusion checks use the whole project's bounding box. Review separate plates, modifiers, supports, collisions, wall thickness, strength and adhesion in Studio. These estimates cannot certify printability.
2. Ask “Match bracket.3mf to studio-1’s loaded AMS trays.” `ams_project_plan` matches all configured project filaments, including potentially unused ones, to distinct loaded slots by exact material and RGB. Review the proposed assignment in Studio. No tool changes spools, edits the project, or programs a printer.
3. Ask “Slice plate 1 of bracket.3mf locally and report time, grams and warnings.” `bambu_slice` requires a locally installed Bambu Studio, a trusted unsliced Studio project with a printer profile and the SHA-256 from the audit. It rechecks the same bytes, rejects project post-processing and topology defects, and slices one plate. For an exact stock single-nozzle Bambu profile (0.2, 0.4, 0.6 or 0.8 mm) with no declared machine overrides, it loads the matching installed machine preset, including startup and shutdown commands. Process and filament settings come from the project. Custom, multi-nozzle or unidentified machines keep their embedded settings and return a warning. If a matching stock preset cannot be loaded, slicing stops. After reviewing the project’s startup commands, use `machineProfile: "embedded"` to keep the project settings explicitly. The result is a fresh file under `slices/` in the configured folder. The result identifies the machine profile source. Slicer versions and startup routines can change estimates even when the model and layer count match. Inspect the result manually. Nothing is uploaded or printed.

Set `PRINTER_MCP_BAMBU_STUDIO` to the absolute executable path for a nonstandard installation. The local CLI runs under your account in a temporary directory with a limited environment. It is not a sandbox. Only use projects you trust. The timeout is 150 seconds. Set the client's tool timeout higher for large jobs.

Use a single filename without directories or links. Limits are 32 MiB per file, 512 ZIP entries, 64 MiB expanded and 200,000 triangles. For STL slicing, first choose the printer and filament profiles in Studio and save a project. Standard 3MF model paths are expected. Unsupported formats and missing geometry can prevent inspection.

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

### Filament discovery preview

For local stdio search run `node dist/cli.js filament-connect` to save a
read-scoped Print Hive API key in your OS keyring. Use `serve --filaments`
to opt in. Run `filament-forget` to remove it. Keep keys out of chat. Organization-specific names and SKUs may be visible to your AI client. The optional `find_filament` tool sends product terms to Print Hive's
`GET /v1/filaments/search`. It filters the first 50 results in catalog order.
A partial page search can miss matches. Requested HEX is shown for comparison
only. Finish, weight, compatibility and offers may be unknown. The tool does
not assign inventory, edit printer settings or move filament.

For an offline example run `npm ci && npm run build`, then configure the MCP
client to launch `node /absolute/path/to/dist/discovery-demo.js`. This separate
server uses invented products and has no printer connection. Add the argument
`--allow-simulated-assignment` to enable a process-local inventory simulation.
Ask “Find a 1 kg matte purple PLA close to #663399 and assign it to my printer's
AMS slot A2.” Select Demo Iris and preview the fixture spool assignment. Confirm
only after reviewing the preview, then read A2. Restart to reset the fixture.

For a local filtering check download at least 100 swatches from the
[FilamentColors.xyz API](https://filamentcolors.xyz/api/swatch/) (pages 1–8,
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). Run
`node scripts/evaluate-discovery.mjs pages/*.json`. The script projects
swatch records into catalog fields and searches by their own attributes.
It measures self-retrieval, not independent color quality or live seller stock.

Discovery reporting requires both the existing metrics opt-in and
`PRINTER_MCP_DISCOVERY_METRICS=1`. Each successful live search sends one
aggregate event to the configured collector. Choosing a product sends its original result position as a bucket (1, 2, 3–5, or 6+). Only allowlisted material,
brand, color and finish categories, whether HEX was requested, result count
bucket and pagination status are included. No prompts, HEX values, URLs, SKU,
printer names or account IDs are sent. Set `DO_NOT_TRACK=1`, remove the
discovery flag or run `metrics off` to stop. Simulations never report.
From the collector directory run `node server.ts coverage` to see demand
and misses over 30 UTC days. The collector purges older counts at startup
and daily. A zero-result partial search is inconclusive. Reports are
unauthenticated counts and cannot establish purchases or unique users.

For the interactive MCP Apps prototype launch `node /absolute/path/to/dist/filament/cli.js`.
This is a separate sample scenario with Tessel Royal Violet and an occupied
A2 on studio-1. Set `FILAMENT_DISCOVERY_SIMULATE=1` to preview a metadata
change and confirm through the client form or the explicit sample-only checkbox. The card
changes only its session copy. It leaves observed PETG and inventory intact.
All products, illustrations, fit checks, stock and prices are simulated.
Compare the swatches visually. The options are in catalog order within fit
groups. No color distance is calculated. The card and the empty-slot text
fixture above are independent and never access a printer.
