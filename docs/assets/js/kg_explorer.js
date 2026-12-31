/**
 * Filters and part popups for the PyVis knowledge graph (see scripts/build_kg_explorer.py).
 *
 * The page calls kgExplorer.views() for the data it hands to vis-network, so that unchecking a
 * box can take nodes out of the drawing, and kgExplorer.start() once the network exists.
 */
const kgExplorer = (() => {
  const ROOT = "lr:Part";
  const PORTS = "lr:PortType";
  const GROUPS = [
    { root: "lr:ControllerHub", name: "Controller Hub", color: "#d95f02", locked: true },
    { root: "lr:Actuator", name: "Actuators", color: "#e7298a", locked: true },
    { root: "lr:Sensor", name: "Sensors", color: "#1b9e77", locked: true },
    { root: "lr:Transmission", name: "Transmission", color: "#e6ab02" },
    { root: "lr:KinematicLink", name: "Kinematic Links", color: "#3b6fb6" },
    { root: "lr:JointConnector", name: "Joint Connectors", color: "#8e5fb5" },
    { root: ROOT, name: "Other", color: "#8c8c8c" },
    { root: PORTS, name: "Port Types", color: "#2b2b2b", diamond: true },
  ];

  const details = JSON.parse(document.querySelector("#kg-parts").textContent);
  const embedded = window.parent !== window;
  document.body.classList.toggle("kg-embedded", embedded); // The page around it has its own menu.
  const element = (tag, properties = {}, ...children) => {
    const made = Object.assign(document.createElement(tag), properties);
    made.append(...children);
    return made;
  };

  let nodes, nodeView, edgeView, network;
  const parents = new Map(); // class -> direct superclasses
  const typeOf = new Map(); // part or port type -> its class
  const shown = new Set(); // checked classes and port types
  const boxes = new Map(); // class or port type -> its checkbox

  // --- What the graph says -------------------------------------------------------------

  const readGraph = (edges) => {
    edges.forEach((edge) => {
      if (edge.title === "rdfs:subClassOf") parents.set(edge.from, [...(parents.get(edge.from) ?? []), edge.to]);
      if (edge.title === "rdf:type") typeOf.set(edge.from, edge.to);
    });
  };

  const isA = (cls, ancestor) => cls === ancestor || (parents.get(cls) ?? []).some((parent) => isA(parent, ancestor));
  const groupOf = (cls) => GROUPS.find((group) => isA(cls, group.root));
  const countOf = (cls) => [...typeOf.values()].filter((type) => type === cls).length;

  /** Classes get a checkbox if parts belong to them directly, or if nothing is below them. */
  const entriesOf = (group) => {
    if (group.root === PORTS) return [...typeOf.keys()].filter((id) => typeOf.get(id) === PORTS);
    const superclasses = new Set([...parents.values()].flat());
    return nodes
      .getIds()
      .filter((id) => (parents.has(id) || id === ROOT) && groupOf(id) === group)
      .filter((id) => countOf(id) > 0 || !superclasses.has(id));
  };

  const isVisible = (id) => {
    if (id === ROOT || shown.has(id)) return true;
    if (id === PORTS) return [...shown].some((entry) => typeOf.get(entry) === PORTS);
    if (typeOf.get(id) === PORTS) return false;
    if (typeOf.has(id)) return shown.has(typeOf.get(id));
    return [...shown].some((entry) => isA(entry, id)); // A class stays while a subclass is shown.
  };

  // --- Filters -------------------------------------------------------------------------

  const refresh = () => {
    // Remember where a node was, so that it comes back there.
    const leaving = nodeView.getIds().filter((id) => !isVisible(id));
    nodes.update(leaving.map((id) => ({ id, ...network.getPosition(id) })));
    nodeView.refresh();
    edgeView.refresh();
    if (selected && !isVisible(selected)) closePopup();
    settle();
  };

  // vis-network's simulation never quite comes to rest. Let the graph spread out for a few seconds,
  // keeping all of it in view, then freeze it. Once the visitor takes over, leave the view alone.
  const SETTLE_MS = 4000;
  let settling, follow;
  const fit = () => follow && network.fit({ animation: { duration: 500 } });
  const settle = () => {
    clearInterval(settling);
    follow = true;
    network.setOptions({ physics: { enabled: true } });
    fit();
    const end = Date.now() + SETTLE_MS;
    settling = setInterval(() => {
      if (Date.now() > end) {
        clearInterval(settling);
        network.setOptions({ physics: { enabled: false } });
      }
      fit();
    }, 700);
  };

  const syncGroups = () => {
    for (const group of GROUPS) {
      const on = group.entries.filter((id) => shown.has(id)).length;
      group.box.checked = on > 0;
      group.box.indeterminate = on > 0 && on < group.entries.length;
    }
    showAll.disabled = GROUPS.every((group) => group.entries.every((id) => shown.has(id)));
  };

  const set = (ids, on) => {
    for (const id of ids) {
      if (on) shown.add(id);
      else shown.delete(id);
      boxes.get(id).checked = on;
    }
    syncGroups();
    refresh();
  };

  const showAll = element("button", { type: "button", id: "kg-all", textContent: "Show All" });
  showAll.addEventListener("click", () => set(GROUPS.flatMap((group) => group.entries), true));

  const checkbox = (locked, onChange) => {
    const box = element("input", { type: "checkbox", checked: true, disabled: Boolean(locked) });
    box.addEventListener("change", () => onChange(box.checked));
    return box;
  };

  const buildFilters = () => {
    const list = element("div", { id: "kg-groups" });
    for (const group of GROUPS) {
      group.entries = entriesOf(group).sort((a, b) => (a === group.root) - (b === group.root) || a.localeCompare(b));
      group.entries.forEach((id) => shown.add(id));
      group.box = checkbox(group.locked, (on) => set(group.entries, on));
      const swatch = element("span", { className: group.diamond ? "swatch diamond" : "swatch" });
      swatch.style.background = group.color;
      const total = group.diamond ? group.entries.length : group.entries.reduce((sum, id) => sum + countOf(id), 0);
      const section = element("div", { className: "group" },
        element("label", { className: "name" }, group.box, swatch, group.name, element("span", { className: "count", textContent: total })));
      for (const id of group.entries) {
        if (group.entries.length === 1) {
          boxes.set(id, group.box);
          continue;
        }
        const box = checkbox(group.locked, (on) => set([id], on));
        boxes.set(id, box);
        const label = id === group.root ? "General" : nodes.get(id).label;
        section.append(element("label", {}, box, label,
          ...(group.diamond ? [] : [element("span", { className: "count", textContent: countOf(id) })])));
      }
      list.append(section);
    }
    const filters = element("details", { id: "kg-filters", open: innerWidth > 720 },
      element("summary", { textContent: "Show in the graph" }),
      element("p", { textContent: "The hub, actuators and sensors always stay." }),
      list, showAll);
    document.querySelector("#mynetwork").before(filters);
    syncGroups();
  };

  // --- Popup ---------------------------------------------------------------------------

  let selected;
  const popup = element("section", { id: "kg-popup", hidden: true, tabIndex: -1 });
  popup.setAttribute("aria-label", "Details");

  const closePopup = () => {
    selected = undefined;
    popup.hidden = true;
    network.unselectAll();
  };

  const openPopup = (id) => {
    selected = id;
    const close = element("button", { type: "button", className: "close", textContent: "×" });
    close.setAttribute("aria-label", "Close");
    close.addEventListener("click", closePopup);
    popup.replaceChildren(close);

    const part = details[id];
    const text = nodes.get(id).title.cloneNode(true); // The generator's tooltip: name, class and facts.
    const name = text.querySelector("b").textContent;
    if (part?.picture) {
      popup.append(element("img", { src: part.picture, alt: name }));
    } else if (part) {
      popup.append(element("p", { className: "no-picture", textContent: "No picture: LDraw has no model of this part." }));
    }
    popup.append(text);
    if (part) {
      popup.append(element("a", {
        href: `https://rebrickable.com/parts/${encodeURIComponent(part.number)}/`,
        target: "_blank", rel: "noopener", textContent: "View on Rebrickable",
      }));
      if (part.picture) popup.append(element("small", { textContent: "Picture rendered from the LDraw Parts Library" }));
    }
    popup.hidden = false;
    popup.scrollTop = 0;
    document.body.classList.add("kg-no-tooltip"); // It would say the same thing twice.
  };

  // --- Inside the blog, scrolling must not get stuck on the graph -----------------------

  const pan = document.querySelector("#kg-pan");
  const canPan = () => !embedded || pan.getAttribute("aria-pressed") === "true";
  const setPan = (on) => {
    if (!embedded) return;
    pan.setAttribute("aria-pressed", on);
    network.setOptions({ interaction: { zoomView: on, dragView: on, dragNodes: on } });
    document.querySelector("#mynetwork canvas").style.touchAction = on ? "none" : "pan-y";
  };

  return {
    views(allNodes, allEdges) {
      nodes = allNodes;
      nodes.update(nodes.map((node) => ({ id: node.id, font: { ...node.font, size: node.shape === "box" ? 24 : 17 } })));
      readGraph(allEdges);
      buildFilters();
      nodeView = new vis.DataView(nodes, { filter: (node) => isVisible(node.id) });
      edgeView = new vis.DataView(allEdges, { filter: (edge) => isVisible(edge.from) && isVisible(edge.to) });
      return { nodes: nodeView, edges: edgeView };
    },

    start(created) {
      network = created;
      const area = document.querySelector("#mynetwork");
      area.after(popup);
      area.addEventListener("pointerdown", () => (follow = false), { capture: true });
      area.addEventListener("wheel", () => canPan() && (follow = false), { capture: true, passive: true });
      network.once("stabilizationIterationsDone", settle);
      network.on("resize", () => fit());
      network.on("click", ({ nodes: [id] }) => {
        setPan(true);
        if (id === undefined) closePopup();
        else openPopup(id);
      });
      network.on("hoverNode", () => (network.canvas.body.container.style.cursor = "pointer"));
      network.on("blurNode", () => {
        network.canvas.body.container.style.cursor = "";
        document.body.classList.remove("kg-no-tooltip");
      });
      addEventListener("keydown", (event) => event.key === "Escape" && closePopup());
      if (embedded) {
        pan.hidden = false;
        pan.addEventListener("click", () => setPan(!canPan()));
        document.documentElement.addEventListener("pointerleave", (event) => event.pointerType === "mouse" && setPan(false));
        setPan(false);
      }
    },
  };
})();
