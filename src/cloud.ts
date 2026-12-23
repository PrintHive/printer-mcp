import { Entry } from "@napi-rs/keyring";
import { z } from "zod";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const issuer = "https://api.printhiv3d.com";
const resource = issuer + "/v1/mcp";
const tokenEndpoint = issuer + "/v1/oauth/token";
const claimGrant = "urn:workos:agent-auth:grant-type:claim";
const assertionGrant = "urn:ietf:params:oauth:grant-type:jwt-bearer";
const observer = z.tuple([z.literal("printers:read")]);
const discovery = z.object({
  issuer: z.literal(issuer),
  token_endpoint: z.literal(tokenEndpoint),
  grant_types_supported: z
    .array(z.string())
    .refine((x) => [claimGrant, assertionGrant].every((g) => x.includes(g))),
  agent_auth: z.object({
    identity_endpoint: z.literal(issuer + "/agent/identity"),
    profiles: z.object({ observer }),
    post_claim_scopes: observer,
  }),
});
const receipt = z.object({
  claim_token: z.string().min(1),
  post_claim_scopes: observer,
  registration_id: z.string().regex(/^reg_[\w-]+$/),
  claim: z.object({
    verification_uri: z
      .string()
      .regex(
        /^https:\/\/app\.printhiv3d\.com\/agent\/claim\?claim_attempt_token=cat_[A-Za-z0-9_-]+$/,
      ),
    user_code: z.string().regex(/^\d{6}$/),
    interval: z.number().int().min(1).max(60),
    expires_in: z.number().int().min(1).max(600),
  }),
});
const access = z.object({
  access_token: z.string().min(1),
  scope: z.literal("printers:read"),
  token_type: z.literal("Bearer"),
});
const saved = z.object({
  assertion: z.string().min(1),
  expires: z.iso.datetime(),
  id: z.string().regex(/^reg_[\w-]+$/),
});
export const cloudEntry = () =>
  new Entry("com.hiv3d.printer-mcp.cloud", "observer");
const options = (): RequestInit => ({
  redirect: "error",
  signal: AbortSignal.timeout(12000),
  cache: "no-store",
});
async function grant(send: typeof fetch, body: Record<string, string>) {
  const res = await send(tokenEndpoint, {
    ...options(),
    method: "POST",
    body: new URLSearchParams({ ...body, resource }),
  });
  const data: unknown = await res.json();
  if (res.ok) return { kind: "issued" as const, data };
  const pending = z
    .object({ error: z.enum(["authorization_pending", "slow_down"]) })
    .parse(data);
  if (res.status !== 400) throw Error();
  return { kind: pending.error };
}

// Called only after the human confirms email submission in the CLI or an interactive client prompt.
export async function connectCloud(
  email: string,
  show: (link: string, code: string) => void | Promise<void>,
  entry: Pick<Entry, "getPassword" | "setPassword"> = cloudEntry(),
  send = fetch,
  sleep = delay,
  signal?: AbortSignal,
) {
  if (entry.getPassword()) throw Error("First disconnect the previous agent");
  const metadata = await send(
    issuer + "/.well-known/oauth-authorization-server",
    options(),
  );
  if (!metadata.ok) throw Error();
  discovery.parse(await metadata.json());
  const started = Date.now();
  const res = await send(issuer + "/agent/identity", {
    ...options(),
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      type: "service_auth",
      profile: "observer",
      client_name: "Printer MCP",
      login_hint: z.email().parse(email),
    }),
  });
  if (!res.ok) throw Error();
  const registration = receipt.parse(await res.json());
  const { claim } = registration;
  await show(claim.verification_uri, claim.user_code);
  let interval = claim.interval;
  const deadline = started + claim.expires_in * 1000;
  while (Date.now() < deadline) {
    await sleep(interval * 1000, undefined, { signal });
    if (Date.now() >= deadline) break;
    const response = await grant(send, {
      grant_type: claimGrant,
      claim_token: registration.claim_token,
    });
    if (response.kind === "slow_down") interval += 5;
    if (response.kind !== "issued") continue;
    const token = access
      .extend({
        identity_assertion: z.string().min(1),
        assertion_expires: z.iso.datetime(),
      })
      .parse(response.data);
    const record = saved.parse({
      assertion: token.identity_assertion,
      expires: token.assertion_expires,
      id: registration.registration_id,
    });
    if (Date.parse(record.expires) <= Date.now()) throw Error();
    signal?.throwIfAborted();
    if (entry.getPassword()) throw Error();
    entry.setPassword(JSON.stringify(record));
    return { connection: record.id.slice(-6), expires: record.expires };
  }
  throw Error("Approval timed out");
}

export function cloudSummary(data: unknown) {
  const parsed = z
    .object({
      printers: z
        .array(
          z.object({
            name: z.string().max(200),
            offline: z.boolean(),
            status: z.string().nullable().optional(),
          }),
        )
        .max(200),
    })
    .parse(data);
  return parsed.printers.map((p) => ({
    name: p.name,
    connected: !p.offline,
    state: p.offline ? null : (p.status ?? null),
  }));
}
export async function cloudPrinters(
  entry: Pick<Entry, "getPassword"> = cloudEntry(),
  send = fetch,
) {
  const record = saved.parse(JSON.parse(entry.getPassword() ?? "null"));
  if (Date.parse(record.expires) <= Date.now()) throw Error();
  const result = await grant(send, {
    grant_type: assertionGrant,
    assertion: record.assertion,
  });
  if (result.kind !== "issued") throw Error();
  const token = access.parse(result.data);
  const client = new Client({ name: "printer-mcp", version: "0.2.0" });
  const transport = new StreamableHTTPClientTransport(new URL(resource), {
    requestInit: {
      redirect: "error",
      headers: { authorization: "Bearer " + token.access_token },
    },
    fetch: async (url, init) => {
      if (String(url) !== resource) throw Error();
      return send(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.any([
          AbortSignal.timeout(15000),
          ...(init?.signal ? [init.signal] : []),
        ]),
      });
    },
  });
  try {
    await client.connect(transport);
    const response = await client.callTool({
      name: "printers_list",
      arguments: { limit: 200 },
    });
    if (response.isError) throw Error();
    const first = z
      .array(z.object({ type: z.literal("text"), text: z.string() }))
      .parse(response.content)[0];
    return cloudSummary(response.structuredContent ?? JSON.parse(first.text));
  } finally {
    await client.close();
  }
}
