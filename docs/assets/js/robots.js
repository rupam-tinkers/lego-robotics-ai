/**
 * The index page: choosing a set changes the robot, its models, parts list and program.
 *
 * The choice is in the address (?set=ev3&show=parts), so a link opens the same view. The 3D viewer
 * (ldraw_viewer.js) shows the model named in #viewer's data-model.
 */
const viewer = document.querySelector("#viewer");
const $ = (name) => document.querySelector(`[data-robot="${name}"]`);
/** Each set's parts map (see SETS in scripts/build_kg_explorer.py). */
const MAPS = { spike: "./assets/kg_explorer.html", ev3: "./assets/kg_explorer_ev3.html" };
const radios = [...document.querySelectorAll('input[name="set"]')];
const tabs = [...document.querySelectorAll('[role="tab"]')];
const address = new URLSearchParams(location.search);

const response = await fetch("./assets/models/manifest.json");
const manifest = await response.json();
const modelNamed = Object.fromEntries(manifest.models.map((model) => [model.name, model]));

const remember = (key, value) => {
  address.set(key, value);
  history.replaceState(null, "", `?${address}${location.hash}`);
};

const button = (text, action) => {
  const element = Object.assign(document.createElement("button"), { type: "button", textContent: text });
  element.addEventListener("click", action);
  return element;
};

const showModel = (name) => {
  viewer.dataset.model = name;
  viewer.querySelectorAll(".viewer-models button").forEach((element) =>
    element.setAttribute("aria-pressed", element.dataset.model === name));
  viewer.dispatchEvent(new Event("modelchange"));
};

const listModels = (models) => {
  const [robot, ...modules] = Object.entries(models).map(([name, label]) => {
    const element = button(label, () => showModel(name));
    element.dataset.model = name;
    return element;
  });
  const group = (title, elements) => {
    const box = Object.assign(document.createElement("div"), { role: "group", ariaLabel: title });
    box.append(Object.assign(document.createElement("span"), { textContent: title }), ...elements);
    return box;
  };
  viewer.querySelector('[data-viewer="models"]').replaceChildren(
    group("Whole robot", [robot]), group("Single modules", modules));
};

const listParts = (model) => {
  const parts = new Map();
  for (const { id, color, count, picture } of model.steps.flatMap((step) => step.new)) {
    const key = `${id} ${color}`;
    parts.set(key, { id, color, picture, count: count + (parts.get(key)?.count ?? 0) });
  }
  const sorted = [...parts.values()].sort((a, b) =>
    manifest.names[a.id].localeCompare(manifest.names[b.id], "en", { numeric: true }));
  $("total").textContent = `${model.parts} parts of ${new Set(sorted.map(({ id }) => id)).size} kinds.`;
  $("parts").replaceChildren(...sorted.map(({ id, color, count, picture: file }) => {
    const item = document.createElement("li");
    const picture = Object.assign(new Image(120, 90), { src: `./assets/parts/${file}.webp`, alt: "", loading: "lazy" });
    const amount = Object.assign(document.createElement("b"), { textContent: `${count}×` });
    const label = Object.assign(document.createElement("span"), { textContent: `${manifest.names[id]}, ${color}` });
    const number = Object.assign(document.createElement("small"), { textContent: id });
    item.append(picture, amount, label, number);
    return item;
  }));
};

const loadProgram = async (model) => {
  const file = `./assets/models/${model.program}`;
  $("download").href = file;
  $("program").textContent = "Loading…";
  const answer = await fetch(file);
  if ($("download").getAttribute("href") !== file) return; // Another set was chosen meanwhile.
  $("program").textContent = answer.ok ? await answer.text() : "The program could not be loaded. Reload the page to try again.";
};

const showSet = (id) => {
  const { models } = manifest.sets.find((set) => set.id === id);
  const robot = Object.keys(models)[0];
  radios.forEach((radio) => (radio.checked = radio.value === id));
  document.querySelectorAll("[data-set]").forEach((element) => (element.hidden = element.dataset.set !== id));
  document.querySelectorAll("video").forEach((video) => video.pause());
  document.querySelectorAll('[data-robot="map"]').forEach((link) => (link.href = MAPS[id]));
  listModels(models);
  showModel(robot);
  listParts(modelNamed[robot]);
  loadProgram(modelNamed[robot]);
};

const showTab = (tab) => tabs.forEach((other) => {
  const selected = other === tab;
  other.setAttribute("aria-selected", selected);
  other.tabIndex = selected ? 0 : -1;
  document.getElementById(other.getAttribute("aria-controls")).hidden = !selected;
});

radios.forEach((radio) => radio.addEventListener("change", () => {
  showSet(radio.value);
  remember("set", radio.value);
}));
tabs.forEach((tab, index) => {
  const choose = (chosen) => {
    showTab(chosen);
    remember("show", chosen.id.replace("tab-", ""));
  };
  tab.addEventListener("click", () => choose(tab));
  tab.addEventListener("keydown", (event) => {
    const move = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!move) return;
    event.preventDefault();
    const next = tabs[(index + move + tabs.length) % tabs.length];
    choose(next);
    next.focus();
  });
});
$("copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("program").textContent);
    $("copy").textContent = "Copied";
  } catch {
    $("copy").textContent = "Copying failed";
  }
  setTimeout(() => ($("copy").textContent = "Copy Program"), 2000);
});

const asked = address.get("set");
showSet(manifest.sets.some(({ id }) => id === asked) ? asked : radios.find((radio) => radio.checked).value);
showTab(document.getElementById(`tab-${address.get("show")}`) ?? tabs[0]);
// A link into a tab (#cables) can only scroll there once the tab is shown.
if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
