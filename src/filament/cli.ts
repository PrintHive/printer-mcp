#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerFilamentDiscovery, sampleProviders } from "./index.js";

const server = new McpServer({
  name: "filament-discovery-app",
  version: "0.1.0",
});
registerFilamentDiscovery(server, sampleProviders(), {
  sampleConfirmation: true,
});
await server.connect(new StdioServerTransport());
