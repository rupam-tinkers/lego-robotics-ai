/**
 * Interactive LDraw viewer. It shows the model named in #viewer's data-model; robots.js sets it.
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
/** Marks new parts. No part in these sets is green. */
const NEW = new THREE.Color(0x0a9d4b);
const PICTURES = "./assets/parts/";
/** Extra layers for the outline: meshes already placed, and meshes the step adds. */
const PLACED = 1;
const ADDED = 2;
const stillness = matchMedia("(prefers-reduced-motion: reduce)");

const root = document.querySelector("#viewer");
const $ = (name) => root.querySelector(`[data-viewer="${name}"]`);
const ui = Object.fromEntries(
  ["stage", "step", "stepName", "stepCount", "reset", "rotate", "edges",
    "parts", "checks", "message", "prev", "next", "stepTitle", "stepNote", "newParts"].map((name) => [name, $(name)]),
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

/** "FRONT" and an arrow on the floor, for the models that drive. */
const frontMark = (() => {
  const canvas = Object.assign(document.createElement("canvas"), { width: 512, height: 256 });
  const pen = canvas.getContext("2d");
  pen.fillStyle = "#55677a";
  pen.font = "700 92px system-ui, sans-serif";
  pen.textAlign = "center";
  pen.fillText("FRONT", 256, 110);
  pen.beginPath();
  pen.moveTo(196, 150);
  pen.lineTo(316, 150);
  pen.lineTo(256, 230);
  pen.fill();
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  const mark = new THREE.Mesh(
    new THREE.PlaneGeometry(150, 75).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false }),
  );
  mark.position.y = 0.5;
  return mark;
})();
floor.add(frontMark);

// --- Outline around the new parts ----------------------------------------------------

/**
 * A mask of the new parts: red wherever they are, green where nothing placed earlier covers them.
 * A full-screen pass then draws a line around both, so a pin inside a beam still shows.
 */
const mask = new THREE.WebGLRenderTarget(1, 1, { samples: 4 });
const flat = (r, g, b, extra) => new THREE.MeshBasicMaterial({
  color: new THREE.Color().setRGB(r, g, b, THREE.LinearSRGBColorSpace),
  side: THREE.DoubleSide, toneMapped: false, fog: false, ...extra,
});
const depthOnly = flat(0, 0, 0, { colorWrite: false });
const inSight = flat(0, 1, 0, { blending: THREE.AdditiveBlending });
const anywhere = flat(1, 0, 0, { blending: THREE.AdditiveBlending });
const outline = new THREE.Mesh(
  new THREE.PlaneGeometry(2, 2),
  new THREE.ShaderMaterial({
    uniforms: { mask: { value: mask.texture }, pixel: { value: new THREE.Vector2() }, color: { value: NEW } },
    vertexShader: "varying vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: `
      uniform sampler2D mask; uniform vec2 pixel; uniform vec3 color; varying vec2 at;
      void main() {
        vec2 here = texture2D(mask, at).rg;
        vec2 near = here;
        for (int i = 0; i < 16; i++) {
          float angle = float(i) * 0.3927;
          near = max(near, texture2D(mask, at + pixel * vec2(cos(angle), sin(angle))).rg);
        }
        float seen = near.g * (1.0 - here.g) * (1.0 - here.r * 0.6);
        float covered = max(near.r * (1.0 - here.r) * 0.55, here.r * (1.0 - here.g) * 0.38);
        gl_FragColor = vec4(color, max(seen, covered));
        #include <colorspace_fragment>
      }`,
    transparent: true, depthTest: false, depthWrite: false,
  }),
);
outline.frustumCulled = false;
const outlineScene = new THREE.Scene().add(outline);

const drawMask = (view, target, added) => {
  const { background, fog } = scene;
  scene.background = scene.fog = null;
  const layers = view.layers.mask;
  const shadows = renderer.shadowMap.autoUpdate;
  renderer.shadowMap.autoUpdate = false;
  renderer.autoClear = false;
  renderer.setRenderTarget(target);
  renderer.setClearColor(0x000000, 0);
  renderer.clear();
  const pass = (layer, material) => {
    view.layers.set(layer);
    scene.overrideMaterial = material;
    renderer.render(scene, view);
  };
  pass(PLACED, depthOnly);
  added(pass);
  scene.overrideMaterial = null;
  view.layers.mask = layers;
  renderer.setRenderTarget(null);
  renderer.autoClear = true;
  renderer.shadowMap.autoUpdate = shadows;
  Object.assign(scene, { background, fog });
};

const drawOutline = () => {
  drawMask(camera, mask, (pass) => {
    pass(ADDED, inSight);
    renderer.clearDepth();
    pass(ADDED, anywhere);
  });
  renderer.autoClear = false;
  renderer.render(outlineScene, camera);
  renderer.autoClear = true;
};

// --- Loading -------------------------------------------------------------------------

const manager = new THREE.LoadingManager();
const loader = new LDrawLoader(manager);
loader.setConditionalLineMaterial(LDrawConditionalLineMaterial);
loader.setPartsLibraryPath(LIBRARY);

let manifest;
const loaded = new Map();
const state = {
  model: undefined, group: undefined, edges: true, dirty: true,
  /** While building, the current step stands out. The finished model has its normal colors. */
  step: 1, building: false, move: undefined,
};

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
      group.updateMatrixWorld(true); // Parts are measured before the first frame is drawn.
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

/** The sphere the camera frames: the whole model, or what is built so far, but not too close. */
const framed = () => {
  const whole = new THREE.Box3().setFromObject(state.group).getBoundingSphere(new THREE.Sphere());
  if (!state.building) return whole;
  const box = new THREE.Box3();
  partsOf(state.group).filter((part) => part.visible).forEach((part) => box.expandByObject(part));
  const built = box.getBoundingSphere(new THREE.Sphere());
  built.radius = Math.max(built.radius, whole.radius * 0.45);
  return built;
};

const viewFrom = (direction, sphere) => {
  const halfAngle = THREE.MathUtils.degToRad(camera.fov / 2);
  const narrowest = Math.min(halfAngle, Math.atan(Math.tan(halfAngle) * camera.aspect));
  const distance = (sphere.radius / Math.sin(narrowest)) * 0.86;
  return { distance, target: sphere.center, position: direction.clone().multiplyScalar(distance).add(sphere.center) };
};

const limitCamera = ({ distance }, sphere) => {
  controls.minDistance = sphere.radius * 0.6;
  controls.maxDistance = distance * 2.5;
  scene.fog.near = distance * 1.3;
  scene.fog.far = distance * 4.5;
};

const placeCamera = (view, sphere) => {
  state.move = undefined;
  controls.enableDamping = false; // Drop leftover momentum, or it would carry on from the new view.
  controls.update();
  limitCamera(view, sphere);
  controls.target.copy(view.target);
  camera.position.copy(view.position);
  controls.update();
  controls.enableDamping = true;
  state.dirty = true;
};

/** Swings around the model to the new view instead of cutting through it. */
const moveCamera = (direction, sphere) => {
  const view = viewFrom(direction, sphere);
  if (stillness.matches) return placeCamera(view, sphere);
  const from = new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
  const to = new THREE.Spherical().setFromVector3(view.position.clone().sub(view.target));
  to.theta = from.theta + Math.atan2(Math.sin(to.theta - from.theta), Math.cos(to.theta - from.theta));
  limitCamera({ distance: Math.max(view.distance, from.radius / 2) }, { radius: Math.min(sphere.radius, from.radius) });
  state.move = { from, to, start: performance.now(), startTarget: controls.target.clone(), view, sphere };
};

const continueMove = () => {
  const { from, to, start, startTarget, view, sphere } = state.move;
  const time = Math.min(1, (performance.now() - start) / 700);
  const eased = time * time * (3 - 2 * time);
  const mix = (key) => THREE.MathUtils.lerp(from[key], to[key], eased);
  controls.target.lerpVectors(startTarget, view.target, eased);
  camera.position.setFromSpherical(new THREE.Spherical(mix("radius"), mix("phi"), mix("theta"))).add(controls.target);
  camera.lookAt(controls.target);
  state.dirty = true;
  if (time === 1) placeCamera(view, sphere);
};

const resetCamera = () => {
  const sphere = framed();
  placeCamera(viewFrom(state.building ? bestDirection(sphere, false) : FIRST_VIEW, sphere), sphere);
};

// --- Finding a side that shows the new parts -----------------------------------------

const probe = new THREE.WebGLRenderTarget(200, 150);
const probePixels = new Uint8Array(200 * 150 * 4);
const probeCamera = camera.clone();
const directions = [0.42, 0.8, -0.2].flatMap((height) =>
  Array.from({ length: 8 }, (_, i) => {
    const angle = Math.atan2(FIRST_VIEW.x, FIRST_VIEW.z) + (i * Math.PI) / 4;
    const reach = Math.sqrt(1 - height * height);
    return new THREE.Vector3(Math.sin(angle) * reach, height, Math.cos(angle) * reach);
  }));

/** Visible pixels of each new part, seen from one direction. */
const visiblePixels = (direction, sphere, meshes, count) => {
  const { position, target, distance } = viewFrom(direction, sphere);
  probeCamera.aspect = 200 / 150;
  probeCamera.near = distance / 50;
  probeCamera.far = distance * 4;
  probeCamera.position.copy(position);
  probeCamera.lookAt(target);
  probeCamera.updateProjectionMatrix();
  probeCamera.updateMatrixWorld();
  const own = meshes.map(({ mesh }) => mesh.material);
  meshes.forEach(({ mesh, id }) => (mesh.material = id));
  drawMask(probeCamera, probe, (pass) => pass(ADDED, null));
  meshes.forEach(({ mesh }, i) => (mesh.material = own[i]));
  renderer.readRenderTargetPixels(probe, 0, 0, 200, 150, probePixels);
  const pixels = new Array(count).fill(0);
  for (let i = 0; i < probePixels.length; i += 4) {
    const index = Math.round(probePixels[i] / 8) - 1;
    if (index >= 0 && index < count) pixels[index] += 1;
  }
  return pixels;
};

/** The direction that shows the most new parts, or the current one if it is nearly as good. */
const bestDirection = (sphere, keepCurrent = true) => {
  const added = partsOf(state.group).filter((part) => part.userData.buildingStep === state.step - 1);
  const meshes = added.flatMap((part, index) => {
    const id = flat((index + 1) * 8 / 255, 0, 0);
    const found = [];
    part.traverse((mesh) => mesh.isMesh && found.push({ mesh, id }));
    return found;
  });
  const current = camera.position.clone().sub(controls.target).normalize();
  const options = keepCurrent ? [current, ...directions] : directions;
  const pixels = options.map((direction) => visiblePixels(direction, sphere, meshes, added.length));
  new Set(meshes.map(({ id }) => id)).forEach((id) => id.dispose());
  const most = added.map((_, part) => Math.max(1, ...pixels.map((counts) => counts[part])));
  const scores = pixels.map((counts, i) => {
    const shown = counts.reduce((sum, count, part) => sum + Math.min(1, count / (most[part] * 0.6)), 0) / added.length;
    // Prefer views from above and near the first one, so the robot doesn't spin more than it must.
    return shown + options[i].dot(FIRST_VIEW) * 0.06 - (options[i].y < 0 ? 0.12 : 0);
  });
  const best = scores.indexOf(Math.max(...scores));
  root.dataset.view = `${best}:${scores[best].toFixed(2)}`;
  return keepCurrent && scores[0] >= scores[best] - 0.15 ? current : options[best];
};

const placeLightsAndFloor = () => {
  const box = new THREE.Box3().setFromObject(state.group);
  const { center, radius } = box.getBoundingSphere(new THREE.Sphere());
  // Models with wheels stand on LDraw's y = 0; their drawn cables may hang lower.
  floor.position.y = state.model.on_wheels ? 0 : box.min.y;
  frontMark.visible = state.model.on_wheels;
  frontMark.rotation.y = Math.PI;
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

const faded = new Map();
/** The same material, washed out, for parts from earlier steps. */
const fade = (material) => {
  if (Array.isArray(material)) return material.map(fade);
  if (!faded.has(material)) {
    const copy = material.clone();
    copy.color?.lerp(new THREE.Color(0xe9eef3), material.isMeshStandardMaterial ? 0.66 : 0.45);
    if (copy.isMeshStandardMaterial) copy.roughness = 1;
    faded.set(material, copy);
  }
  return faded.get(material);
};

const paint = (part, isNew, isPlaced) => part.traverse((object) => {
  if (!object.isMesh && !object.isLineSegments) return;
  object.userData.material ??= object.material;
  object.material = isPlaced ? fade(object.userData.material) : object.userData.material;
  if (!object.isMesh) return;
  object.layers.set(0);
  if (isNew) object.layers.enable(ADDED);
  if (isPlaced) object.layers.enable(PLACED);
});

const listParts = (entries) => {
  ui.newParts.replaceChildren(...entries.map(({ id, color, count, picture: file }) => {
    const item = document.createElement("li");
    const picture = Object.assign(new Image(68, 51), { src: `${PICTURES}${file}.webp`, alt: "" });
    const amount = Object.assign(document.createElement("b"), { textContent: `${count}×` });
    const label = Object.assign(document.createElement("span"), { textContent: `${manifest.names[id]}, ${color}` });
    item.append(amount, picture, label);
    return item;
  }));
};

/** A model's name on the page, such as "Drive Base" for EV3_DriveBase. */
const labelOf = (name) => manifest.sets.map(({ models }) => models[name]).find(Boolean) ?? name;

/** building: false shows the finished model in its own colors. */
const showStep = (step, building = true) => {
  const { model, group } = state;
  const last = model.steps.length;
  Object.assign(state, { step, building });
  const parts = partsOf(group);
  parts.forEach((part) => {
    const { buildingStep } = part.userData;
    part.visible = buildingStep < step;
    paint(part, building && buildingStep === step - 1, building && buildingStep < step - 1);
  });
  const visible = parts.filter((part) => part.visible).length;
  const { module, parts: added, new: entries } = model.steps[step - 1];
  ui.step.value = step;
  ui.step.style.setProperty("--done", `${((step - 1) / Math.max(1, last - 1)) * 100}%`);
  ui.stepCount.textContent = `Step ${step} / ${last}`;
  ui.stepName.textContent = labelOf(module ?? model.name);
  ui.step.setAttribute("aria-valuetext", `Step ${step} of ${last}, ${labelOf(module ?? model.name)}`);
  ui.parts.textContent = visible === parts.length ? `${visible} parts` : `${visible} of ${parts.length} parts`;
  ui.stepTitle.textContent = building
    ? `Step ${step}: add ${added} ${added === 1 ? "part" : "parts"}`
    : `Finished: ${parts.length} parts in ${last} steps`;
  listParts(building ? entries : []);
  ui.prev.disabled = building && step === 1;
  ui.next.textContent = !building ? "Start Building" : step === last ? "Finish" : "Next Step";
  ui.stepNote.textContent = building ? model.steps[step - 1].note ?? "" : "Press Start Building to put it together step by step.";
  const built = new THREE.Box3();
  parts.filter((part) => part.visible).forEach((part) => built.expandByObject(part));
  frontMark.position.z = built.min.z - 50; // Forward is LDraw's +z, which is -z here.
  root.dataset.visibleParts = visible;
  root.dataset.newParts = building ? parts.filter((part) => part.userData.buildingStep === step - 1).length : 0;
  state.dirty = true;
};

const goTo = (step, building = true) => {
  if (!state.group || root.dataset.state !== "ready") return;
  showStep(step, building);
  const sphere = framed();
  moveCamera(building ? bestDirection(sphere) : FIRST_VIEW, sphere);
};
const next = () => {
  const last = state.model.steps.length;
  if (!state.building) goTo(1);
  else if (state.step === last) goTo(last, false);
  else goTo(state.step + 1);
};
const previous = () => {
  if (!state.building) goTo(state.model.steps.length);
  else if (state.step > 1) goTo(state.step - 1);
};

const showEdges = () => {
  state.group.traverse((object) => {
    if (object.isLineSegments) object.visible = state.edges;
  });
  ui.edges.setAttribute("aria-pressed", state.edges);
  state.dirty = true;
};

/** The checks always cover the complete model, whichever step is on screen. */
const showChecks = ({ shacl_conforms, collisions, stands, held_by_base }) => {
  const results = [
    held_by_base ? [true, "Motor is held once it is on the drive base"] : [shacl_conforms, shacl_conforms ? "Follows the rules" : "Breaks a rule"],
    [collisions === 0, collisions === 0 ? "Nothing collides" : `${collisions} collisions`],
    ...(stands === null ? [] : [[stands, stands ? "Stays upright" : "Tips over"]]),
  ];
  ui.checks.textContent = results.map(([passed, text]) => `${passed ? "✓" : "✗"} ${text}`).join("  ");
  ui.checks.dataset.passed = results.every(([passed]) => passed);
};

const selectModel = async (model) => {
  state.model = model;
  root.dataset.state = "loading";
  showMessage("Loading parts…");
  try {
    const group = await loadModel(model);
    if (state.model !== model) return; // Another model was chosen meanwhile.
    if (state.group) scene.remove(state.group);
    state.group = group;
    scene.add(group);
    ui.step.max = model.steps.length;
    ui.step.disabled = model.steps.length < 2;
    renderer.domElement.setAttribute("aria-label", `3D model: ${labelOf(model.name)}, ${model.parts} parts`);
    showEdges();
    showStep(model.steps.length, false);
    showChecks(model.status);
    placeLightsAndFloor();
    resetCamera();
    showMessage("");
    root.dataset.state = "ready";
  } catch (error) {
    if (state.model !== model) return;
    console.error(error);
    showMessage("This model could not be loaded. Reload the page to try again.");
    root.dataset.state = "error";
  }
};

// --- Controls ------------------------------------------------------------------------

manager.onProgress = (_url, done) => {
  if (root.dataset.state === "loading") showMessage(`Loading parts… ${done}`);
};
ui.step.addEventListener("input", () => goTo(Number(ui.step.value)));
ui.prev.addEventListener("click", previous);
ui.next.addEventListener("click", next);
renderer.domElement.tabIndex = 0;
root.addEventListener("keydown", (event) => {
  if (event.target === ui.step || event.altKey || event.ctrlKey || event.metaKey) return; // The slider has its own keys.
  if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
  event.preventDefault();
  (event.key === "ArrowRight" ? next : previous)();
});
controls.addEventListener("start", () => (state.move = undefined)); // Dragging takes over.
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
  const ratio = renderer.getPixelRatio();
  mask.setSize(width * ratio, height * ratio);
  outline.material.uniforms.pixel.value.set(2.5 / width, 2.5 / height);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  state.dirty = true;
}).observe(ui.stage);

/** Draws only when something changed. */
const draw = () => {
  if (state.move) continueMove();
  if (controls.update() || state.dirty) {
    state.dirty = false;
    renderer.render(scene, camera);
    if (state.building) drawOutline();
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
  const show = () => {
    const model = manifest.models.find(({ name }) => name === root.dataset.model);
    if (model && model !== state.model) selectModel(model);
  };
  root.addEventListener("modelchange", show);
  show(); // robots.js may have chosen already, or it will send modelchange.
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
