const finishes = { matte: "Matte", standard: "Standard", silk: "Silk" };
const fits = {
  compatible: "Fits this AMS",
  check: "Check AMS fit",
  incompatible: "Does not fit this AMS",
  unknown: "AMS fit unknown",
};
const weight = (g) =>
  g == null
    ? "Weight not listed"
    : g >= 1000
      ? Number((g / 1000).toFixed(2)) + " kg"
      : g + " g";
const cap = (s) => s[0].toUpperCase() + s.slice(1);

export function mount(app, doc) {
  const $ = (id) => doc.getElementById(id);
  // Catalog and printer strings are untrusted, so they only become text nodes.
  function el(tag, props = {}, ...children) {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "style") Object.assign(node.style, v);
      else if (k in node) node[k] = v;
      else node.setAttribute(k, v);
    }
    node.append(...children.filter((c) => c != null && c !== false));
    return node;
  }
  let data,
    images = {},
    focus,
    chosen,
    plan,
    ticket,
    busy = false,
    closed = false,
    search = 0,
    preview = 0;
  const compared = new Set();
  const target = { printer: null, slot: null };
  const all = () => (data ? [...data.matches, ...data.near] : []);
  const find = (id) => all().find((c) => c.id === id);
  const say = (text) => {
    $("message").textContent = text ?? "";
  };
  // Assignment results sit beside the assignment, not at the top of the card.
  const report = (text) => {
    $("outcome").textContent = text ?? "";
  };
  const call = (tool, args) =>
    app.callServerTool({ name: "discovery_" + tool, arguments: args });
  const money = (minor, currency) =>
    new Intl.NumberFormat(undefined, { style: "currency", currency }).format(
      minor / 100,
    );
  const price = (c) =>
    c.offer ? money(c.offer.priceMinor, c.offer.currency) : "Price unavailable";
  const perKg = (c) =>
    c.offer?.perKgMinor != null
      ? money(c.offer.perKgMinor, c.offer.currency) + " per kg"
      : "";
  const checked = (c) =>
    c.offer &&
    (c.offer.stale ? "Old price, checked " : "Checked ") +
      new Date(c.offer.checkedAt).toLocaleDateString();
  const pair = (c, labels) =>
    el(
      "div",
      { className: "pair" },
      ...[
        data.query.hex,
        ...(c.swatches?.length ? c.swatches : [c.color.hex]),
      ].map((hex, i) =>
        el(
          "div",
          { style: { backgroundColor: hex ?? "transparent", display: "grid" } },
          labels &&
            el("span", {}, (i ? "Filament " : "Target ") + (hex ?? "unknown")),
        ),
      ),
    );
  const fact = (name, value, ...notes) =>
    el(
      "div",
      {},
      el("dt", {}, name),
      el(
        "dd",
        {},
        value,
        ...notes.filter(Boolean).map((n) => el("small", {}, n)),
      ),
    );
  // One color is often sold in several sizes, so control names carry the size.
  const full = (c) =>
    c.brand + " " + c.color.name + ", " + weight(c.netWeightGrams);
  const spec = (c) =>
    [
      c.finish ? finishes[c.finish] : "Finish not listed",
      c.material,
      weight(c.netWeightGrams),
    ].join(" · ");

  function compareButton(c) {
    const on = compared.has(c.id);
    return el(
      "button",
      {
        type: "button",
        "aria-pressed": String(on),
        "aria-label": "Compare " + full(c),
        disabled: !on && compared.size >= 3,
        onclick: () => {
          if (on) compared.delete(c.id);
          else compared.add(c.id);
          draw();
        },
      },
      on ? "✓ Compare" : "Compare",
    );
  }
  function drawLead() {
    const c = find(focus);
    if (!c)
      return $("lead").replaceChildren(
        el(
          "section",
          {},
          el("h3", {}, "No filament matches"),
          el(
            "p",
            { className: "muted" },
            "Refine the color, size or price to see more.",
          ),
        ),
      );
    const picture = Object.hasOwn(images, c.id) ? images[c.id] : undefined;
    const badge = data.near.includes(c)
      ? c.misses[0]
      : c === data.matches[0]
        ? data.query.sort === "price"
          ? "Lowest price that matches"
          : "Catalog option"
        : "Match";
    $("lead").replaceChildren(
      pair(c, true),
      el(
        "section",
        {},
        el(
          "div",
          { className: "leadbody" },
          picture
            ? el(
                "figure",
                {},
                el("img", {
                  src: picture.src,
                  alt: c.brand + " " + c.color.name + " spool",
                }),
                picture.kind === "illustration" &&
                  el("figcaption", {}, el("small", {}, "Illustration")),
              )
            : el("small", {}, "No image"),
          el(
            "div",
            {},
            el("small", {}, badge),
            el("h2", {}, c.brand + " " + c.color.name),
            el("p", { className: "muted" }, c.name),
            el("p", {}, spec(c)),
          ),
        ),
        el(
          "dl",
          { className: "facts" },
          fact(
            "Color",
            c.swatches?.join(", ") || c.color.hex || "Unknown",
            "Visual comparison only",
          ),
          fact(
            "Price",
            el("span", { className: "price" }, price(c)),
            perKg(c),
            c.offer?.retailer,
            checked(c),
          ),
          fact("Confidence", cap(c.confidence.level), ...c.confidence.reasons),
          fact(
            "AMS fit",
            fits[c.compatibility.verdict],
            ...c.compatibility.checks
              .filter((x) => x.level !== "ok")
              .map((x) => x.text),
          ),
        ),
        el(
          "div",
          { className: "actions" },
          el(
            "button",
            {
              type: "button",
              id: "choose",
              className: "primary",
              disabled: busy || chosen === c.id,
              onclick: () => choose(c.id),
            },
            chosen === c.id ? "✓ Chosen" : "Choose this filament",
          ),
          compareButton(c),
          c.offer?.url &&
            el(
              "button",
              { type: "button", onclick: () => open(c.offer.url) },
              "View at " + c.offer.retailer + " ↗",
            ),
        ),
      ),
    );
  }
  async function open(url) {
    try {
      if ((await app.openLink({ url }))?.isError) throw Error();
    } catch {
      say("Your client did not open the link: " + url);
    }
  }
  function row(c) {
    return el(
      "div",
      { className: "row" },
      el(
        "button",
        {
          type: "button",
          className: "pick",
          "aria-label": "Show " + full(c),
          onclick: () => {
            focus = c.id;
            draw();
            $("choose")?.focus();
          },
        },
        pair(c),
        el(
          "span",
          {},
          c.brand + " " + c.color.name,
          el(
            "small",
            {},
            [c.color.hex, fits[c.compatibility.verdict], ...c.misses].join(
              " · ",
            ),
          ),
        ),
        el("span", {}, price(c)),
      ),
      compareButton(c),
    );
  }
  function drawList() {
    const group = (title, items) => {
      const rest = items.filter((c) => c.id !== focus);
      return rest.length
        ? [el("h3", { className: "rowhead" }, title), ...rest.map(row)]
        : [];
    };
    $("list").replaceChildren(
      ...group("Also matches", data.matches),
      ...group("One difference from your request", data.near),
    );
  }
  function drawCompare() {
    const items = [...compared].map(find).filter(Boolean);
    $("compare").hidden = items.length === 0;
    const line = (name, value) => [
      el("dt", {}, name),
      ...items.map((c) => el("dd", {}, value(c))),
    ];
    $("compare").replaceChildren(
      el("h3", {}, "Compare"),
      items.length === 1
        ? el("p", { className: "muted" }, "Add one or two more to compare.")
        : el(
            "dl",
            {
              className: "cmp",
              style: {
                gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))`,
              },
            },
            ...line("Filament", (c) => c.brand + " " + c.color.name),
            ...line("Target and filament", (c) => pair(c)),
            ...line(
              "Swatch",
              (c) => c.swatches?.join(", ") || c.color.hex || "Unknown",
            ),
            ...line("Finish", (c) => finishes[c.finish] ?? "Not listed"),
            ...line("Size", (c) => weight(c.netWeightGrams)),
            ...line("Price", price),
            ...line("Per kg", (c) => perKg(c) || "—"),
            ...line("Retailer", (c) => c.offer?.retailer ?? "—"),
            ...line("Confidence", (c) => cap(c.confidence.level)),
            ...line("AMS fit", (c) => fits[c.compatibility.verdict]),
          ),
    );
  }
  const options = (values, selected) =>
    values.map(([value, text]) =>
      el("option", { value, selected: value === String(selected ?? "") }, text),
    );
  const field = (text, control) => el("label", {}, text, control);
  const described = (d) =>
    d ? [d.label, d.material, d.hex].filter(Boolean).join(" · ") : null;

  function drawAssign() {
    const c = find(chosen);
    $("assign").hidden = !c;
    if (!c) return;
    if (data.catalog) {
      $("assign").textContent =
        "Selected for comparison only. No inventory or printer changes.";
      return;
    }
    const slots =
      data.printers.find((p) => p.name === target.printer)?.slots ?? [];
    let done = false;
    const pick = (name, values) =>
      el(
        "select",
        {
          id: "target-" + name,
          disabled: busy,
          onchange: (e) => {
            target[name] = e.target.value || null;
            if (name === "printer") {
              target.slot = null;
              // AMS fit depends on the printer, so the results change too.
              void refine();
            } else void review();
          },
        },
        ...options(
          [["", "Choose"], ...values.map((v) => [v, v])],
          target[name],
        ),
      );
    const nodes = [
      el("h3", {}, "Assign " + c.brand + " " + c.color.name),
      el(
        "div",
        { className: "where" },
        field(
          "Printer",
          pick(
            "printer",
            data.printers.map((p) => p.name),
          ),
        ),
        field("AMS slot", pick("slot", slots)),
      ),
    ];
    if (plan) {
      const { spools } = plan.inventory;
      const { recorded, simulated } = plan.metadata;
      done =
        JSON.stringify(simulated) === JSON.stringify(plan.metadata.proposed);
      const load = {
        present:
          "Printer reports " +
          (described(plan.load.observed) ?? "filament of unknown type"),
        empty: "Printer reports an empty slot",
        unknown: "Printer has not reported this slot",
      }[plan.load.presence];
      nodes.push(
        el(
          "dl",
          { className: "ledger" },
          fact(
            "Selection",
            described(plan.selection),
            "Chosen in this card only",
          ),
          fact(
            "Inventory",
            spools == null
              ? "Stock unknown"
              : spools
                ? spools + (spools === 1 ? " spool" : " spools") + " on hand"
                : "None on hand",
            "Choosing or assigning does not buy or use stock",
          ),
          fact(
            plan.slot + " metadata",
            "Recorded: " + (described(recorded) ?? "nothing"),
            simulated
              ? "Simulated: " + described(simulated)
              : "Would become: " + described(plan.metadata.proposed),
          ),
          fact(
            plan.slot + " loaded filament",
            load,
            "Metadata does not load filament. Someone must change the spool.",
          ),
        ),
        el(
          "p",
          { className: "note" },
          [...plan.blockers, ...plan.warnings].join("\n"),
        ),
      );
      if (plan.canSimulate && plan.inlineConfirmation && !done) {
        nodes.push(
          el(
            "label",
            {},
            el("input", {
              type: "checkbox",
              id: "confirm-sample",
              disabled: busy,
              onchange: (e) => {
                $("simulate").disabled = !e.target.checked;
              },
            }),
            " Confirm simulated metadata for " +
              plan.slot +
              " only. Inventory and loaded material stay unchanged.",
          ),
        );
      }
      if (plan.canSimulate)
        nodes.push(
          el(
            "button",
            {
              type: "button",
              id: "simulate",
              className: "primary",
              disabled: busy || done || plan.inlineConfirmation,
              onclick: simulate,
            },
            done
              ? "✓ Simulated in " + plan.slot
              : "Simulate assignment to " + plan.slot,
          ),
        );
      else
        nodes.push(
          el(
            "p",
            { className: "muted", id: "why" },
            plan.blockers.length
              ? "This filament cannot be assigned to " + plan.slot + "."
              : (plan.readOnlyReason ?? "Another confirmation is open."),
          ),
        );
    } else if (!target.printer || !target.slot)
      nodes.push(
        el(
          "p",
          { className: "muted" },
          "Choose a printer and slot to preview the assignment.",
        ),
      );
    $("assign").replaceChildren(...nodes);
  }
  function drawRefine() {
    const q = data.query;
    const uniq = (list, value) => [
      ...new Set([...list, value].filter((x) => x != null)),
    ];
    const select = (name, values) =>
      el("select", { name }, ...options(values, q[name]));
    $("refine").replaceChildren(
      field(
        "Target color",
        el("input", { type: "color", name: "hex", value: q.hex.toLowerCase() }),
      ),
      field(
        "Material",
        select(
          "material",
          uniq(["PLA", "PETG", "ABS", "ASA", "TPU"], q.material).map((m) => [
            m,
            m,
          ]),
        ),
      ),
      field(
        "Finish",
        select("finish", [["", "Any"], ...Object.entries(finishes)]),
      ),
      field(
        "Size",
        select("netWeightGrams", [
          ["", "Any"],
          ...uniq([250, 500, 750, 1000, 2000, 3000], q.netWeightGrams)
            .sort((a, b) => a - b)
            .map((g) => [String(g), weight(g)]),
        ]),
      ),
      field(
        "Brand",
        select("brand", [
          ["", "Any"],
          ...uniq(data.brands, q.brand).map((b) => [b, b]),
        ]),
      ),
      field(
        "Max price (" + q.currency + ")",
        el("input", {
          type: "number",
          name: "maxPrice",
          min: "0.01",
          max: "10000",
          step: "0.01",
          placeholder: "Any",
          value: q.maxPrice ?? "",
        }),
      ),
      field(
        "Sort",
        select("sort", [
          ["match", "Catalog order"],
          ["price", "Lowest price per kg"],
        ]),
      ),
    );
  }
  // Redrawing replaces the focused control, so return focus to its successor.
  function keepFocus(redraw) {
    const was = doc.activeElement;
    const key = (n) => n.id || n.name || n.getAttribute("aria-label");
    const wanted = was && was !== doc.body && key(was);
    redraw();
    if (wanted && !was.isConnected)
      [...doc.querySelectorAll("button, select, input")]
        .find((n) => key(n) === wanted && !n.disabled)
        ?.focus({ preventScroll: true });
  }
  const draw = () => keepFocus(paint);
  function paint() {
    if (!data) return;
    const q = data.query;
    $("source").textContent = data.source.sample
      ? "Sample data"
      : data.source.label;
    $("request").replaceChildren(
      el("span", { className: "dot", style: { background: q.hex } }),
      " " +
        [
          [q.finish && finishes[q.finish], q.material]
            .filter(Boolean)
            .join(" "),
          q.netWeightGrams && weight(q.netWeightGrams),
          q.brand,
          q.hex && "target " + q.hex.toUpperCase(),
          q.maxPrice && "up to " + money(q.maxPrice * 100, q.currency),
        ]
          .filter(Boolean)
          .join(" · "),
      target.printer &&
        el(
          "small",
          {},
          " → " + [target.printer, target.slot].filter(Boolean).join(" / "),
        ),
    );
    $("toggle").disabled = false;
    drawLead();
    drawList();
    drawCompare();
    drawAssign();
    $("foot").textContent = [
      data.source.sample &&
        "Sample catalog. These are not real products, prices or retailers.",
      data.hidden &&
        data.hidden +
          (data.hidden === 1 ? " other result does" : " other results do") +
          " not fit your request or this list.",
      "Prices exclude shipping and tax. Screens show color differently.",
    ]
      .filter(Boolean)
      .join(" ");
  }
  function render(result) {
    if (closed) return;
    if (result.isError || !result.structuredContent) {
      say(
        result.content?.[0]?.text ||
          "Filament search is unavailable. Try again.",
      );
      if (!data) $("source").textContent = "Unavailable";
      return;
    }
    data = result.structuredContent;
    if (data.products) {
      const { products, query, notice, hasMore, skipped } = data;
      const matches = products.map((p, index) => ({
        position: index + 1,
        ...p,
        brand: p.brand ?? "Brand unknown",
        color: { hex: p.swatches[0] ?? null, name: p.colorName ?? p.name },
        netWeightGrams: p.grams,
        misses: [],
        confidence: {
          level: "unverified",
          reasons: [
            p.scope === "organization"
              ? "Organization catalog"
              : "Print Hive catalog",
          ],
        },
        compatibility: { verdict: "unknown", checks: [] },
      }));
      data = {
        catalog: true,
        selectionReporting: data.selectionReporting,
        query: { ...query, hex: query.targetHex, netWeightGrams: query.grams },
        source: { label: "Print Hive catalog" },
        matches,
        near: [],
        printers: [],
        target: { printer: null, slot: null },
        notes: [
          notice,
          hasMore ? "More results exist. Narrow your search." : "",
          skipped ? skipped + " unreadable rows omitted." : "",
        ].filter(Boolean),
      };
    }
    images = result._meta?.images ?? {};
    Object.assign(target, data.target);
    say(data.notes.join("\n"));
    focus = (data.matches[0] ?? data.near[0])?.id;
    for (const id of compared) if (!find(id)) compared.delete(id);
    plan = ticket = undefined;
    report("");
    if (chosen && !find(chosen)) {
      chosen = undefined;
      say("Your chosen filament is not in these results, so it was cleared.");
      void tell("The user has no filament chosen in the filament card.");
    }
    if (data.catalog) {
      const brands = [...new Set(data.matches.map((c) => c.brand))];
      const allMatches = data.matches;
      const select = el(
        "select",
        { name: "localBrand" },
        ...options([["", "All brands"], ...brands.map((b) => [b, b])], ""),
      );
      select.onchange = (event) => {
        event.stopPropagation();
        data.matches = allMatches.filter(
          (c) => !select.value || c.brand === select.value,
        );
        compared.clear();
        focus = data.matches[0]?.id;
        chosen = undefined;
        draw();
      };
      $("refine").replaceChildren(field("Filter this page", select));
    } else keepFocus(drawRefine);
    draw();
    if (chosen && !data.catalog) void review();
  }
  async function refine() {
    const form = Object.fromEntries(new doc.defaultView.FormData($("refine")));
    const query = { currency: data.query.currency };
    for (const [k, v] of Object.entries(form))
      if (v !== "")
        query[k] = ["netWeightGrams", "maxPrice"].includes(k) ? Number(v) : v;
    if (target.printer) query.printer = target.printer;
    if (target.slot) query.slot = target.slot;
    // Only the newest search may draw, whatever order the replies arrive in.
    const mine = ++search;
    preview++;
    plan = ticket = undefined;
    keepFocus(drawAssign);
    say("Searching…");
    try {
      const result = await call("refine", query);
      if (mine === search) render(result);
    } catch {
      if (mine === search) render({ isError: true });
    }
  }
  const tell = (text) =>
    app
      .updateModelContext({ content: [{ type: "text", text }] })
      .catch(() => {});
  async function choose(id) {
    chosen = id;
    plan = ticket = undefined;
    const c = find(id);
    draw();
    $("assign").scrollIntoView?.({ block: "nearest" });
    if (data.catalog) {
      if (data.selectionReporting)
        void call("selection", { rank: c.position }).catch(() => {});
      void tell(
        "Selected catalog option " +
          c.position +
          " on the original results page. No printer or inventory change.",
      );
      return;
    }
    void tell(
      `The user chose ${c.brand} ${c.name}, ${c.color.name} (${c.id}) in the filament card. This is a selection only. It was not bought, added to inventory, assigned or loaded.`,
    );
    await review();
  }
  async function review() {
    report("");
    const mine = ++preview;
    const c = find(chosen);
    plan = ticket = undefined;
    keepFocus(drawAssign);
    if (!c || !target.printer || !target.slot) return;
    try {
      const result = await call("preview", {
        filamentId: c.id,
        material: c.material,
        printer: target.printer,
        slot: target.slot,
      });
      if (mine !== preview || closed) return;
      if (result.isError || !result.structuredContent)
        report(result.content?.[0]?.text || "Preview unavailable. Try again.");
      else {
        plan = result.structuredContent;
        ticket = result._meta?.ticket;
      }
    } catch {
      if (mine === preview)
        report("Preview unavailable. Choose the slot again.");
    }
    if (mine === preview) draw();
  }
  async function simulate() {
    if (busy || !plan) return;
    const inline = plan.inlineConfirmation;
    if (inline && !$("confirm-sample")?.checked) return;
    busy = true;
    for (const f of $("refine").elements) f.disabled = true;
    const seen = plan.revision;
    let message;
    try {
      // Tickets are short-lived. Take a new one, but only for what was shown.
      await review();
      if (plan?.revision !== seen || !ticket)
        message = "The slot or filament changed. Check the preview again.";
      else {
        report(
          inline
            ? "Updating sample metadata…"
            : "Confirm the simulation in your MCP client.",
        );
        const used = ticket;
        ticket = undefined;
        const result = await call("simulate", {
          ticket: used,
          ...(inline ? { confirmSample: true } : {}),
        });
        message = result.content?.[0]?.text;
        if (!result.isError) void tell(message);
      }
    } catch {
      message =
        "Simulation not confirmed. No printer was contacted to change anything.";
    } finally {
      busy = false;
      for (const f of $("refine").elements) f.disabled = false;
      await review();
      if (!closed && message) report(message);
      draw();
    }
  }
  $("toggle").onclick = () => {
    const show = $("refine").hidden;
    $("refine").hidden = !show;
    $("toggle").setAttribute("aria-expanded", String(show));
  };
  $("refine").onsubmit = (e) => e.preventDefault();
  $("refine").onchange = () => {
    if (!busy && $("refine").reportValidity()) void refine();
  };
  app.ontoolresult = render;
  app.onteardown = async () => {
    closed = true;
    search++;
    preview++;
    return {};
  };
  app.ontoolcancelled = () => {
    say("Search cancelled.");
  };
}
