import { App } from "@modelcontextprotocol/ext-apps";
import { mount } from "./card.js";
const app = new App({
  name: "Print Hive filament discovery",
  version: "0.1.0",
});
mount(app, document);
app.connect().catch(() => {
  document.getElementById("message").textContent =
    "Cannot connect. Ask for a new filament search.";
});
