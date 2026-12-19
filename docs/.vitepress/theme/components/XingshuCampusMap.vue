<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { withBase } from 'vitepress';
import ReaderIcon from './ReaderIcon.vue';
import SelectionMarker from '../home/SelectionMarker.vue';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

type CampusFeature = {
  id: string;
  name: string;
  ownerTile: string;
  modelGrade: string;
  status: string;
  confidence: Record<'xy' | 'z' | 'roof', string>;
  verification: 'candidate' | 'named';
  centerLocalEN: [number, number];
};

type SemanticLayer = {
  id: string;
  nodeName: string;
  label: string;
  triangles: number;
  sourceWayCount: number;
};

type ReferenceMap = {
  uri: string;
  bytes: number;
  sha256: string;
  source: string;
  defaultVisible: boolean;
  imageSizePx: [number, number];
  fitRmsM: number;
  pixelToLocalAffine: {
    x: [number, number, number];
    y: [number, number, number];
  };
  campusBoundaryLocalEN: Array<[number, number]>;
};

type CampusManifest = {
  status: string;
  presentation: {
    style: string;
    renderedRoofCards: boolean;
  };
  model: {
    uri: string;
    bytes: number;
    triangles: number;
    featureCount: number;
  };
  referenceMap?: ReferenceMap;
  semanticLayers: SemanticLayer[];
  features: CampusFeature[];
  attribution: Array<{
    name: string;
    url: string;
    license: string;
  }>;
  limitations: string[];
};

const host = ref<HTMLElement>();
const shell = ref<HTMLElement>();
const manifest = ref<CampusManifest>();
const selectedId = ref('');
const view = ref<'top' | 'angle'>();
function clearView() {
  view.value = undefined;
}
const loadingText = ref('正在加载地图…');
const errorMessage = ref('');
const isReady = ref(false);
const isFullscreen = ref(false);
const showGround = ref(true);
const showCampusRoads = ref(true);
const showOuterRoads = ref(true);
const showReferenceMap = ref(false);
const referenceLoading = ref(false);
const referenceError = ref('');

const features = computed(() =>
  [...(manifest.value?.features ?? [])].sort((left, right) =>
    left.name.localeCompare(right.name, 'zh-CN'),
  ),
);
const selectedFeature = computed(() =>
  manifest.value?.features.find((feature) => feature.id === selectedId.value),
);
const modelSize = computed(() => {
  const bytes = manifest.value?.model.bytes ?? 0;
  return bytes > 0 ? `${(bytes / 1024 / 1024).toFixed(2)} MB` : '—';
});

let renderer: THREE.WebGLRenderer | undefined;
let scene: THREE.Scene | undefined;
let camera: THREE.PerspectiveCamera | undefined;
let controls: OrbitControls | undefined;
let resizeObserver: ResizeObserver | undefined;
let animationFrame = 0;
let modelRoot: THREE.Object3D | undefined;
let campusBounds: THREE.Box3 | undefined;
let selectionHelper: THREE.Box3Helper | undefined;
let manifestAssetUrl: URL | undefined;
let referenceMapMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> | undefined;
let referenceMapTexture: THREE.Texture | undefined;
const featureRoots = new Map<string, THREE.Object3D>();
const semanticNodes = new Map<string, THREE.Object3D>();
const selectableMeshes: THREE.Mesh[] = [];
const generatedOutlines: THREE.LineSegments[] = [];
// The optional reference image keeps its original colours. Only tint the model's named materials.
const modelPalette: Record<string, number> = {
  'semantic-campus-ground': 0xe0e4f1,
  'semantic-sports': 0xb6c0e1,
  'semantic-water': 0x7395d6,
  'semantic-internal-roads': 0x414c73,
  'semantic-grass': 0xb3bee0,
  'semantic-footpaths': 0x8b96bc,
  'semantic-external-roads': 0xabb2c8,
  S14_Xuan_Paper: 0xdce0ee,
  S14_Building_Warm_White: 0xffffff,
};
const outlineMaterial = new THREE.LineBasicMaterial({
  color: 0x242e50,
  opacity: 0.72,
  transparent: true,
  depthWrite: false,
});
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let pointerStart: { x: number; y: number } | undefined;

function disposeHelper(helper: THREE.Box3Helper) {
  helper.geometry.dispose();
  const materials = Array.isArray(helper.material) ? helper.material : [helper.material];
  for (const material of materials) material.dispose();
}

function featureIdFromObject(object: THREE.Object3D | null) {
  let current = object;
  while (current) {
    if (current.name.startsWith('feature__')) return current.name.slice('feature__'.length);
    current = current.parent;
  }
  return null;
}

function updateSelectionHelper() {
  if (!scene) return;
  if (selectionHelper) {
    scene.remove(selectionHelper);
    disposeHelper(selectionHelper);
    selectionHelper = undefined;
  }
  const root = featureRoots.get(selectedId.value);
  if (!root) return;
  const box = new THREE.Box3().setFromObject(root);
  selectionHelper = new THREE.Box3Helper(box, 0x354ae1);
  selectionHelper.name = 'selected-building-outline';
  selectionHelper.renderOrder = 50;
  scene.add(selectionHelper);
}

function selectFeature(id: string, focus = false) {
  if (!featureRoots.has(id)) return;
  selectedId.value = id;
  updateSelectionHelper();
  if (focus) focusSelected();
}

function handleSelectChange(event: Event) {
  selectFeature((event.target as HTMLSelectElement).value);
}

function focusSelected() {
  const root = featureRoots.get(selectedId.value);
  if (!root || !camera || !controls) return;
  const box = new THREE.Box3().setFromObject(root);
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const distance = Math.max(42, size.length() * 2.25);
  clearView();
  controls.target.copy(center);
  camera.up.set(0, 1, 0);
  camera.position.set(center.x + distance, center.y + distance * 0.72, center.z + distance);
  camera.lookAt(center);
  controls.update();
}

function fitCampus(topView = true) {
  if (!campusBounds || !camera || !controls) return;
  view.value = topView ? 'top' : 'angle';
  const center = campusBounds.getCenter(new THREE.Vector3());
  const size = campusBounds.getSize(new THREE.Vector3());
  const span = Math.max(size.x, size.z);
  controls.target.copy(center);
  if (topView) {
    camera.up.set(0, 0, -1);
    camera.position.set(center.x, Math.max(720, span * 1.25), center.z);
  } else {
    camera.up.set(0, 1, 0);
    camera.position.set(center.x + span * 0.82, Math.max(300, span * 0.68), center.z + span * 0.82);
  }
  camera.lookAt(center);
  controls.update();
}

function applyLayerVisibility() {
  for (const id of ['campus-ground', 'grass', 'sports', 'water']) {
    const node = semanticNodes.get(id);
    if (node) node.visible = showGround.value;
  }
  for (const id of ['internal-roads', 'footpaths']) {
    const node = semanticNodes.get(id);
    if (node) node.visible = showCampusRoads.value;
  }
  const outerRoads = semanticNodes.get('external-roads');
  if (outerRoads) outerRoads.visible = showOuterRoads.value;
}

function pointInBoundary(point: [number, number], boundary: Array<[number, number]>) {
  let inside = false;
  for (let index = 0, previous = boundary.length - 1; index < boundary.length; previous = index++) {
    const [currentX, currentY] = boundary[index];
    const [previousX, previousY] = boundary[previous];
    const crosses =
      currentY > point[1] !== previousY > point[1] &&
      point[0] <
        ((previousX - currentX) * (point[1] - currentY)) / (previousY - currentY) + currentX;
    if (crosses) inside = !inside;
  }
  return inside;
}

async function createReferenceMap() {
  const reference = manifest.value?.referenceMap;
  if (!reference || !manifestAssetUrl || !renderer || !scene) return undefined;

  const textureUrl = new URL(reference.uri, manifestAssetUrl).href;
  const texture = await new THREE.TextureLoader().loadAsync(textureUrl);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  referenceMapTexture = texture;

  const positions: number[] = [];
  const uvs: number[] = [];
  const cells = 28;
  const [width, height] = reference.imageSizePx;
  const mapPixel = (pixelX: number, pixelY: number): [number, number] => [
    reference.pixelToLocalAffine.x[0] * pixelX +
      reference.pixelToLocalAffine.x[1] * pixelY +
      reference.pixelToLocalAffine.x[2],
    reference.pixelToLocalAffine.y[0] * pixelX +
      reference.pixelToLocalAffine.y[1] * pixelY +
      reference.pixelToLocalAffine.y[2],
  ];

  for (let row = 0; row < cells; row += 1) {
    for (let column = 0; column < cells; column += 1) {
      const x0 = (column / cells) * width;
      const x1 = ((column + 1) / cells) * width;
      const y0 = (row / cells) * height;
      const y1 = ((row + 1) / cells) * height;
      const center = mapPixel((x0 + x1) / 2, (y0 + y1) / 2);
      if (!pointInBoundary(center, reference.campusBoundaryLocalEN)) continue;

      const corners: Array<[number, number]> = [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
      ];
      const mapped = corners.map(([pixelX, pixelY]) => mapPixel(pixelX, pixelY));
      for (const cornerIndex of [0, 1, 2, 0, 2, 3]) {
        const [localX, localNorth] = mapped[cornerIndex];
        const [pixelX, pixelY] = corners[cornerIndex];
        positions.push(localX, 0.16, -localNorth);
        uvs.push(pixelX / width, 1 - pixelY / height);
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  const material = new THREE.MeshBasicMaterial({
    map: texture,
    opacity: 0.56,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
    side: THREE.DoubleSide,
    transparent: true,
    depthTest: true,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'reference-campus-map';
  mesh.renderOrder = 12;
  mesh.visible = false;
  scene.add(mesh);
  return mesh;
}

async function applyReferenceMapVisibility() {
  if (!showReferenceMap.value) {
    if (referenceMapMesh) referenceMapMesh.visible = false;
    return;
  }
  if (!manifest.value?.referenceMap || !scene) return;

  referenceLoading.value = true;
  referenceError.value = '';
  try {
    referenceMapMesh ??= await createReferenceMap();
    if (!referenceMapMesh) throw new Error('参考图配置不完整');
    referenceMapMesh.visible = true;
  } catch (error) {
    referenceError.value = error instanceof Error ? error.message : '参考图加载失败';
    showReferenceMap.value = false;
  } finally {
    referenceLoading.value = false;
  }
}

function resizeRenderer() {
  if (!host.value || !renderer || !camera) return;
  const width = Math.max(1, host.value.clientWidth);
  const height = Math.max(1, host.value.clientHeight);
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

function handlePointerDown(event: PointerEvent) {
  pointerStart = { x: event.clientX, y: event.clientY };
}

function handlePointerUp(event: PointerEvent) {
  if (!pointerStart || !renderer || !camera) return;
  const movement = Math.hypot(event.clientX - pointerStart.x, event.clientY - pointerStart.y);
  pointerStart = undefined;
  if (movement > 5) return;
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  const hit = raycaster.intersectObjects(selectableMeshes, false)[0];
  const featureId = hit ? featureIdFromObject(hit.object) : null;
  if (featureId) selectFeature(featureId);
}

async function toggleFullscreen() {
  if (!shell.value) return;
  if (document.fullscreenElement) await document.exitFullscreen();
  else await shell.value.requestFullscreen();
}

function handleFullscreenChange() {
  isFullscreen.value = document.fullscreenElement === shell.value;
  nextTick(resizeRenderer);
}

function animate() {
  controls?.update();
  if (renderer && scene && camera) renderer.render(scene, camera);
  animationFrame = requestAnimationFrame(animate);
}

async function initializeMap() {
  if (!host.value) return;
  try {
    const manifestUrl = new URL(withBase('/maps/xingshu-campus/manifest.json'), location.href);
    manifestAssetUrl = manifestUrl;
    const response = await fetch(manifestUrl);
    if (!response.ok) throw new Error(`地图清单加载失败（HTTP ${response.status}）`);
    manifest.value = (await response.json()) as CampusManifest;
    showReferenceMap.value = manifest.value.referenceMap?.defaultVisible ?? false;
    if (manifest.value.presentation.renderedRoofCards) {
      throw new Error('地图包意外包含屋顶字牌，已停止加载。');
    }

    renderer = new THREE.WebGLRenderer({
      antialias: true,
      logarithmicDepthBuffer: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    renderer.setClearColor(0xe1e5f0);
    renderer.domElement.setAttribute('aria-label', '行署校区三维地图画布');
    host.value.append(renderer.domElement);

    scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xf9faff, 0x6a728e, 2.55));
    const sun = new THREE.DirectionalLight(0xffffff, 2.05);
    sun.position.set(-220, 380, 160);
    scene.add(sun);

    camera = new THREE.PerspectiveCamera(44, 1, 1, 1800);
    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.addEventListener('start', clearView);
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.minDistance = 35;
    controls.maxDistance = 1500;

    const modelUrl = new URL(manifest.value.model.uri, manifestUrl).href;
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(modelUrl, (event) => {
      if (!event.total) return;
      loadingText.value = `正在加载地图… ${Math.round((event.loaded / event.total) * 100)}%`;
    });
    modelRoot = gltf.scene;
    modelRoot.name = 'xingshu-campus-model';
    modelRoot.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      const material = node.material;
      if (material instanceof THREE.MeshStandardMaterial && material.name in modelPalette) {
        material.color.setHex(modelPalette[material.name]);
      }
    });
    scene.add(modelRoot);

    const boundsObjects: THREE.Object3D[] = [];
    for (const layer of manifest.value.semanticLayers) {
      const node = modelRoot.getObjectByName(layer.nodeName);
      if (node) {
        semanticNodes.set(layer.id, node);
        boundsObjects.push(node);
      }
    }
    for (const feature of manifest.value.features) {
      const root = modelRoot.getObjectByName(`feature__${feature.id}`);
      if (!root) continue;
      featureRoots.set(feature.id, root);
      boundsObjects.push(root);
      root.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        selectableMeshes.push(object);
        const outline = new THREE.LineSegments(
          new THREE.EdgesGeometry(object.geometry, 34),
          outlineMaterial,
        );
        outline.name = 'ink-outline';
        outline.renderOrder = 30;
        object.add(outline);
        generatedOutlines.push(outline);
      });
    }
    if (featureRoots.size !== manifest.value.model.featureCount) {
      throw new Error(
        `建筑节点不完整（${featureRoots.size}/${manifest.value.model.featureCount}）`,
      );
    }

    campusBounds = new THREE.Box3();
    for (const object of boundsObjects) campusBounds.expandByObject(object);
    applyLayerVisibility();
    selectedId.value = features.value[0]?.id ?? '';
    updateSelectionHelper();
    resizeObserver = new ResizeObserver(resizeRenderer);
    resizeObserver.observe(host.value);
    renderer.domElement.addEventListener('pointerdown', handlePointerDown);
    renderer.domElement.addEventListener('pointerup', handlePointerUp);
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    resizeRenderer();
    fitCampus(true);
    isReady.value = true;
    loadingText.value = '地图已加载';
    animate();
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '地图加载失败';
    loadingText.value = '加载失败';
  }
}

function disposeMap() {
  cancelAnimationFrame(animationFrame);
  resizeObserver?.disconnect();
  document.removeEventListener('fullscreenchange', handleFullscreenChange);
  if (renderer) {
    renderer.domElement.removeEventListener('pointerdown', handlePointerDown);
    renderer.domElement.removeEventListener('pointerup', handlePointerUp);
  }
  controls?.removeEventListener('start', clearView);
  controls?.dispose();
  if (selectionHelper) disposeHelper(selectionHelper);
  if (referenceMapMesh) {
    scene?.remove(referenceMapMesh);
    referenceMapMesh.geometry.dispose();
    referenceMapMesh.material.dispose();
  }
  referenceMapTexture?.dispose();
  for (const outline of generatedOutlines) outline.geometry.dispose();
  outlineMaterial.dispose();
  modelRoot?.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    object.geometry.dispose();
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) material.dispose();
  });
  renderer?.dispose();
}

watch([showGround, showCampusRoads, showOuterRoads], applyLayerVisibility);
watch(showReferenceMap, () => void applyReferenceMapVisibility());
onMounted(initializeMap);
onBeforeUnmount(disposeMap);
</script>

<template>
  <section
    id="xingshu-map-title"
    ref="shell"
    class="xingshu-map-shell"
    aria-label="行署校区三维地图"
  >
    <div class="xingshu-map-toolbar" aria-label="地图控制栏">
      <label class="xingshu-map-select">
        <ReaderIcon name="pin" />
        <select
          aria-label="选择建筑"
          :value="selectedId"
          :disabled="!isReady"
          @change="handleSelectChange"
        >
          <option v-for="feature in features" :key="feature.id" :value="feature.id">
            {{ feature.name }} · {{ feature.id }}
          </option>
        </select>
        <ReaderIcon name="next" />
      </label>
      <div class="xingshu-map-actions">
        <div class="map-views" role="group" aria-label="地图视角">
          <SelectionMarker :selected="view" />
          <button
            type="button"
            :aria-pressed="view === 'top'"
            :disabled="!isReady"
            @click="fitCampus(true)"
          >
            顶视图
          </button>
          <button
            type="button"
            :aria-pressed="view === 'angle'"
            :disabled="!isReady"
            @click="fitCampus(false)"
          >
            斜视图
          </button>
        </div>
        <button type="button" :disabled="!isReady" @click="focusSelected">
          <ReaderIcon name="locate" />定位建筑
        </button>
        <button type="button" :disabled="!isReady" @click="toggleFullscreen">
          <ReaderIcon :name="isFullscreen ? 'shrink' : 'expand'" />{{
            isFullscreen ? '退出全屏' : '全屏查看'
          }}
        </button>
      </div>
    </div>

    <div class="xingshu-map-stage-wrap">
      <div ref="host" class="xingshu-map-stage" aria-live="polite">
        <div v-if="!isReady" class="xingshu-map-loading">
          <strong>{{ loadingText }}</strong>
          <span v-if="errorMessage">{{ errorMessage }}</span>
        </div>
      </div>
      <div v-if="isFullscreen" class="xingshu-map-hint">
        拖动旋转 · 滚轮或双指缩放 · 点击白模选择建筑
      </div>
    </div>

    <footer class="xingshu-map-footer">
      <div class="xingshu-map-details">
        <template v-if="selectedFeature">
          <strong>{{ selectedFeature.name }}</strong>
          <span>{{ selectedFeature.id }}</span>
          <span>{{ selectedFeature.ownerTile }}</span>
          <span>{{ selectedFeature.modelGrade }}</span>
          <em v-if="selectedFeature.verification === 'candidate'">名称或形态待核验</em>
        </template>
        <span v-else>请选择一栋建筑</span>
      </div>
      <fieldset class="xingshu-map-layers">
        <legend>图层</legend>
        <label><input v-model="showGround" type="checkbox" /> 地面与水体</label>
        <label><input v-model="showCampusRoads" type="checkbox" /> 校内道路</label>
        <label><input v-model="showOuterRoads" type="checkbox" /> 外围道路</label>
        <label title="默认关闭，仅供目视参考">
          <input
            v-model="showReferenceMap"
            type="checkbox"
            :disabled="!isReady || referenceLoading || !manifest?.referenceMap"
          />
          {{ referenceLoading ? '参考原图加载中' : '参考原图' }}
        </label>
      </fieldset>
      <span v-if="referenceError" class="xingshu-map-layer-error">{{ referenceError }}</span>
      <div class="xingshu-map-stats">
        <span>{{ manifest?.model.featureCount ?? 0 }} 栋</span>
        <span>{{ manifest?.model.triangles.toLocaleString() ?? '—' }} 三角面</span>
        <span>{{ modelSize }}</span>
        <a
          v-if="manifest?.attribution[0]"
          :href="manifest.attribution[0].url"
          target="_blank"
          rel="noreferrer"
        >
          © OpenStreetMap contributors
        </a>
      </div>
    </footer>
  </section>
</template>

<style scoped>
.xingshu-map-shell {
  --map-paper: #e1e5f0;
  --map-accent: var(--inside-accent);
  background: var(--scs-surface);
  border: 1px solid var(--scs-line);
  border-radius: 22px;
  color: var(--inside-ink);
  margin: 12px 0 22px;
  overflow: hidden;
}

.xingshu-map-toolbar,
.xingshu-map-footer {
  padding: 16px 18px;
}

.xingshu-map-toolbar {
  display: grid;
  gap: 18px;
  align-items: center;
  grid-template-columns: minmax(0, 1fr) auto;
}
.xingshu-map-select,
.xingshu-map-actions,
.map-views,
.xingshu-map-actions button {
  display: flex;
  align-items: center;
}
.xingshu-map-select {
  position: relative;
  min-width: 0;
  color: var(--inside-muted);
}
.xingshu-map-select select {
  appearance: none;
  padding: 0 38px 0 41px;
  width: 100%;
  cursor: pointer;
  height: 44px;
  color: var(--inside-ink);
  background: var(--inside-bg);
  border: 1px solid var(--inside-line);
  border-radius: 24px;
  font-size: 15px;
  text-overflow: ellipsis;
}
.xingshu-map-select svg {
  position: absolute;
  pointer-events: none;
  left: 14px;
}
.xingshu-map-select svg:last-child {
  left: auto;
  right: 15px;
  width: 16px;
  transform: rotate(90deg);
}
.xingshu-map-select select:focus-visible,
.xingshu-map-actions button:focus-visible {
  outline: 2px solid var(--map-accent);
  outline-offset: 2px;
}
.xingshu-map-actions {
  gap: 10px;
}
.xingshu-map-actions button {
  justify-content: center;
  cursor: pointer;
  font-size: 14px;
  font-weight: 520;
  min-height: 42px;
  gap: 6px;
  padding: 0 14px;
  white-space: nowrap;
  color: var(--inside-muted);
  border-radius: 24px;
}
.map-views {
  position: relative;
  padding: 3px;
  isolation: isolate;
}
.map-views :deep(.liquid-lens) {
  position: absolute;
  left: 0;
  top: 3px;
  bottom: 3px;
}
.map-views button {
  flex: 1;
  min-height: 36px;
}
.xingshu-map-actions > button {
  background: var(--inside-bg);
  color: var(--inside-accent);
}
.xingshu-map-actions button:hover:not(:disabled),
.xingshu-map-actions button[aria-pressed='true'] {
  color: var(--inside-ink);
  font-weight: 620;
}
.xingshu-map-actions button:hover:not(:disabled, [aria-pressed]) {
  background: var(--inside-soft);
}

.xingshu-map-actions button:disabled,
.xingshu-map-select select:disabled {
  cursor: wait;
  opacity: 0.5;
}

.xingshu-map-stage-wrap {
  position: relative;
}

.xingshu-map-stage {
  background: var(--map-paper);
  border-top: 1px solid var(--scs-line);
  border-bottom: 1px solid var(--scs-line);
  height: clamp(420px, 60vh, 680px);
  overflow: hidden;
  position: relative;
  touch-action: none;
}

.xingshu-map-stage :deep(canvas) {
  display: block;
  height: 100%;
  outline: none;
  width: 100%;
}

.xingshu-map-loading {
  align-items: center;
  color: #222a4a;
  display: grid;
  gap: 6px;
  inset: 0;
  justify-items: center;
  padding: 28px;
  place-content: center;
  position: absolute;
  text-align: center;
}

.xingshu-map-loading span {
  font-size: 13px;
}

.xingshu-map-hint {
  backdrop-filter: blur(6px);
  background: rgba(15, 23, 42, 0.72);
  border-radius: 999px;
  bottom: 12px;
  color: #f1f5f9;
  font-size: 12px;
  left: 50%;
  padding: 6px 12px;
  pointer-events: none;
  position: absolute;
  transform: translateX(-50%);
  white-space: nowrap;
}

.xingshu-map-footer {
  align-items: center;
  display: grid;
  gap: 12px;
  grid-template-columns: minmax(170px, 1fr) auto;
}

.xingshu-map-details,
.xingshu-map-stats {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 6px 10px;
}

.xingshu-map-details strong {
  color: var(--vp-c-text-1);
  font-size: 15px;
}

.xingshu-map-details span,
.xingshu-map-details em,
.xingshu-map-stats {
  color: var(--scs-muted);
  font-size: 12.5px;
}

.xingshu-map-details em {
  background: var(--scs-warning-bg);
  border: 1px solid color-mix(in srgb, var(--scs-warning-border), transparent 45%);
  border-radius: 999px;
  color: var(--scs-warning-text);
  font-size: 12px;
  font-style: normal;
  font-weight: 600;
  padding: 2px 8px;
}

.xingshu-map-layers {
  border: 0;
  display: flex;
  gap: 8px 12px;
  margin: 0;
  padding: 0;
}

.xingshu-map-layers legend {
  height: 0;
  overflow: hidden;
  position: absolute;
  width: 0;
}

.xingshu-map-layers label {
  align-items: center;
  color: var(--scs-muted);
  cursor: pointer;
  display: flex;
  font-size: 13px;
  gap: 6px;
  white-space: nowrap;
}

.xingshu-map-layers input {
  accent-color: var(--map-accent);
}

.xingshu-map-layers input:disabled {
  cursor: wait;
  opacity: 0.55;
}

.xingshu-map-layer-error {
  color: var(--scs-danger-text);
  font-size: 12px;
  font-weight: 600;
}

.xingshu-map-stats {
  border-top: 1px dashed var(--scs-line);
  color: var(--scs-subtle);
  grid-column: 1 / -1;
  padding-top: 10px;
}

.vp-doc .xingshu-map-stats a {
  color: var(--scs-muted);
  font-weight: 600;
  text-decoration: none;
}

.vp-doc .xingshu-map-stats a:hover {
  color: var(--map-accent);
}

.xingshu-map-shell:fullscreen {
  border: 0;
  border-radius: 0;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  height: 100vh;
  margin: 0;
  width: 100vw;
}

.xingshu-map-shell:fullscreen .xingshu-map-stage {
  height: 100%;
}

@media (max-width: 840px) {
  .xingshu-map-toolbar,
  .xingshu-map-footer {
    padding: 12px;
    min-width: 0;
  }

  .xingshu-map-toolbar,
  .xingshu-map-footer {
    grid-template-columns: 1fr;
  }

  .xingshu-map-toolbar {
    gap: 10px;
  }
  .xingshu-map-actions {
    display: grid;
    grid-template-columns: minmax(155px, 1.2fr) repeat(2, minmax(0, 1fr));
    gap: 6px;
  }
  .xingshu-map-actions button {
    padding-inline: 8px;
  }
  .xingshu-map-select select {
    font-size: 16px;
  }

  .xingshu-map-stage {
    height: clamp(350px, 54svh, 530px);
  }

  .xingshu-map-layers {
    min-width: 0;
    flex-wrap: wrap;
  }

  .xingshu-map-hint {
    max-width: calc(100% - 24px);
    overflow: hidden;
    text-overflow: ellipsis;
  }
}

@media (max-width: 540px) {
  .xingshu-map-actions {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .map-views {
    grid-column: 1/-1;
  }
  .xingshu-map-actions > button {
    font-size: 13px;
  }
  .xingshu-map-toolbar,
  .xingshu-map-footer {
    padding: 10px;
  }
}
@media (max-height: 520px) {
  .xingshu-map-shell:fullscreen .xingshu-map-footer {
    max-height: 26svh;
    overflow-y: auto;
    padding: 6px 12px;
    gap: 5px;
  }
  .xingshu-map-shell:fullscreen .xingshu-map-hint {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .xingshu-map-actions button {
    transition: none;
  }
}
</style>
