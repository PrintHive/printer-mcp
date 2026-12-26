export function mount(app, doc) {
  const $ = (id) => doc.getElementById(id);
  const text = (id, v) => {
    $(id).textContent = v ?? "";
  };
  const clock = (ms) =>
    new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const temp = (v) => (Number.isFinite(v) ? Math.round(v) + " °C" : "—");
  let data,
    ticket,
    name,
    busy = false,
    closed = false,
    failed = false,
    stream = false,
    frameBusy = false,
    lastFrame = 0;
  function tick() {
    if (!data || closed) return;
    const age = Math.max(0, Math.floor((Date.now() - data.at) / 1000));
    const live = !failed && data.connected && age < 30;
    const offline = !failed && !data.connected;
    const freshness = live
      ? "Live · " + (age < 3 ? "Now" : age + "s ago")
      : offline
        ? "Offline"
        : "Stale · Last update " + clock(data.at);
    text("fresh", freshness);
    $("fresh").className = live ? "live" : "";
    for (const id of ["pause", "stop"])
      $(id).disabled = !live || busy || !ticket;
    if (stream && Date.now() - lastFrame > 5000) clearPhoto();
    if (!live) {
      $("state").className = "badge";
      text(
        "state",
        failed ? "Connection lost" : offline ? "Offline" : "Status outdated",
      );
      text("health", "");
      $("health").hidden = true;
      text(
        "connection",
        offline
          ? "Printer offline"
          : "Last known readings · refresh to check again",
      );
      text("eta", data.eta ? "Last ETA " + clock(data.eta) : "");
      text("remaining", "");
      text(
        "warning",
        data.warnings.length
          ? "Last reported alerts\n" + data.warnings.join("\n")
          : "",
      );
    }
  }
  function clearPhoto() {
    stream = false;
    $("photo").hidden = true;
    $("photo").removeAttribute("src");
    $("stage").className = "stage";
    text("mode", "Camera unavailable · retrying on refresh");
  }
  function photo(result, at, mode) {
    const img = result.content?.find(
      (x) => x.type === "image" && x.mimeType === "image/jpeg",
    );
    if (!img) {
      clearPhoto();
      return;
    }
    if (at < lastFrame) return;
    lastFrame = at;
    stream = mode === "live";
    $("photo").src = "data:image/jpeg;base64," + img.data;
    $("photo").hidden = false;
    $("stage").className = "stage video";
    if (!stream) text("mode", "Periodic still · " + clock(at));
  }
  $("photo").onerror = clearPhoto;
  function render(result) {
    if (closed) return;
    const d = result.structuredContent;
    if (result.isError || !d) {
      failed = true;
      ticket = null;
      clearPhoto();
      text(
        "message",
        result.content?.[0]?.text ||
          "Unable to refresh. Check your connection.",
      );
      $("refresh").disabled = !name || busy;
      if (!data) {
        text("fresh", "Unavailable");
        text("state", "No readings");
      }
      tick();
      return;
    }
    failed = false;
    data = d;
    name = d.name;
    ticket = result._meta?.ticket;
    text("message", "");
    text("name", "/ " + name);
    const finished = ["finish", "finished", "complete", "completed"].includes(
      d.state,
    );
    text(
      "state",
      finished ? "Finished" : d.state === "running" ? "Printing" : d.state,
    );
    $("state").className = ["printing", "running"].includes(d.state)
      ? "badge active"
      : "badge";
    text("job", d.job);
    photo(result, d.frameAt, d.camera);
    text(
      "mode",
      d.note + (d.camera === "still" ? " · " + clock(d.frameAt) : ""),
    );
    text(
      "eta",
      finished
        ? "Print complete"
        : d.eta
          ? "Done at " + clock(d.eta)
          : d.state === "idle"
            ? "Printer idle"
            : "ETA unavailable",
    );
    text(
      "remaining",
      [
        d.eta &&
          Math.max(0, Math.ceil((d.eta - Date.now()) / 60000)) + " min left",
        d.layer != null &&
          "Layer " + d.layer + (d.layers ? " of " + d.layers : ""),
      ]
        .filter(Boolean)
        .join(" · "),
    );
    const pct = d.progressPercent;
    text("percent", pct == null ? "" : Math.round(pct) + "%");
    $("bar").hidden = pct == null;
    $("bar").value = pct ?? 0;
    for (const [id, value] of Object.entries({
      health: d.health,
      connection: d.connected ? "Connected to your printer" : "Printer offline",
      model: d.model,
    })) {
      text(id, value);
      $(id).hidden = !value;
    }
    text("warning", d.warnings.join("\n"));
    text("nozzle", temp(d.nozzleC));
    text("bed", temp(d.bedC));
    text("time", "Checked " + clock(d.at));
    $("pause").hidden = !d.canPause || !ticket;
    $("stop").hidden = !d.canStop || !ticket;
    $("refresh").disabled = busy;
    tick();
    if (d.startLive) void frame(true);
  }
  const call = (tool, args = {}) =>
    app.callServerTool({
      name: "monitor_" + tool,
      arguments: { name, ...args },
    });
  async function refresh(action) {
    if (!name || busy || closed || doc.hidden) return;
    busy = true;
    $("refresh").disabled = true;
    tick();
    let message;
    try {
      if (action) {
        const token = ticket;
        ticket = null;
        text("message", "Confirm " + action + " in your MCP client.");
        try {
          message = (await call("control", { action, ticket: token }))
            .content[0].text;
        } catch {
          message = "Action unconfirmed. Check the printer before retrying.";
        }
      }
      if (!closed) render(await call("refresh"));
    } catch {
      render({ isError: true });
    } finally {
      if (message && !closed) text("message", message);
      busy = false;
      $("refresh").disabled = false;
      tick();
    }
  }
  async function frame(starting = false) {
    if ((!stream && !starting) || closed || busy || frameBusy || doc.hidden)
      return;
    const initial = data;
    frameBusy = true;
    try {
      const r = await call("frame");
      if (closed || busy || (starting ? data !== initial : !stream)) return;
      if (starting && r.isError) return;
      photo(r, r.structuredContent?.at, r.structuredContent?.mode);
      if (stream) text("mode", "Local camera · live frames");
    } catch {
      if (!starting) clearPhoto();
    } finally {
      frameBusy = false;
    }
  }
  $("refresh").onclick = () => refresh();
  for (const id of ["pause", "stop"]) $(id).onclick = () => refresh(id);
  app.ontoolresult = render;
  app.ontoolinput = ({ arguments: args }) => {
    name = args?.name;
  };
  const timers = [
    setInterval(tick, 1000),
    setInterval(refresh, 15000),
    setInterval(frame, 750),
  ];
  const show = () => {
    if (!doc.hidden) refresh();
  };
  doc.addEventListener("visibilitychange", show);
  app.onteardown = async () => {
    closed = true;
    timers.forEach(clearInterval);
    doc.removeEventListener("visibilitychange", show);
    clearPhoto();
    return {};
  };
  app.ontoolcancelled = () => app.onteardown();
}
