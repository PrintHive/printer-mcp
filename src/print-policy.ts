// Small pure decision functions shared with the executable tla-ts models.
export function ticketFresh(ageMs: number) {
  return ageMs >= 0 && ageMs <= 45000;
}

export function canIssueTicket(
  writes: boolean,
  local: boolean,
  form: boolean,
  busy: boolean,
  unchanged: boolean,
) {
  return writes && local && form && !busy && unchanged;
}

export function profileSelection(
  set: boolean,
  printer: boolean,
  filaments: boolean,
  processProfile: boolean,
) {
  return set
    ? !printer && !filaments && !processProfile
    : printer && filaments && processProfile;
}

export function sliceProjectAllowed(
  sameDigest: boolean,
  hasMachine: boolean,
  scripts: boolean,
  presliced: boolean,
  defects: boolean,
) {
  return sameDigest && hasMachine && !scripts && !presliced && !defects;
}

export function spoolMatches(
  material: boolean,
  color: boolean,
  occupied: boolean,
) {
  return material && color && occupied;
}
