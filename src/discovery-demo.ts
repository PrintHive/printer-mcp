import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerDiscovery } from "./discovery.js";
const server = new McpServer({ name: "filament-simulation", version: "0.1.0" });
registerDiscovery(
  server,
  "simulation",
  process.argv.includes("--allow-simulated-assignment") &&
    process.env.PRINTER_MCP_HOSTED !== "1",
);
await server.connect(new StdioServerTransport());
