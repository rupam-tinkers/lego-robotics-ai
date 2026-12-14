/**
 * Interactive LDraw viewer for the Stage 3 models.
 *
 * Everything it loads is in assets/ (see scripts/bundle_ldraw_assets.py). models/manifest.json
 * lists the models with their steps and check results, and says where each library file is.
 */
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { LDrawLoader } from "three/addons/loaders/LDrawLoader.js";
import { LDrawConditionalLineMaterial } from "three/addons/materials/LDrawConditionalLineMaterial.js";

const LIBRARY = "./assets/ldraw/";
const MODELS = "./assets/models/";
const BACKDROP = 0xf8fafc;
const FIRST_VIEW = new THREE.Vector3(-1, 0.55, -0.95).normalize();
/** Models built on their wheels stand on LDraw's y = 0; their drawn cables may hang lower. */
const ON_WHEELS = new Set(["competition_rover_v3", "DriveBase_2Wheel"]);

const root = document.querySelector("#viewer");
const $ = (name) => root.querySelector(`[data-viewer="${name}"]`);
const ui = Object.fromEntries(
  ["stage", "models", "step", "stepName", "stepCount", "reset", "rotate", "edges",
    "parts", "checks", "scope", "message"].map((name) => [name, $(name)]),
);

// --- Scene ---------------------------------------------------------------------------

let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true });
} catch (error) {
  ui.message.textContent = "The 3D viewer needs WebGL, which this browser has switched off.";
  throw error;
}
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.domElement.setAttribute("role", "img");
ui.stage.prepend(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(BACKDROP);
scene.fog = new THREE.Fog(BACKDROP);

const camera = new THREE.PerspectiveCamera(32, 1, 1, 10000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.autoRotateSpeed = 1.2;
controls.maxPolarAngle = Math.PI * 0.6;
// Scrolling the page must not get stuck on the viewer: the wheel zooms only after a click, and
// on touch screens a vertical swipe still scrolls.
controls.enableZoom = matchMedia("(pointer: coarse)").matches;
renderer.domElement.style.touchAction = "pan-y";
renderer.domElement.addEventListener("pointerdown", () => (controls.enableZoom = true));
renderer.domElement.addEventListener("pointerleave", (event) => {
  if (event.pointerType === "mouse") controls.enableZoom = false;
});

scene.add(new THREE.HemisphereLight(0xffffff, 0xd9e2ec, 1.9));
const key = new THREE.DirectionalLight(0xffffff, 2.3);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
key.shadow.radius = 6;
const fill = new THREE.DirectionalLight(0xe8f1ff, 0.9);
scene.add(key, key.target, fill, fill.target);

const floor = new THREE.Group();
const shadowCatcher = new THREE.Mesh(
  new THREE.PlaneGeometry(6000, 6000).rotateX(-Math.PI / 2),
  new THREE.ShadowMaterial({ opacity: 0.14 }),
);
shadowCatcher.receiveShadow = true;
// One square is 4 studs (80 LDU).
const grid = new THREE.GridHelper(4800, 60, 0xb9c6d3, 0xdbe3eb);
grid.position.y = -0.5;
floor.add(shadowCatcher, grid);
scene.add(floor);

// --- Loading -------------------------------------------------------------------------

const manager = new THREE.LoadingManager();
const loader = new LDrawLoader(manager);
loader.setConditionalLineMaterial(LDrawConditionalLineMaterial);
loader.setPartsLibraryPath(LIBRARY);

let manifest;
const loaded = new Map();
const state = { model: undefined, group: undefined, edges: true, radius: 1, dirty: true };

/**
 * LDrawLoader looks for every file in parts/ first and tries other folders after a 404. The
 * manifest knows the folder, so each file is requested once, from the right place.
 */
const locate = (url) => {
  if (!url.startsWith(LIBRARY)) return url;
  const name = url
    .slice(LIBRARY.length)
    .toLowerCase()
    .replace(/^parts\/(?=.)/, "")
    .replace(/^(?:parts|p)\//, "");
  return manifest.library[name] ? LIBRARY + manifest.library[name] : url;
};

const prepare = async () => {
  const response = await fetch(`${MODELS}manifest.json`);
  if (!response.ok) throw new Error(`manifest.json: HTTP ${response.status}`);
  manifest = await response.json();
  manager.setURLModifier(locate);
  await loader.preloadMaterials(`${LIBRARY}LDConfig.ldr`);
};

const loadModel = (model) => {
  if (!loaded.has(model.name)) {
    const promise = loader.loadAsync(MODELS + model.file).then((group) => {
      group.rotation.x = Math.PI; // LDraw's y axis points down.
      group.traverse((object) => {
        if (object.isMesh) object.castShadow = object.receiveShadow = true;
      });
      return group;
    });
    promise.catch(() => loaded.delete(model.name)); // Let a second click try again.
    loaded.set(model.name, promise);
  }
  return loaded.get(model.name);
};

// --- State to screen -----------------------------------------------------------------

const partsOf = (group) => group.children.filter((child) => child.isGroup);

const showMessage = (text) => {
  ui.message.textContent = text;
  ui.message.hidden = !text;
};

const resetCamera = () => {
  controls.enableDamping = false; // Drop leftover momentum, or it would carry on from the new view.
  controls.update();
  const box = new THREE.Box3().setFromObject(state.group);
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  const halfAngle = THREE.MathUtils.degToRad(camera.fov / 2);
  const narrowest = Math.min(halfAngle, Math.atan(Math.tan(halfAngle) * camera.aspect));
  const distance = (sphere.radius / Math.sin(narrowest)) * 0.86;
  controls.target.copy(sphere.center);
  camera.position.copy(FIRST_VIEW).multiplyScalar(distance).add(sphere.center);
  controls.minDistance = sphere.radius * 0.6;
  controls.maxDistance = distance * 2.5;
  scene.fog.near = distance * 1.3;
  scene.fog.far = distance * 4.5;
  controls.update();
  controls.enableDamping = true;
  state.dirty = true;
};

const placeLightsAndFloor = () => {
  const box = new THREE.Box3().setFromObject(state.group);
  const { center, radius } = box.getBoundingSphere(new THREE.Sphere());
  floor.position.y = ON_WHEELS.has(state.model.name) ? 0 : box.min.y;
  key.position.set(-0.7, 1.5, -0.8).multiplyScalar(radius * 2).add(center);
  fill.position.set(1, 0.5, 0.9).multiplyScalar(radius * 2).add(center);
  key.target.position.copy(center);
  fill.target.position.copy(center);
  Object.assign(key.shadow.camera, {
    left: -radius * 1.3, right: radius * 1.3, top: radius * 1.3, bottom: -radius * 1.3,
    near: 1, far: radius * 6,
  });
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.normalBias = 0.6;
};

const showStep = (step) => {
  const { model, group } = state;
  const parts = partsOf(group);
  parts.forEach((part) => (part.visible = part.userData.buildingStep < step));
  const visible = parts.filter((part) => part.visible).length;
  const { module } = model.steps[step - 1];
  ui.step.value = step;
  ui.step.style.setProperty("--done", `${((step - 1) / Math.max(1, model.steps.length - 1)) * 100}%`);
  ui.stepCount.textContent = `Step ${step} / ${model.steps.length}`;
  ui.stepName.textContent = module ?? model.name;
  ui.step.setAttribute("aria-valuetext", `Step ${step} of ${model.steps.length}, ${module ?? model.name}`);
  ui.parts.textContent = visible === parts.length ? `${visible} parts` : `${visible} of ${parts.length} parts`;
  ui.scope.hidden = visible === parts.length;
  root.dataset.visibleParts = visible;
  state.dirty = true;
};

const showEdges = () => {
  state.group.traverse((object) => {
    if (object.isLineSegments) object.visible = state.edges;
  });
  ui.edges.setAttribute("aria-pressed", state.edges);
  state.dirty = true;
};

const showChecks = ({ shacl_conforms, collisions, stands }) => {
  // The checks always cover the complete model, whichever step is on screen.
  const passed = shacl_conforms && collisions === 0 && stands !== false;
  ui.checks.textContent =
    `SHACL: ${shacl_conforms ? "CONFORMS" : "VIOLATIONS"} | Collisions: ${collisions}` +
    (stands === null ? "" : ` | Gravity: ${stands ? "STANDS" : "TIPS OVER"}`);
  ui.checks.dataset.passed = passed;
};

const selectModel = async (model) => {
  state.model = model;
  root.dataset.state = "loading";
  ui.models.querySelectorAll("button").forEach((button) =>
    button.setAttribute("aria-pressed", button.dataset.model === model.name));
  showMessage("Loading parts…");
  try {
    const group = await loadModel(model);
    if (state.model !== model) return; // Another model was chosen meanwhile.
    if (state.group) scene.remove(state.group);
    state.group = group;
    scene.add(group);
    ui.step.max = model.steps.length;
    ui.step.disabled = model.steps.length < 2;
    renderer.domElement.setAttribute("aria-label", `3D model of ${model.name}, ${model.parts} parts`);
    showEdges();
    showStep(model.steps.length);
    showChecks(model.status);
    placeLightsAndFloor();
    resetCamera();
    showMessage("");
    root.dataset.state = "ready";
  } catch (error) {
    if (state.model !== model) return;
    console.error(error);
    showMessage("This model could not be loaded. Click its name to try again.");
    root.dataset.state = "error";
  }
};

// --- Controls ------------------------------------------------------------------------

manager.onProgress = (_url, done) => {
  if (root.dataset.state === "loading") showMessage(`Loading parts… ${done}`);
};
ui.step.addEventListener("input", () => state.group && showStep(Number(ui.step.value)));
ui.reset.addEventListener("click", () => state.group && resetCamera());
ui.rotate.addEventListener("click", () => {
  controls.autoRotate = !controls.autoRotate;
  ui.rotate.setAttribute("aria-pressed", controls.autoRotate);
});
ui.edges.addEventListener("click", () => {
  state.edges = !state.edges;
  if (state.group) showEdges();
});

new ResizeObserver(() => {
  const { clientWidth: width, clientHeight: height } = ui.stage;
  if (!width || !height) return;
  renderer.setSize(width, height);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  state.dirty = true;
}).observe(ui.stage);

/** Draws only when something changed. */
const draw = () => {
  if (controls.update() || state.dirty) {
    state.dirty = false;
    renderer.render(scene, camera);
  }
};

const start = async () => {
  try {
    await prepare();
  } catch (error) {
    console.error(error);
    showMessage("The 3D models could not be loaded. Reload the page to try again.");
    root.dataset.state = "error";
    return;
  }
  for (const model of manifest.models) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.model = model.name;
    button.textContent = model.name === "competition_rover_v3" ? "Assembled Competition Rover" : model.name;
    button.addEventListener("click", () => selectModel(model));
    ui.models.append(button);
  }
  await selectModel(manifest.models[0]);
};

// Load when the viewer is about to come into view, and stop drawing when it leaves.
let started = false;
new IntersectionObserver(
  ([entry]) => {
    if (entry.isIntersecting && !started) {
      started = true;
      start();
    }
    renderer.setAnimationLoop(entry.isIntersecting ? draw : null);
  },
  { rootMargin: "400px" },
).observe(root);
