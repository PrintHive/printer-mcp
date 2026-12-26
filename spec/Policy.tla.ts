import {
  ticketFresh,
  canIssueTicket,
  profileSelection,
  sliceProjectAllowed,
  spoolMatches,
} from "../src/print-policy.ts";
let a = false,
  b = false,
  c = false,
  d = false,
  e = false;
let age = 0;
export function toggleA() {
  a = !a;
}
export function toggleB() {
  b = !b;
}
export function toggleC() {
  c = !c;
}
export function toggleD() {
  d = !d;
}
export function toggleE() {
  e = !e;
}
export function rollback() {
  age = -1;
}
export function newRead() {
  age = 0;
}
export function boundary() {
  age = 45000;
}
export function expired() {
  age = 45001;
}
export const Fresh = () => ticketFresh(age) === (age === 0 || age === 45000);
export const Ticket = () =>
  canIssueTicket(a, b, c, d, e) === (a && b && c && !d && e);
export const Profiles = () =>
  profileSelection(a, b, c, d) ===
  ((a && !(b || c || d)) || (!a && b && c && d));
export const Preflight = () =>
  sliceProjectAllowed(a, b, c, d, e) === (a && b && !(c || d || e));
export const Tray = () => spoolMatches(a, b, c) === (a && b && c);
