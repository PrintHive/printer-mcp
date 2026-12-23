import test from "node:test";
import assert from "node:assert/strict";
import { connectCloud, cloudPrinters } from "../dist/cloud.js";
const issuer = "https://api.printhiv3d.com";
const token_endpoint = issuer + "/v1/oauth/token";
const observer = ["printers:read"];
const metadata = {
  issuer,
  token_endpoint,
  grant_types_supported: [
    "urn:workos:agent-auth:grant-type:claim",
    "urn:ietf:params:oauth:grant-type:jwt-bearer",
  ],
  agent_auth: {
    identity_endpoint: issuer + "/agent/identity",
    profiles: { observer },
    post_claim_scopes: observer,
  },
};
const uri =
  "https://app.printhiv3d.com/agent/claim?claim_attempt_token=cat_fixture";
const registration = {
  registration_id: "reg_example",
  post_claim_scopes: observer,
  claim_token: "private",
  claim: {
    verification_uri: uri,
    user_code: "123456",
    interval: 5,
    expires_in: 600,
  },
};
const token = {
  access_token: "private-access",
  token_type: "Bearer",
  scope: "printers:read",
  identity_assertion: "private-assertion",
  assertion_expires: new Date(Date.now() + 3600000).toISOString(),
};
function fake() {
  let value = null;
  return {
    getPassword: () => value,
    setPassword: (v) => {
      value = v;
    },
  };
}
test("approved Observer pairing respects delays and stores only the scoped assertion with expiry and ID", async () => {
  const entry = fake(),
    times = [],
    shown = [];
  const responses = [
    metadata,
    registration,
    { error: "authorization_pending" },
    { error: "slow_down" },
    token,
  ];
  const result = await connectCloud(
    "demo@example.com",
    (...args) => shown.push(args),
    entry,
    async (url, options) => {
      assert.equal(options.redirect, "error");
      const reply = responses.shift();
      if (reply === registration)
        assert.deepEqual(JSON.parse(options.body), {
          profile: "observer",
          client_name: "Printer MCP",
          login_hint: "demo@example.com",
          type: "service_auth",
        });
      if (url === token_endpoint)
        assert.equal(options.body.get("resource"), issuer + "/v1/mcp");
      return Response.json(reply, { status: reply.error ? 400 : 200 });
    },
    async (ms) => times.push(ms),
  );
  assert.deepEqual(shown, [[uri, "123456"]]);
  assert.deepEqual(times, [5000, 5000, 10000]);
  assert.deepEqual(JSON.parse(entry.getPassword()), {
    assertion: "private-assertion",
    expires: token.assertion_expires,
    id: "reg_example",
  });
  assert.doesNotMatch(JSON.stringify(result), /private/);
});
test("old broad discovery, untrusted URLs, refusal and scope expansion never save credentials", async () => {
  for (const replies of [
    [{ ...metadata, agent_auth: {} }],
    [
      metadata,
      {
        ...registration,
        claim: {
          ...registration.claim,
          verification_uri: "https://example.org",
        },
      },
    ],
    [metadata, registration, { error: "access_denied" }],
    [metadata, registration, { ...token, scope: "printers:write" }],
  ]) {
    const entry = fake();
    await assert.rejects(
      connectCloud(
        "demo@example.com",
        () => {},
        entry,
        async () => Response.json(replies.shift()),
        async () => {},
      ),
    );
    assert.equal(entry.getPassword(), null);
  }
});
test("hosted MCP returns only printer name, connection and state", async () => {
  const entry = fake();
  entry.setPassword(
    JSON.stringify({
      assertion: "private-assertion",
      id: "reg_example",
      expires: token.assertion_expires,
    }),
  );
  const result = await cloudPrinters(entry, async (url, init) => {
    if (String(url) === token_endpoint) return Response.json(token);
    assert.equal(String(url), issuer + "/v1/mcp");
    assert.equal(init.redirect, "error");
    assert.equal(
      new Headers(init.headers).get("authorization"),
      "Bearer private-access",
    );
    if (init.method === "GET") return new Response(null, { status: 405 });
    const req = JSON.parse(init.body);
    if (!req.id && req.id !== 0) return new Response(null, { status: 202 });
    const printer = {
      name: "Studio",
      serial_number: "hidden",
      status: "RUNNING",
      offline: false,
    };
    const result =
      req.method === "initialize"
        ? {
            protocolVersion: req.params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "fixture", version: "1" },
          }
        : {
            content: [
              { type: "text", text: JSON.stringify({ printers: [printer] }) },
            ],
          };
    if (req.method === "tools/call")
      assert.equal(req.params.name, "printers_list");
    return Response.json({ jsonrpc: "2.0", id: req.id, result });
  });
  assert.deepEqual(result, [
    { name: "Studio", connected: true, state: "RUNNING" },
  ]);
});
