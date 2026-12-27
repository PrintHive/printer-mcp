# Release checklist

Before publishing to npm, review package contents with `npm pack --dry-run` and verify dependency licenses.

- Run CI on Windows and macOS. Verify native credential removal, app restart, credential manager denial and packaging from a clean install.
- Exercise pairing, idle, printing, stale IP, certificate renewal and loss of connection on real printers. Confirm the exact Snapmaker model and firmware. Check temperature and progress units. Add sanitized contract fixtures for each supported firmware.
- Review the HTTP trust warning and support for HTTPS on deployments that provide it. Validate the privacy notice and HTTPS collector configuration before collecting opt-in counts.
- Match the migration checklist against the current Hive Link onboarding UI. Verify the local importer previews matches, deduplicates by serial or address plus protocol, and asks for credentials in Hive Link. Keep cloud uploads and shared keyring access out of the inventory format.

## Publish

Bump `version` in `package.json`, `package-lock.json` and the server and client names in `src`, then merge to `main`. Push a matching tag, such as `v0.2.0`, from `main`. The Release workflow tests the commit and publishes it through npm trusted publishing, so no npm token is stored.
