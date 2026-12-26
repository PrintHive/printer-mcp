import { App } from "@modelcontextprotocol/ext-apps";
import { mount } from "./monitor.js";
const app = new App({ name: "Print Hive monitor", version: "1.0.0" });
mount(app, document);
app.connect().catch(() => {
  document.getElementById("message").textContent =
    "Cannot connect. Ask for a new printer check.";
});
