# Printer MCP verification

Use Node 24.15 or later in the 24.x series. Work in a fresh checkout. No Print Hive production code is required.

```sh
npm ci
npm ci --prefix collector
npm run check
npm test
npm --prefix collector test
npm run verify:models
```

Set `TEST_NATIVE=1` for the temporary OS keyring round trip. Set `TLA2TOOLS_JAR` to the local TLC 1.7.4 jar to cross-check every handwritten model with Java. The runner verifies its pinned SHA-256. Without the jar the command runs only tla-ts. The CI model job runs both engines. The OS matrix also tests an installed npm tarball over stdio.

## Formal scope

| Model | Bounded checks | Implementation evidence |
| --- | --- | --- |
| Fleet | Two printers, interrupted pairing and removal, address changes, one daily consented reporting attempt | Store, CLI and collector tests |
| Delegation | One approval, claim, token exchange, membership loss and revocation | Observer and account handoff fixtures |
| Monitor | One job, a concurrent read and a single command attempt, stale ticket and local live-frame rules | MCP Apps and adapter tests, overlapping reads and clock rollback |
| Assignment | Two filaments, two trays and every compatibility relation, atomic one-to-one results | Presence bits, material, RGB, quantity and project tests |
| Slicing | One submission, provider binding, local revision, remote approval, ambiguous outcomes and local artifacts | Slicer, preflight and provider tests |
| Policy.tla.ts | Five boolean inputs crossed with four ticket age boundaries | Imports the shipped TypeScript predicates. Twelve temporary mutations must each violate the expected invariant. |

The handwritten models check abstractions. Their results depend on correct adapter readings, identity, approval signals and atomic transitions. They do not prove the transport, OS vault, geometry math, physical printer behavior or account backend. The TypeScript model checks the decision functions, not all callers. An MCP client's confirmation flag alone cannot establish human intent. Enable approval for remote compute tools in the client.

## Read-only hardware smoke test

```sh
node scripts/dogfood.mjs studio --fleet --camera --ams
```

Replace studio with a paired alias. Omit options you do not want to exercise. The fleet option contacts all saved printers. Camera mode reads actual JPEGs and can invoke the configured local watch hook. The script keeps frames and job names out of logs, disables reporting and control, and never places a job. Set `TEST_PRINTER_CLI` to the installed CLI path to verify the packed build. Check the monitor separately in an MCP Apps client.

## Release checks outside the models

- Pair, restart, deny keyring access, reconnect and remove an expendable pairing on each supported OS. Check Bambu LAN, Moonraker, PrusaLink and OctoPrint on physical devices with their own firmware. Record versions and redact identifiers.
- For control tests use a supervised disposable job. Verify rejection, explicit pause, state refresh and separately confirmed cancellation. Never test on someone else's print.
- Use a test organization for approval, revocation and migration import. Verify the local export contains only the documented metadata and cannot overwrite files.
- Use a trusted 3MF and known AMS inventory. Confirm both a mismatch and an exact match. Compare the local slice summary to the archive's G-code header. Review the result manually.
- Verify CloudSlice against a test library only after approval for compute. Record provider, source, profile selection, quality and output availability. Validate SliceLab with its isolated key and record whether the executor was simulated. Neither test should dispatch a print.
