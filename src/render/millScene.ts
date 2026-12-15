import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { WasmMillBridge } from '../wasm/bridge';
import { createSiliconeMaterial } from './siliconeShader';
import { SensorParallax } from '../input/sensorParallax';

export interface CutEvent {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

const PIGMENT_HEX = [0x00a8e8, 0xe6007e, 0xffd400, 0x222226, 0xf8f9fa];

export class MillScene {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;

  private bridge: WasmMillBridge;
  private colorArrayTex: THREE.DataArrayTexture;
  private heightTex: THREE.DataTexture;
  private bankTex!: THREE.DataTexture;
  private bankVolTex!: THREE.DataTexture;
  private siliconeMat: THREE.ShaderMaterial;

  private frontRollerMesh!: THREE.Mesh;
  private backRollerMesh!: THREE.Mesh;
  private siliconeMesh!: THREE.Mesh;
  private bankMesh!: THREE.Mesh;
  private bankMat!: THREE.MeshStandardMaterial;
  private frontGear!: THREE.Group;
  private backGear!: THREE.Group;
  private scraperBlade!: THREE.Group;

  // 5 Angled Sliding Pigment Boards (each board slides straight out along its angle when hovered/tapped)
  private rackSlots: {
    group: THREE.Group;
    origin: THREE.Vector3;
    target: THREE.Vector3;
    pull: number;
  }[] = [];
  private rackHitMeshes: THREE.Mesh[] = [];
  private barSliceTools!: THREE.Group;
  private isDraggingBarSlice = false;

  // 3D Pigment Bar Slicing state
  private barKnife!: THREE.Group;
  private barCutPlane!: THREE.Mesh;
  private barDropHighlight!: THREE.Mesh;
  private barDropArrow!: THREE.Group;
  private barActive = false;
  private barPigmentId = 0;
  private barSliceFrac = 0.25; // 0.06 .. 0.65 of bar width
  private readonly barLength = 2.6;

  // Falling low-poly pigment block animation
  private fallingBlock: {
    mesh: THREE.Mesh;
    vy: number;
    life: number;
    squashing: boolean;
  } | null = null;

  // Scraper swipe state
  private scraperActive = false;
  private isDraggingCut = false;
  private cutStartUV: THREE.Vector2 | null = null;
  private cutEndUV: THREE.Vector2 | null = null;
  private cutStartAdvected = 0;
  private prevMaterialUV: THREE.Vector2 | null = null;
  private raycaster = new THREE.Raycaster();
  private fallbackPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.9);
  private _ndc = new THREE.Vector2();
  private _tmpVec3 = new THREE.Vector3();
  private _tmpUV = new THREE.Vector2();
  private pointerParallaxX = 0;
  private pointerParallaxY = 0;
  private readonly isTouchDevice: boolean;
  public readonly sensorParallax = new SensorParallax(20);
  private canvasRect!: DOMRect;
  private cachedClayUnitGeo!: THREE.BoxGeometry;

  // Curved silicone flap fold-over animation when slice_and_fold triggers
  private foldFlapAnim: {
    mesh: THREE.Mesh;
    pivot: THREE.Group;
    progress: number;
    duration: number;
    flipSign: number;
  } | null = null;

  // Offscreen WebGLRenderTarget for non-stalling peak-marble snapshot
  private marbleTarget: THREE.WebGLRenderTarget;
  private hasMarbleSnapshot = false;

  // Animated Swiss-roll cylinder for progressive roll-up -> 90-degree vertical re-feed
  private rollAnim: {
    mesh: THREE.Mesh;
    pinchUniform: { value: number };
    startX: number;
    rollLen: number;
    progress: number;
    duration: number;
    applied: boolean;
    lastFeedP: number;
    onPeelProgress: (frac: number) => void;
    onApply: () => void;
    onFeedIncrement: (delta: number) => void;
  } | null = null;

  // Celebration / lock-in golden glow & 3D sparkle burst
  private goldGlow = 0;
  private goldGlowTarget = 0;
  private goldBurstTimer = 0;
  private camPunch = 0;
  private goldParticles: {
    mesh: THREE.Mesh;
    vel: THREE.Vector3;
    rotVel: THREE.Vector3;
    life: number;
    maxLife: number;
  }[] = [];
  private goldParticleGeo: THREE.OctahedronGeometry | null = null;

  public onSliceCut?: (cut: CutEvent) => void;
  public onChopPigment?: (pigmentId: number, grams: number) => void;
  public onSelectPigment?: (pigmentId: number) => void;
  public onSlicePreview?: (info: { pid: number; grams: number; clientX: number; clientY: number } | null) => void;

  private readonly rollerRadius = 0.95;
  private readonly rollerWidth = 4.6;

  constructor(canvas: HTMLCanvasElement, bridge: WasmMillBridge) {
    this.bridge = bridge;
    const gridW = bridge.engine.grid_w();
    const gridH = bridge.engine.grid_h();
    const layers = bridge.engine.layers();

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.98;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xefe0cc);
    this.scene.fog = new THREE.Fog(0xefe0cc, 15, 32);

    // Balanced studio PMREM (rich contrast, clean metallic sheen without washing out colors)
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const studioEnv = this.createPastelStudioEnv();
    this.scene.environment = pmrem.fromScene(studioEnv, 0.06).texture;
    this.scene.environmentIntensity = 0.40;
    pmrem.dispose();

    // Pulled-back front-elevated camera so all 5 top pigment boards & bench props frame cleanly
    const aspect = window.innerWidth / window.innerHeight;
    const fov = this.computeResponsiveFov(window.innerWidth, window.innerHeight);
    this.camera = new THREE.PerspectiveCamera(fov, aspect, 0.1, 50);
    this.camera.position.set(0, 5.15, 8.15);
    this.camera.lookAt(0, 0.20, -0.05);

    // Zero-copy GPU textures bound to Wasm linear memory
    const views = bridge.getViews();
    this.colorArrayTex = new THREE.DataArrayTexture(views.colorGrid, gridW, gridH, layers);
    this.colorArrayTex.format = THREE.RGBAFormat;
    this.colorArrayTex.type = THREE.UnsignedByteType;
    this.colorArrayTex.colorSpace = THREE.SRGBColorSpace;
    this.colorArrayTex.minFilter = THREE.LinearFilter;
    this.colorArrayTex.magFilter = THREE.LinearFilter;
    this.colorArrayTex.wrapS = THREE.ClampToEdgeWrapping;
    this.colorArrayTex.wrapT = THREE.RepeatWrapping;
    this.colorArrayTex.generateMipmaps = false;
    this.colorArrayTex.needsUpdate = true;

    this.heightTex = new THREE.DataTexture(
      views.heightfield,
      gridW,
      gridH,
      THREE.RedFormat,
      THREE.FloatType
    );
    this.heightTex.minFilter = THREE.LinearFilter;
    this.heightTex.magFilter = THREE.LinearFilter;
    this.heightTex.wrapS = THREE.ClampToEdgeWrapping;
    this.heightTex.wrapT = THREE.RepeatWrapping;
    this.heightTex.generateMipmaps = false;
    this.heightTex.needsUpdate = true;

    this.bankTex = new THREE.DataTexture(
      views.bankColors,
      layers,
      gridW,
      THREE.RGBAFormat,
      THREE.UnsignedByteType
    );
    this.bankTex.colorSpace = THREE.SRGBColorSpace;
    this.bankTex.minFilter = THREE.LinearFilter;
    this.bankTex.magFilter = THREE.LinearFilter;
    this.bankTex.wrapS = THREE.RepeatWrapping;
    this.bankTex.wrapT = THREE.ClampToEdgeWrapping;
    this.bankTex.needsUpdate = true;

    this.bankVolTex = new THREE.DataTexture(
      views.bankVolume,
      gridW,
      1,
      THREE.RedFormat,
      THREE.FloatType
    );
    this.bankVolTex.minFilter = THREE.LinearFilter;
    this.bankVolTex.magFilter = THREE.LinearFilter;
    this.bankVolTex.wrapS = THREE.ClampToEdgeWrapping;
    this.bankVolTex.wrapT = THREE.ClampToEdgeWrapping;
    this.bankVolTex.needsUpdate = true;

    this.siliconeMat = createSiliconeMaterial(this.colorArrayTex, this.heightTex, gridW, gridH);
    this.marbleTarget = new THREE.WebGLRenderTarget(512, 512, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
    });

    this.setupLighting();
    this.buildEnvironment();
    this.buildMillMachine();
    this.cachedClayUnitGeo = this.createClayGeometry(1.0, 0.28, 0.38, 4);
    this.isTouchDevice =
      window.matchMedia?.('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
    this.sensorParallax.tryAutoStart();
    this.canvasRect = canvas.getBoundingClientRect();
    this.bindPointerEvents(canvas);
    window.addEventListener('resize', this.handleResize);
  }

  public enableSensorParallax(): Promise<boolean> {
    return this.sensorParallax.requestAndEnable();
  }

  private computeResponsiveFov(w: number, h: number): number {
    const aspect = w / Math.max(1, h);
    if (aspect < 0.85) return 46;
    if (aspect > 1.75 && h < 520) return 38;
    return 36;
  }

  private createPastelStudioEnv(): THREE.Scene {
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0xdcc8b0);

    const skyMat = new THREE.MeshBasicMaterial({ color: 0xfff8ee });
    const topPanel = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), skyMat);
    topPanel.position.set(0, 8, 0);
    topPanel.rotation.x = Math.PI / 2;
    envScene.add(topPanel);

    const warmPanel = new THREE.Mesh(
      new THREE.PlaneGeometry(12, 9),
      new THREE.MeshBasicMaterial({ color: 0xffd3a3 })
    );
    warmPanel.position.set(7, 3, 4);
    warmPanel.lookAt(0, 0, 0);
    envScene.add(warmPanel);

    const coolPanel = new THREE.Mesh(
      new THREE.PlaneGeometry(12, 9),
      new THREE.MeshBasicMaterial({ color: 0xbfe2ff })
    );
    coolPanel.position.set(-7, 3, -3);
    coolPanel.lookAt(0, 0, 0);
    envScene.add(coolPanel);

    const floorBounce = new THREE.Mesh(
      new THREE.PlaneGeometry(20, 20),
      new THREE.MeshBasicMaterial({ color: 0x946b54 })
    );
    floorBounce.position.set(0, -6, 0);
    floorBounce.rotation.x = -Math.PI / 2;
    envScene.add(floorBounce);

    return envScene;
  }

  private setupLighting(): void {
    // Rich shadow-contrast studio lighting (warm sun key + cool/mauve shadow fill)
    const hemi = new THREE.HemisphereLight(0xfff5e6, 0x7c5848, 0.58);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xfff2da, 2.05);
    key.position.set(5.5, 9.5, 5.5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 25;
    key.shadow.camera.left = -5.5;
    key.shadow.camera.right = 5.5;
    key.shadow.camera.top = 5.5;
    key.shadow.camera.bottom = -5.5;
    key.shadow.bias = -0.0008;
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0xb3deff, 0.55);
    rim.position.set(-6, 4.5, -5);
    this.scene.add(rim);
  }

  private createWoodTextures(): { map: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
    const size = 256;
    const colCanvas = document.createElement('canvas');
    colCanvas.width = size;
    colCanvas.height = size;
    const ctx = colCanvas.getContext('2d')!;

    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bCtx = bumpCanvas.getContext('2d')!;

    ctx.fillStyle = '#d8a26a';
    ctx.fillRect(0, 0, size, size);
    bCtx.fillStyle = '#808080';
    bCtx.fillRect(0, 0, size, size);

    for (let y = 0; y < size; y += 2) {
      const wave = Math.sin(y * 0.08) * 8 + Math.cos(y * 0.23) * 4;
      const shade = Math.floor(wave + (Math.sin(y * 1.7) * 5));
      ctx.fillStyle = shade > 0 ? `rgba(255, 232, 198, 0.08)` : `rgba(110, 62, 22, 0.08)`;
      ctx.fillRect(0, y, size, 2);

      const g = Math.max(0, Math.min(255, 128 + shade * 2));
      bCtx.fillStyle = `rgb(${g},${g},${g})`;
      bCtx.fillRect(0, y, size, 2);
    }

    const map = new THREE.CanvasTexture(colCanvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = THREE.RepeatWrapping;
    map.wrapT = THREE.RepeatWrapping;
    map.repeat.set(3, 2);

    const bump = new THREE.CanvasTexture(bumpCanvas);
    bump.wrapS = THREE.RepeatWrapping;
    bump.wrapT = THREE.RepeatWrapping;
    bump.repeat.set(3, 2);

    return { map, bump };
  }

  private createBrushedMetalTexture(): THREE.CanvasTexture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#888888';
    ctx.fillRect(0, 0, size, size);
    for (let y = 0; y < size; y++) {
      const v = 115 + Math.floor(Math.sin(y * 2.9) * 18 + Math.cos(y * 7.1) * 10);
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(0, y, size, 1);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(2, 4);
    return tex;
  }

  private createContactShadowTexture(): THREE.CanvasTexture {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const grad = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(92, 54, 34, 0.30)');
    grad.addColorStop(0.55, 'rgba(92, 54, 34, 0.12)');
    grad.addColorStop(1, 'rgba(92, 54, 34, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(canvas);
    return tex;
  }

  private createCuttingMatTexture(): THREE.CanvasTexture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#2c3540';
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 2;
    for (let i = 0; i <= size; i += 32) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(size, i);
      ctx.stroke();
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(6, 4);
    return tex;
  }

  private buildEnvironment(): void {
    // Seamless warm sand studio cyclorama floor (blends into THREE.Fog)
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0xe8d5bc,
      roughness: 0.94,
      metalness: 0.0,
    });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(70, 70), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -1.26;
    floor.receiveShadow = true;
    this.scene.add(floor);

    // Stylized dark-slate workshop cutting mat under the mill & props for crisp color contrast
    const matTex = this.createCuttingMatTexture();
    const cuttingMat = new THREE.MeshStandardMaterial({
      map: matTex,
      roughness: 0.85,
      metalness: 0.04,
    });
    const matMesh = new THREE.Mesh(new RoundedBoxGeometry(9.6, 0.06, 5.8, 2, 0.03), cuttingMat);
    matMesh.position.set(0, -1.24, 0.02);
    matMesh.receiveShadow = true;
    this.scene.add(matMesh);

    const aoTex = this.createContactShadowTexture();
    const aoMat = new THREE.MeshBasicMaterial({
      map: aoTex,
      transparent: true,
      depthWrite: false,
    });

    // Soft Contact AO shadow beneath the mill machine
    const millShadow = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 5.4), aoMat);
    millShadow.rotation.x = -Math.PI / 2;
    millShadow.position.set(0, -1.205, 0.05);
    this.scene.add(millShadow);

    // Stylized smooth cylindrical CMYKW pigment jars on the left studio floor
    const jarMat = new THREE.MeshPhysicalMaterial({
      color: 0xfffaf2,
      roughness: 0.35,
      clearcoat: 0.25,
    });
    const jarGeo = new THREE.CylinderGeometry(0.32, 0.34, 0.26, 24);
    const clayPuckGeo = new THREE.CylinderGeometry(0.25, 0.26, 0.12, 24);
    const jarAoGeo = new THREE.PlaneGeometry(0.95, 0.95);

    PIGMENT_HEX.forEach((hex, idx) => {
      const jarGroup = new THREE.Group();
      const base = new THREE.Mesh(jarGeo, jarMat);
      base.castShadow = true;
      base.receiveShadow = true;
      jarGroup.add(base);

      const clay = new THREE.Mesh(
        clayPuckGeo,
        new THREE.MeshStandardMaterial({ color: hex, roughness: 0.34 })
      );
      clay.position.y = 0.11;
      clay.castShadow = true;
      jarGroup.add(clay);

      const jarAo = new THREE.Mesh(jarAoGeo, aoMat);
      jarAo.rotation.x = -Math.PI / 2;
      jarAo.position.y = -0.125;
      jarGroup.add(jarAo);

      const row = Math.floor(idx / 2);
      const col = idx % 2;
      jarGroup.position.set(-4.1 + col * 0.86, -1.11, -1.15 + row * 0.88);
      this.scene.add(jarGroup);
    });

    // Playful stacked silicone sample pucks on the right side
    const sampleColors = [0xf4a261, 0x2a9d8f, 0xe76f51];
    const puckGeo = new THREE.CylinderGeometry(0.32, 0.34, 0.10, 24);
    const puckAo = new THREE.Mesh(new THREE.PlaneGeometry(0.92, 0.92), aoMat);
    puckAo.rotation.x = -Math.PI / 2;
    puckAo.position.set(3.85, -1.235, 0.85);
    this.scene.add(puckAo);

    sampleColors.forEach((hex, idx) => {
      const puck = new THREE.Mesh(
        puckGeo,
        new THREE.MeshPhysicalMaterial({ color: hex, roughness: 0.28, clearcoat: 0.35 })
      );
      puck.position.set(3.85 + (idx === 2 ? 0.04 : 0), -1.19 + idx * 0.105, 0.85 - (idx === 1 ? 0.03 : 0));
      puck.castShadow = true;
      puck.receiveShadow = true;
      this.scene.add(puck);
    });
  }

  private createLowPolyGear(radius: number, teeth: number, color: number): THREE.Group {
    const group = new THREE.Group();
    const mat = new THREE.MeshPhysicalMaterial({
      color,
      roughness: 0.36,
      metalness: 0.25,
      clearcoat: 0.25,
    });

    const core = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.78, radius * 0.78, 0.24, 24), mat);
    core.rotation.z = Math.PI / 2;
    core.castShadow = true;
    group.add(core);

    const toothGeo = new RoundedBoxGeometry(0.22, radius * 0.34, radius * 0.28, 2, 0.03);
    for (let i = 0; i < teeth; i++) {
      const a = (i / teeth) * Math.PI * 2;
      const tooth = new THREE.Mesh(toothGeo, mat);
      tooth.position.set(0, Math.cos(a) * radius * 0.85, Math.sin(a) * radius * 0.85);
      tooth.rotation.x = -a;
      tooth.castShadow = true;
      group.add(tooth);
    }
    return group;
  }

  private buildMillMachine(): void {
    const brushedTex = this.createBrushedMetalTexture();
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0xc2cad6,
      roughness: 0.24,
      metalness: 0.78,
      roughnessMap: brushedTex,
      bumpMap: brushedTex,
      bumpScale: 0.006,
    });
    const frameMat = new THREE.MeshPhysicalMaterial({
      color: 0x1b5964, // Rich deep industrial teal
      roughness: 0.42,
      metalness: 0.12,
      clearcoat: 0.32,
      clearcoatRoughness: 0.28,
    });
    const accentMat = new THREE.MeshPhysicalMaterial({
      color: 0xeb6424, // Vivid safety orange cheek guards
      roughness: 0.38,
      metalness: 0.10,
      clearcoat: 0.35,
      clearcoatRoughness: 0.25,
    });

    // Side cheek housings + rounded bearing caps, pillow blocks & bolts
    const cheekGeo = new RoundedBoxGeometry(0.42, 1.92, 4.46, 3, 0.06);
    const capGeo = new RoundedBoxGeometry(0.48, 0.28, 4.62, 3, 0.05);
    const boltGeo = new THREE.CylinderGeometry(0.08, 0.08, 0.14, 6);
    const collarGeo = new THREE.CylinderGeometry(0.44, 0.44, 0.12, 20);
    const wheelRingGeo = new THREE.TorusGeometry(0.18, 0.035, 10, 20);
    const chromeMat = new THREE.MeshStandardMaterial({
      color: 0xd8e0eb,
      roughness: 0.18,
      metalness: 0.88,
      roughnessMap: brushedTex,
    });
    const darkSteelMat = new THREE.MeshStandardMaterial({
      color: 0x3b424d,
      roughness: 0.38,
      metalness: 0.75,
    });

    for (const side of [-1, 1]) {
      const sideX = side * (this.rollerWidth / 2 + 0.21);
      const cheek = new THREE.Mesh(cheekGeo, frameMat);
      cheek.position.set(sideX, -0.25, 0);
      cheek.castShadow = true;
      cheek.receiveShadow = true;
      this.scene.add(cheek);

      const cap = new THREE.Mesh(capGeo, accentMat);
      cap.position.set(sideX, 0.75, 0);
      cap.castShadow = true;
      this.scene.add(cap);

      // Bearing pillow blocks & hex bolts at both roller shafts
      for (const bz of [-1.04, 1.04]) {
        const bolt = new THREE.Mesh(boltGeo, chromeMat);
        bolt.position.set(sideX, 0.94, bz);
        bolt.castShadow = true;
        this.scene.add(bolt);

        const collar = new THREE.Mesh(collarGeo, darkSteelMat);
        collar.rotation.z = Math.PI / 2;
        collar.position.set(side * (this.rollerWidth / 2 + 0.02), 0.1, bz);
        collar.castShadow = true;
        this.scene.add(collar);
      }

      // V-shaped cheek guide / nip plow between rollers
      const plow = new THREE.Mesh(new RoundedBoxGeometry(0.08, 0.56, 0.82, 2, 0.02), accentMat);
      plow.position.set(side * (this.rollerWidth / 2 - 0.02), 0.58, 0);
      plow.castShadow = true;
      this.scene.add(plow);

      // Front nip-gap adjustment handwheel
      const handwheel = new THREE.Mesh(wheelRingGeo, darkSteelMat);
      handwheel.rotation.y = Math.PI / 2;
      handwheel.position.set(side * (this.rollerWidth / 2 + 0.45), 0.1, 1.82);
      handwheel.castShadow = true;
      this.scene.add(handwheel);
    }

    // Industrial E-Stop button box on the right-front housing
    const estopBox = new THREE.Mesh(
      new RoundedBoxGeometry(0.16, 0.28, 0.28, 2, 0.03),
      new THREE.MeshStandardMaterial({ color: 0xf4c430, roughness: 0.4 })
    );
    estopBox.position.set(this.rollerWidth / 2 + 0.45, -0.35, 1.82);
    estopBox.castShadow = true;
    this.scene.add(estopBox);

    const estopBtn = new THREE.Mesh(
      new THREE.CylinderGeometry(0.08, 0.09, 0.08, 16),
      new THREE.MeshStandardMaterial({ color: 0xd92638, roughness: 0.35 })
    );
    estopBtn.rotation.z = -Math.PI / 2;
    estopBtn.position.set(this.rollerWidth / 2 + 0.54, -0.35, 1.82);
    this.scene.add(estopBtn);

    // Stainless steel catch/drip tray beneath the rollers
    const tray = new THREE.Mesh(new RoundedBoxGeometry(this.rollerWidth - 0.1, 0.12, 3.8, 2, 0.03), chromeMat);
    tray.position.set(0, -1.12, 0);
    tray.receiveShadow = true;
    this.scene.add(tray);

    // Front chrome safety/guide bar
    const guideBar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.055, 0.055, this.rollerWidth + 0.3, 16),
      chromeMat
    );
    guideBar.rotation.z = Math.PI / 2;
    guideBar.position.set(0, 0.65, 2.22);
    guideBar.castShadow = true;
    this.scene.add(guideBar);

    // Back steel roller (1.0x speed)
    const rollerGeo = new THREE.CylinderGeometry(
      this.rollerRadius,
      this.rollerRadius,
      this.rollerWidth,
      36
    );
    this.backRollerMesh = new THREE.Mesh(rollerGeo, steelMat);
    this.backRollerMesh.rotation.z = Math.PI / 2;
    this.backRollerMesh.position.set(0, 0.1, -1.04);
    this.backRollerMesh.castShadow = true;
    this.backRollerMesh.receiveShadow = true;
    this.scene.add(this.backRollerMesh);

    // Front steel roller core (1.2x speed)
    this.frontRollerMesh = new THREE.Mesh(rollerGeo, steelMat);
    this.frontRollerMesh.rotation.z = Math.PI / 2;
    this.frontRollerMesh.position.set(0, 0.1, 1.04);
    this.frontRollerMesh.castShadow = true;
    this.frontRollerMesh.receiveShadow = true;
    this.scene.add(this.frontRollerMesh);

    // Subdivided silicone sleeve wrapping the front roller
    // CylinderGeometry UV: u wraps circumference, v runs along height.
    // We swap/orient so UV.x = axial width u, UV.y = circumference v.
    const sleeveGeo = new THREE.CylinderGeometry(
      this.rollerRadius + 0.02,
      this.rollerRadius + 0.02,
      this.rollerWidth - 0.06,
      128,
      128,
      true
    );
    const uvAttr = sleeveGeo.attributes.uv;
    for (let i = 0; i < uvAttr.count; i++) {
      const oldU = uvAttr.getX(i);
      const oldV = uvAttr.getY(i);
      uvAttr.setXY(i, oldV, oldU);
    }
    this.siliconeMesh = new THREE.Mesh(sleeveGeo, this.siliconeMat);
    this.siliconeMesh.rotation.z = Math.PI / 2;
    this.siliconeMesh.position.set(0, 0.1, 1.04);
    this.siliconeMesh.castShadow = true;
    this.siliconeMesh.receiveShadow = true;
    this.scene.add(this.siliconeMesh);

    // Dynamic Rolling Bank bead above the nip zone (live bankColors + helical kneading ripples!)
    this.bankMat = new THREE.MeshStandardMaterial({
      map: this.bankTex,
      bumpMap: this.bankTex,
      bumpScale: 0.045,
      roughness: 0.14,
      metalness: 0.02,
    });
    this.bankMat.onBeforeCompile = (shader) => {
      shader.uniforms.uBankVolTex = { value: this.bankVolTex };
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform sampler2D uBankVolTex;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           float bVol = texture2D(uBankVolTex, vec2(uv.y, 0.5)).r;
           float radScale = clamp(1.05 * sqrt(max(bVol, 0.0)), 0.0, 1.55);
           float ripple = sin(uv.x * 18.8495 + uv.y * 28.0) * 0.015
                        + cos(uv.x * 12.5663 - uv.y * 16.0) * 0.010;
           float finalRad = radScale * (1.0 + ripple * clamp(bVol, 0.2, 1.0));
           transformed.x *= finalRad;
           transformed.z *= finalRad;`
        );
    };
    const bankGeo = new THREE.CylinderGeometry(0.32, 0.32, this.rollerWidth - 0.14, 24, 128, true);
    this.bankMesh = new THREE.Mesh(bankGeo, this.bankMat);
    this.bankMesh.rotation.z = Math.PI / 2;
    this.bankMesh.position.set(0, 0.48, 0.0);
    this.bankMesh.castShadow = true;
    this.scene.add(this.bankMesh);

    // 3D Black Putty Scraper (油漆刮刀) for slicing & folding on the roller
    this.scraperBlade = this.createPuttyScraper();
    this.scraperBlade.visible = false;
    this.scene.add(this.scraperBlade);

    // 5 Angled Sliding Pigment Boards lined up at the top: hover or tap any board to slide it out!
    const wood = this.createWoodTextures();
    const boardGeo = new RoundedBoxGeometry(this.barLength + 0.45, 0.10, 0.88, 2, 0.03);
    const boardMat = new THREE.MeshStandardMaterial({
      map: wood.map,
      bumpMap: wood.bump,
      bumpScale: 0.008,
      roughness: 0.65,
      metalness: 0.02,
    });
    const sharedLoafGeo = this.createClayGeometry(this.barLength, 0.42, 0.56, 8);

    this.rackSlots = [];
    this.rackHitMeshes = [];
    for (let i = 0; i < 5; i++) {
      const slotGroup = new THREE.Group();
      const board = new THREE.Mesh(boardGeo, boardMat);
      board.position.y = -0.05;
      board.castShadow = true;
      board.receiveShadow = true;
      board.userData.pigmentId = i;

      const loafMat = new THREE.MeshPhysicalMaterial({
        color: PIGMENT_HEX[i],
        roughness: 0.36,
        clearcoat: 0.18,
      });
      const loaf = new THREE.Mesh(sharedLoafGeo, loafMat);
      loaf.position.y = 0.20;
      loaf.castShadow = true;
      loaf.userData.pigmentId = i;

      slotGroup.add(board, loaf);
      // Diagonal angle (~60 deg) pointing each board's front-right cutting end toward the roller
      slotGroup.rotation.set(0.26, -1.05, 0);
      slotGroup.scale.setScalar(0.52);

      const baseX = (i - 2) * 0.78 - 0.35;
      const origin = new THREE.Vector3(baseX, 2.02, -1.06);
      const target = new THREE.Vector3(baseX + 0.32, 1.94, -0.52);
      slotGroup.position.copy(origin);

      this.scene.add(slotGroup);
      this.rackSlots.push({ group: slotGroup, origin, target, pull: 0 });
      this.rackHitMeshes.push(board, loaf);
    }

    // Shared slicing tools (knife, cut plane, drop highlight & arrow) attached to whichever board slides out
    this.barSliceTools = new THREE.Group();
    this.barCutPlane = new THREE.Mesh(
      new THREE.BoxGeometry(0.025, 0.52, 0.68),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.88 })
    );
    this.barCutPlane.position.y = 0.22;

    this.barKnife = this.createPuttyScraper();
    this.barKnife.rotation.set(0.25, Math.PI / 2, 0);

    this.barDropHighlight = new THREE.Mesh(
      new THREE.BoxGeometry(1, 0.02, 0.72),
      new THREE.MeshBasicMaterial({ color: 0xf47c3c, transparent: true, opacity: 0.55 })
    );
    this.barDropHighlight.position.y = 0.01;

    this.barDropArrow = new THREE.Group();
    const arrowMat = new THREE.MeshBasicMaterial({ color: 0xf47c3c });
    const stem = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.22, 0.08), arrowMat);
    stem.position.y = 0.14;
    const head = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.18, 4), arrowMat);
    head.rotation.x = Math.PI;
    head.rotation.y = Math.PI / 4;
    this.barDropArrow.add(stem, head);
    this.barDropArrow.position.y = 0.68;

    this.barSliceTools.add(
      this.barCutPlane,
      this.barKnife,
      this.barDropHighlight,
      this.barDropArrow
    );
    this.barSliceTools.visible = false;
    this.scene.add(this.barSliceTools);

    // Kinematic meshing gears on the right side
    this.frontGear = this.createLowPolyGear(0.75, 10, 0xf4a261);
    this.frontGear.position.set(this.rollerWidth / 2 + 0.52, 0.1, 1.04);
    this.scene.add(this.frontGear);

    this.backGear = this.createLowPolyGear(0.75, 10, 0xe76f51);
    this.backGear.position.set(this.rollerWidth / 2 + 0.52, 0.1, -1.04);
    this.scene.add(this.backGear);
  }

  public setScraperMode(enabled: boolean): void {
    this.scraperActive = enabled;
    if (enabled) {
      this.closePigmentBar();
    } else {
      this.isDraggingCut = false;
    }
  }

  public openPigmentBar(pigmentId: number): void {
    const pid = Math.max(0, Math.min(this.rackSlots.length - 1, pigmentId));
    this.barPigmentId = pid;
    this.barActive = true;
    this.scraperActive = false;
    this.isDraggingCut = false;
    this.isDraggingBarSlice = false;

    this.barSliceFrac = 0.25;
    this.updateBarVisual();
    this.rackSlots[pid].group.add(this.barSliceTools);
    this.barSliceTools.visible = true;
  }

  public closePigmentBar(): void {
    this.barActive = false;
    this.isDraggingBarSlice = false;
    this.barSliceTools.visible = false;
  }

  private createPuttyScraper(): THREE.Group {
    const group = new THREE.Group();
    const steelBladeMat = new THREE.MeshStandardMaterial({
      color: 0xd8e0ea,
      roughness: 0.20,
      metalness: 0.82,
    });
    const gripMat = new THREE.MeshPhysicalMaterial({
      color: 0x262930,
      roughness: 0.48,
      clearcoat: 0.15,
    });

    // Wide trapezoidal stainless-steel scraper blade
    const shape = new THREE.Shape();
    shape.moveTo(-0.26, 0.0);
    shape.lineTo(0.26, 0.0);
    shape.lineTo(0.11, 0.44);
    shape.lineTo(-0.11, 0.44);
    shape.closePath();

    const bladeGeo = new THREE.ExtrudeGeometry(shape, {
      depth: 0.035,
      bevelEnabled: true,
      bevelThickness: 0.008,
      bevelSize: 0.008,
      bevelSegments: 1,
    });
    bladeGeo.center();
    const bladeMesh = new THREE.Mesh(bladeGeo, steelBladeMat);
    bladeMesh.position.y = 0.24;
    bladeMesh.castShadow = true;

    // Matte black ergonomic grip handle extending upward
    const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.075, 0.46, 10), gripMat);
    handle.position.y = 0.66;
    handle.castShadow = true;

    group.add(bladeMesh, handle);
    return group;
  }

  private updateBarVisual(): void {
    const f = THREE.MathUtils.clamp(this.barSliceFrac, 0.06, 0.65);
    const sliceW = this.barLength * f;
    const cutX = this.barLength * (0.5 - f);
    const sliceCenterX = cutX + sliceW * 0.5;

    this.barCutPlane.position.x = cutX;
    this.barKnife.position.set(cutX, 0.42, 0.05);

    this.barDropHighlight.scale.set(sliceW, 1, 1);
    this.barDropHighlight.position.x = sliceCenterX;
    this.barDropArrow.position.x = sliceCenterX;
  }

  public isScraperDragging(): boolean {
    return this.isDraggingCut;
  }

  private createClayGeometry(w: number, h: number, d: number, segs: number): THREE.BoxGeometry {
    const geo = new THREE.BoxGeometry(w, h, d, segs, segs, segs);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const wobble =
        Math.sin(x * 11.3 + y * 8.7) * 0.032 +
        Math.cos(z * 9.5 - x * 6.4) * 0.028 +
        Math.sin(y * 14.1 + z * 7.2) * 0.022;
      // Softly round corners + add organic hand-pinched clay irregularity
      const nx = x / (w * 0.5 || 1);
      const ny = y / (h * 0.5 || 1);
      const nz = z / (d * 0.5 || 1);
      const cornerRound = 1.0 - 0.07 * (nx * nx * ny * ny + ny * ny * nz * nz + nx * nx * nz * nz);
      pos.setXYZ(
        i,
        x * cornerRound * (1.0 + wobble),
        y * cornerRound * (1.0 + wobble * 1.1),
        z * cornerRound * (1.0 - wobble * 0.9)
      );
    }
    geo.computeVertexNormals();
    return geo;
  }

  private spawnCurvedFoldFlap(_u0: number, u1: number): void {
    if (this.foldFlapAnim) {
      this.scene.remove(this.foldFlapAnim.pivot);
      this.foldFlapAnim.mesh.geometry.dispose();
      (this.foldFlapAnim.mesh.material as THREE.Material).dispose();
    }
    const spanW = this.rollerWidth - 0.15;
    const clampedU1 = THREE.MathUtils.clamp(u1, 0.04, 0.96);
    // Hinge at the cut line u1; fold the smaller side so the flap never swings outside the roller cheeks
    const foldLeftToRight = clampedU1 <= 0.5;
    const flapSpan = Math.max(0.08, foldLeftToRight ? clampedU1 : 1.0 - clampedU1);
    const pivotX = (0.5 - clampedU1) * spanW;
    const flapW = flapSpan * spanW;

    // Curved silicone arc matching the front roller curvature
    const flapGeo = new THREE.CylinderGeometry(
      this.rollerRadius + 0.06,
      this.rollerRadius + 0.06,
      flapW,
      16,
      1,
      false,
      Math.PI * 0.12,
      Math.PI * 0.48
    );
    // Double-sided glossy silicone tinted with current roller average color
    const r = this.bridge.engine.avg_r() / 255;
    const g = this.bridge.engine.avg_g() / 255;
    const b = this.bridge.engine.avg_b() / 255;
    const flapMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(r, g, b),
      roughness: 0.20,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(flapGeo, flapMat);
    mesh.rotation.z = Math.PI / 2;
    // Offset relative to pivot so hinging around Z folds the flap cleanly onto the opposite side
    mesh.position.set(foldLeftToRight ? flapW * 0.5 : -flapW * 0.5, 0, 0);

    const pivot = new THREE.Group();
    pivot.position.set(pivotX, 0.14, 1.04);
    pivot.add(mesh);
    this.scene.add(pivot);

    this.foldFlapAnim = {
      mesh,
      pivot,
      progress: 0,
      duration: 0.95,
      flipSign: foldLeftToRight ? -1 : 1,
    };
  }

  public spawnFallingBlock(pigmentId: number, uNorm: number, grams: number): void {
    if (this.fallingBlock) {
      this.scene.remove(this.fallingBlock.mesh);
      (this.fallingBlock.mesh.material as THREE.Material).dispose();
    }
    // Match the actual sliced width from the 3D pigment bar (3g sliver -> 30g chunk)
    const t = THREE.MathUtils.clamp((grams - 3) / 27, 0, 1);
    const f = 0.06 + t * 0.59;
    const sliceW = this.barLength * f * 0.68;
    const mat = new THREE.MeshPhysicalMaterial({
      color: PIGMENT_HEX[pigmentId] ?? 0xffffff,
      roughness: 0.36,
      clearcoat: 0.18,
    });
    const mesh = new THREE.Mesh(this.cachedClayUnitGeo, mat);
    mesh.scale.set(sliceW, 1, 1);
    const worldX = (0.5 - uNorm) * (this.rollerWidth - 0.06);
    mesh.position.set(worldX, 3.1, 0.47);
    mesh.rotation.set(0.2, 0.4, 0.15);
    mesh.castShadow = true;
    this.scene.add(mesh);

    this.fallingBlock = { mesh, vy: -3.5, life: 0.45, squashing: false };
  }

  public triggerRollAndRefeed(
    onPeelProgress: (frac: number) => void,
    onApply: () => void,
    onFeedIncrement: (delta: number) => void
  ): void {
    if (this.rollAnim) return;
    const views = this.bridge.getViews();
    const gridW = this.bridge.engine.grid_w();
    const gridH = this.bridge.engine.grid_h();

    // Compute per-column silicone mass profile in Rust/Wasm (zero JS array allocation)
    const packedSpan = this.bridge.engine.compute_roll_profile();
    const minU = (packedSpan >>> 16) & 0xffff;
    const maxU = packedSpan & 0xffff;
    const colThick = views.rollColThick;
    const activeFrac = Math.max(0.25, (maxU - minU) / (gridW - 1));
    const rollLen = (this.rollerWidth - 0.14) * activeFrac;
    const centerU = (minU + maxU) * 0.5 / (gridW - 1);
    const startX = (0.5 - centerU) * (this.rollerWidth - 0.2);

    const rollGeo = new THREE.CylinderGeometry(0.38, 0.38, rollLen, 32, 48, false);
    const pos = rollGeo.attributes.position;
    const uvAttr = rollGeo.attributes.uv;
    const halfLen = rollLen * 0.5;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const uNorm = Math.min(1, Math.max(0, (y + halfLen) / (2 * halfLen)));
      const uIdx = Math.min(gridW - 1, Math.max(0, Math.round(minU + uNorm * (maxU - minU))));
      const thetaNorm = uvAttr.getX(i); // 0..1 around circumference
      const vIdx = Math.min(gridH - 1, Math.max(0, Math.round(thetaNorm * (gridH - 1))));
      const localH = views.heightfield[vIdx * gridW + uIdx];
      const blendedThick = colThick[uIdx] * 0.68 + localH * 0.32;
      // Clamp >= 0.16 so triangles never collapse; gives natural hand-rolled asymmetry
      const scaleR = Math.min(1.32, Math.max(0.16, 0.85 * Math.sqrt(Math.max(0.08, blendedThick))));
      pos.setX(i, pos.getX(i) * scaleR);
      pos.setZ(i, pos.getZ(i) * scaleR);
    }
    rollGeo.computeVertexNormals();

    const pinchUniform = { value: 0.0 };
    const rollMat = new THREE.MeshStandardMaterial({
      map: this.bankTex,
      roughness: 0.14,
      metalness: 0.02,
    });
    rollMat.onBeforeCompile = (shader) => {
      shader.uniforms.uPinch = pinchUniform;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform float uPinch;
           varying float vRollWorldY;`
        )
        .replace(
          '#include <beginnormal_vertex>',
          `#include <beginnormal_vertex>
           vec4 wPosN = modelMatrix * vec4(position, 1.0);
           float sqN = smoothstep(1.05, 0.48, wPosN.y) * uPinch;
           if (sqN > 0.001) {
             objectNormal = normalize(mix(objectNormal, vec3(0.0, 1.0, 0.15), sqN * 0.9));
           }`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           // Gentle bottom flare so the squeeze collar hugs the outside contact cleanly
           vec4 wPos = modelMatrix * vec4(transformed, 1.0);
           float squeeze = smoothstep(1.05, 0.45, wPos.y) * uPinch;
           transformed.x *= 1.0 + 0.25 * squeeze * squeeze;
           transformed.z *= 1.0 + 0.15 * squeeze * squeeze;
           vRollWorldY = (modelMatrix * vec4(transformed, 1.0)).y;`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           varying float vRollWorldY;`
        )
        .replace(
          '#include <clipping_planes_fragment>',
          `#include <clipping_planes_fragment>
           if (vRollWorldY < 0.35) discard;`
        );
    };
    const mesh = new THREE.Mesh(rollGeo, rollMat);
    mesh.rotation.z = Math.PI / 2;
    mesh.position.set(startX, 1.08, 1.05);
    mesh.scale.set(0.2, 1.0, 0.2);
    mesh.castShadow = true;
    this.scene.add(mesh);

    this.rollAnim = {
      mesh,
      pinchUniform,
      startX,
      rollLen,
      progress: 0,
      duration: 1.45,
      applied: false,
      lastFeedP: 0,
      onPeelProgress,
      onApply,
      onFeedIncrement,
    };
  }

  public isRolling(): boolean {
    return this.rollAnim !== null;
  }

  public setLockGlow(level: number): void {
    this.goldGlowTarget = Math.max(0, Math.min(0.55, level));
  }

  public triggerGoldClearEffect(): void {
    this.goldBurstTimer = 1.15;
    this.goldGlow = 1.0;
    this.goldGlowTarget = 0.42;
    this.camPunch = 1.0;

    // Spawn golden octahedron sparkles rising from the silicone roller
    if (!this.goldParticleGeo) {
      this.goldParticleGeo = new THREE.OctahedronGeometry(0.085, 0);
    }
    const geo = this.goldParticleGeo;
    for (let i = 0; i < 28; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: i % 3 === 0 ? 0xfff3b0 : i % 2 === 0 ? 0xffd43b : 0xf59f00,
        transparent: true,
        opacity: 1.0,
      });
      const mesh = new THREE.Mesh(geo, mat);
      const u = (Math.random() - 0.5) * 4.1;
      const theta = (Math.random() - 0.5) * 1.4;
      mesh.position.set(
        u,
        0.15 + Math.cos(theta) * 0.98,
        1.04 + Math.sin(theta) * 0.98
      );
      const speed = 1.8 + Math.random() * 2.8;
      const vel = new THREE.Vector3(
        (Math.random() - 0.5) * 2.4,
        speed,
        (Math.random() - 0.3) * 1.8
      );
      const rotVel = new THREE.Vector3(
        (Math.random() - 0.5) * 10,
        (Math.random() - 0.5) * 10,
        (Math.random() - 0.5) * 10
      );
      const maxLife = 0.75 + Math.random() * 0.45;
      this.scene.add(mesh);
      this.goldParticles.push({ mesh, vel, rotVel, life: maxLife, maxLife });
    }
  }

  public resetVisualEffects(): void {
    this.goldGlow = 0;
    this.goldGlowTarget = 0;
    this.goldBurstTimer = 0;
    this.camPunch = 0;
    this.siliconeMat.uniforms.uGoldGlow.value = 0;
    for (const p of this.goldParticles) {
      this.scene.remove(p.mesh);
      (p.mesh.material as THREE.Material).dispose();
    }
    this.goldParticles.length = 0;
  }

  public syncAndRender(dt: number, uploadTextures = true): void {
    if (uploadTextures) {
      const views = this.bridge.getViews();
      this.colorArrayTex.image.data = views.colorGrid;
      this.colorArrayTex.needsUpdate = true;

      this.heightTex.image.data = views.heightfield;
      this.heightTex.needsUpdate = true;

      this.bankTex.image.data = views.bankColors;
      this.bankTex.needsUpdate = true;
      this.bankTex.offset.x = (this.bankTex.offset.x + dt * 0.55) % 1.0;

      this.bankVolTex.image.data = views.bankVolume;
      this.bankVolTex.needsUpdate = true;
    }

    // Kinematic roller & gear rotation (top surfaces move into the nip)
    const angle = this.bridge.engine.roller_angle();
    this.frontGear.rotation.x = -angle;
    this.backGear.rotation.x = angle * (1.0 / 1.2);
    this.backRollerMesh.rotation.x = angle * (1.0 / 1.2);

    // Update falling low-poly pigment block (smooth squash & melt into silicone)
    if (this.fallingBlock) {
      const fb = this.fallingBlock;
      if (!fb.squashing) {
        fb.vy -= 16.0 * dt;
        fb.mesh.position.y += fb.vy * dt;
        if (fb.mesh.position.y <= 0.86) {
          fb.mesh.position.y = 0.86;
          fb.squashing = true;
          fb.life = 0.22;
        }
      } else {
        fb.life -= dt;
        const p = 1.0 - Math.max(0, fb.life) / 0.22;
        fb.mesh.scale.set(
          fb.mesh.scale.x + dt * 2.2,
          Math.max(0.05, 1.0 - p * 0.95),
          1.0 + p * 0.8
        );
        fb.mesh.position.y = 0.86 - p * 0.12;
        if (fb.life <= 0) {
          this.scene.remove(fb.mesh);
          (fb.mesh.material as THREE.Material).dispose();
          this.fallingBlock = null;
        }
      }
    }

    // Animate 3-phase Swiss-roll: (1) Roll up off roller -> (2) Lift & rotate 90° -> (3) Drop into nip
    if (this.rollAnim) {
      const ra = this.rollAnim;
      ra.progress += dt / ra.duration;
      const t = Math.min(1, ra.progress);

      if (t < 0.18) {
        // Phase 0: Progressively peel sheet off front roller while growing & spinning the roll (~0.65s)
        const p = t / 0.18;
        ra.onPeelProgress(p);
        const rGrow = 0.22 + 0.78 * Math.sqrt(p);
        ra.mesh.scale.set(rGrow, 1.0, rGrow);
        ra.mesh.position.x = ra.startX;
        ra.mesh.position.y = 1.08 + p * 0.32;
        ra.mesh.position.z = 1.05 - p * 0.25;
        ra.mesh.rotation.set(-p * 3.2, 0, Math.PI / 2);
      } else if (t < 0.33) {
        // Phase 1: Lift & stand the real flat-topped cylinder UPRIGHT above the nip (~0.54s)
        ra.onPeelProgress(1.0);
        const p = (t - 0.18) / 0.15;
        const ease = 1 - Math.pow(1 - p, 2);
        const targetY = 0.55 + ra.rollLen * 0.5;
        ra.mesh.position.x = THREE.MathUtils.lerp(ra.startX, 0, ease);
        ra.mesh.position.y = THREE.MathUtils.lerp(1.40, targetY, ease);
        ra.mesh.position.z = THREE.MathUtils.lerp(0.80, 0.04, ease);
        ra.mesh.rotation.set(ease * 0.16, 0, (Math.PI / 2) * (1 - ease));
        ra.mesh.scale.set(1, 1, 1);
      } else {
        // Phase 2: Feed the real upright flat-topped cylinder into the nip
        const p = (t - 0.33) / 0.67;
        ra.pinchUniform.value = Math.min(1.0, p * 2.5);
        ra.mesh.castShadow = false;
        ra.mesh.position.x = 0;
        ra.mesh.rotation.set(0.16, 0, 0);
        ra.mesh.position.y = 0.55 + ra.rollLen * 0.5 - p * ra.rollLen;
        ra.mesh.position.z = 0.04;
        ra.mesh.scale.set(1, 1, 1);

        if (!ra.applied && p >= 0.04) {
          ra.applied = true;
          ra.lastFeedP = p;
          ra.onApply();
        } else if (ra.applied) {
          const delta = (p - ra.lastFeedP) / 0.96;
          ra.lastFeedP = p;
          if (delta > 0) {
            ra.onFeedIncrement(delta);
          }
        }
      }

      if (t >= 1) {
        ra.onFeedIncrement(1.0);
        this.scene.remove(ra.mesh);
        ra.mesh.geometry.dispose();
        (ra.mesh.material as THREE.Material).dispose();
        this.rollAnim = null;
      }
    }

    // Smoothly slide each of the 5 angled boards forward when selected, and back when idle
    for (let i = 0; i < this.rackSlots.length; i++) {
      const slot = this.rackSlots[i];
      const goal = this.barActive && i === this.barPigmentId ? 1 : 0;
      if (slot.pull !== goal) {
        const step = dt * 9.0;
        slot.pull = goal > slot.pull ? Math.min(1, slot.pull + step) : Math.max(0, slot.pull - step);
        const ease = 1 - Math.pow(1 - slot.pull, 3);
        slot.group.position.lerpVectors(slot.origin, slot.target, ease);
        slot.group.scale.setScalar(THREE.MathUtils.lerp(0.52, 0.58, ease));
      }
    }
    if (this.barActive) {
      this.barDropArrow.position.y = 0.70 + Math.sin(performance.now() * 0.006) * 0.06;
    }

    // Animate curved silicone flap peeling and folding 180° onto opposite side
    if (this.foldFlapAnim) {
      const ff = this.foldFlapAnim;
      ff.progress += dt / ff.duration;
      const t = Math.min(1, ff.progress);
      const ease = 1 - Math.pow(1 - t, 3);
      ff.pivot.rotation.z = ff.flipSign * ease * Math.PI;
      if (t >= 1) {
        this.scene.remove(ff.pivot);
        ff.mesh.geometry.dispose();
        (ff.mesh.material as THREE.Material).dispose();
        this.foldFlapAnim = null;
      }
    }

    // Update shader time & golden clear glow
    this.siliconeMat.uniforms.uTime.value += dt;
    if (this.goldBurstTimer > 0) {
      this.goldBurstTimer = Math.max(0, this.goldBurstTimer - dt);
      const burstLevel = Math.max(this.goldGlowTarget, Math.min(1.0, this.goldBurstTimer / 0.85));
      this.goldGlow = burstLevel;
    } else {
      this.goldGlow += (this.goldGlowTarget - this.goldGlow) * Math.min(1, dt * 10.0);
    }
    this.siliconeMat.uniforms.uGoldGlow.value = this.goldGlow;

    // Update 3D golden celebration sparkles
    for (let i = this.goldParticles.length - 1; i >= 0; i--) {
      const p = this.goldParticles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.scene.remove(p.mesh);
        (p.mesh.material as THREE.Material).dispose();
        this.goldParticles.splice(i, 1);
        continue;
      }
      p.vel.y -= 2.8 * dt;
      p.mesh.position.addScaledVector(p.vel, dt);
      p.mesh.rotation.x += p.rotVel.x * dt;
      p.mesh.rotation.y += p.rotVel.y * dt;
      p.mesh.rotation.z += p.rotVel.z * dt;
      const frac = p.life / p.maxLife;
      p.mesh.scale.setScalar(0.4 + 0.85 * Math.sin(frac * Math.PI));
      (p.mesh.material as THREE.MeshBasicMaterial).opacity = Math.min(1, frac * 1.4);
    }

    // Subtle damped camera micro-parallax (phone sensor on mobile, pointer on desktop) + celebration punch
    this.camPunch = Math.max(0, this.camPunch - dt * 2.6);
    const punchEase = Math.sin(this.camPunch * Math.PI) * 0.42;
    const useSensor = this.sensorParallax.isActive();
    const sensorVec = useSensor ? this.sensorParallax.getParallax() : null;
    const parallaxX = sensorVec ? sensorVec.x : this.isTouchDevice ? 0 : this.pointerParallaxX;
    const parallaxY = sensorVec ? sensorVec.y : this.isTouchDevice ? 0 : this.pointerParallaxY;
    const targetCamX = parallaxX * (useSensor ? 0.38 : 0.24);
    const targetCamY = 5.15 + parallaxY * (useSensor ? 0.22 : 0.14) - punchEase * 0.25;
    const targetCamZ = 8.15 - punchEase * 0.65;
    this.camera.position.x += (targetCamX - this.camera.position.x) * Math.min(1, dt * 5.0);
    this.camera.position.y += (targetCamY - this.camera.position.y) * Math.min(1, dt * 5.0);
    this.camera.position.z += (targetCamZ - this.camera.position.z) * Math.min(1, dt * 7.0);
    this.camera.lookAt(0, 0.20, -0.05);

    this.renderer.render(this.scene, this.camera);
  }

  /**
   * Renders one pass into the offscreen WebGLRenderTarget so we never stall the main loop
   * with readPixels() or toDataURL() during active milling.
   */
  public capturePeakMarble(): void {
    const prevTarget = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(this.marbleTarget);
    this.renderer.render(this.scene, this.camera);
    this.renderer.setRenderTarget(prevTarget);
    this.hasMarbleSnapshot = true;
  }

  /**
   * Reads the peak-marble offscreen texture once at Finish for Canvas 2D Pantone compositing.
   */
  public extractMarbleCanvas(): HTMLCanvasElement {
    const w = this.marbleTarget.width;
    const h = this.marbleTarget.height;
    const outCanvas = document.createElement('canvas');
    outCanvas.width = w;
    outCanvas.height = h;
    const ctx = outCanvas.getContext('2d');
    if (!ctx) return outCanvas;

    if (!this.hasMarbleSnapshot) {
      this.capturePeakMarble();
    }

    const pixels = new Uint8Array(w * h * 4);
    this.renderer.readRenderTargetPixels(this.marbleTarget, 0, 0, w, h, pixels);

    const imgData = ctx.createImageData(w, h);
    // Flip Y from WebGL bottom-up to Canvas 2D top-down
    for (let y = 0; y < h; y++) {
      const srcRow = (h - 1 - y) * w * 4;
      const dstRow = y * w * 4;
      imgData.data.set(pixels.subarray(srcRow, srcRow + w * 4), dstRow);
    }
    ctx.putImageData(imgData, 0, 0);
    return outCanvas;
  }

  public resetSnapshot(): void {
    this.hasMarbleSnapshot = false;
  }

  private getRollerUVFromPointer(clientX: number, clientY: number): {
    uv: THREE.Vector2;
    world: THREE.Vector3;
  } | null {
    const rect = this.canvasRect;
    this._ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(this._ndc, this.camera);

    const hits = this.raycaster.intersectObject(this.siliconeMesh, false);
    if (hits.length > 0 && hits[0].uv) {
      return { uv: this._tmpUV.copy(hits[0].uv), world: this._tmpVec3.copy(hits[0].point) };
    }

    // Forgiving bounding-plane projection for near-miss touch swipes
    if (this.raycaster.ray.intersectPlane(this.fallbackPlane, this._tmpVec3)) {
      const u = THREE.MathUtils.clamp(0.5 - this._tmpVec3.x / this.rollerWidth, 0, 1);
      const v = THREE.MathUtils.clamp((this._tmpVec3.z - 0.1) / 2.0 + 0.5, 0, 1);
      return { uv: this._tmpUV.set(u, v), world: this._tmpVec3 };
    }
    return null;
  }

  private bindPointerEvents(canvas: HTMLCanvasElement): void {
    const getBarHitFrac = (clientX: number, clientY: number): number | null => {
      const activeSlot = this.rackSlots[this.barPigmentId];
      if (!activeSlot) return null;
      const rect = this.canvasRect;
      this._ndc.set(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1
      );
      this.raycaster.setFromCamera(this._ndc, this.camera);
      const hits = this.raycaster.intersectObject(activeSlot.group, true);
      if (hits.length === 0) return null;
      this._tmpVec3.copy(hits[0].point);
      const localX = activeSlot.group.worldToLocal(this._tmpVec3).x;
      // Right side of the bar is the cut chunk (1 - normalized X)
      const frac = 0.5 - localX / this.barLength;
      return THREE.MathUtils.clamp(frac, 0.06, 0.65);
    };

    const getRackHitPid = (clientX: number, clientY: number): number | null => {
      const rect = this.canvasRect;
      this._ndc.set(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1
      );
      this.raycaster.setFromCamera(this._ndc, this.camera);
      const hits = this.raycaster.intersectObjects(this.rackHitMeshes, false);
      if (hits.length === 0) return null;
      const pid = hits[0].object.userData.pigmentId;
      return typeof pid === 'number' ? pid : null;
    };

    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    canvas.addEventListener('pointerdown', (e) => {
      if (this.barActive) {
        const frac = getBarHitFrac(e.clientX, e.clientY);
        if (frac !== null) {
          this.isDraggingBarSlice = true;
          this.barSliceFrac = frac;
          this.updateBarVisual();
          const t = THREE.MathUtils.clamp((this.barSliceFrac - 0.06) / (0.65 - 0.06), 0, 1);
          const grams = Math.round(3 + t * 27);
          this.onSlicePreview?.({ pid: this.barPigmentId, grams, clientX: e.clientX, clientY: e.clientY });
          canvas.setPointerCapture(e.pointerId);
          return;
        }
        const rackPid = getRackHitPid(e.clientX, e.clientY);
        if (rackPid !== null) {
          this.openPigmentBar(rackPid);
          this.onSelectPigment?.(rackPid);
          return;
        }
        this.closePigmentBar();
        if (!this.scraperActive) return;
      } else {
        const rackPid = getRackHitPid(e.clientX, e.clientY);
        if (rackPid !== null) {
          this.openPigmentBar(rackPid);
          this.onSelectPigment?.(rackPid);
          return;
        }
      }

      if (!this.scraperActive) return;
      const hit = this.getRollerUVFromPointer(e.clientX, e.clientY);
      if (!hit) return;

      // Snap to nearest roller edge (left or right) so swiping anywhere on the roller works immediately
      const fromLeft = hit.uv.x <= 0.5;
      const snappedU0 = fromLeft ? 0.0 : 1.0;

      this.isDraggingCut = true;
      this.cutStartUV = new THREE.Vector2(snappedU0, hit.uv.y);
      this.cutEndUV = this.cutStartUV.clone();
      this.cutStartAdvected = this.bridge.engine.total_v_advected();
      this.prevMaterialUV = this.cutStartUV.clone();
      this.bridge.engine.begin_peel_cut(fromLeft, hit.uv.y);

      this.scraperBlade.position.copy(hit.world);
      this.scraperBlade.position.y += 0.14;
      this.scraperBlade.rotation.set(0.22, Math.PI / 2, 0);
      this.scraperBlade.visible = true;
      canvas.setPointerCapture(e.pointerId);
    });

    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse' && !this.sensorParallax.isActive()) {
        const rect = this.canvasRect;
        this.pointerParallaxX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        this.pointerParallaxY = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
      }

      if (this.isDraggingBarSlice && this.barActive) {
        const frac = getBarHitFrac(e.clientX, e.clientY);
        if (frac !== null) {
          this.barSliceFrac = frac;
          this.updateBarVisual();
        }
        const t = THREE.MathUtils.clamp((this.barSliceFrac - 0.06) / (0.65 - 0.06), 0, 1);
        const grams = Math.round(3 + t * 27);
        this.onSlicePreview?.({ pid: this.barPigmentId, grams, clientX: e.clientX, clientY: e.clientY });
        return;
      }

      if (this.barActive) {
        const frac = getBarHitFrac(e.clientX, e.clientY);
        if (frac !== null) {
          this.barSliceFrac = frac;
          this.updateBarVisual();
          const t = THREE.MathUtils.clamp((this.barSliceFrac - 0.06) / (0.65 - 0.06), 0, 1);
          const grams = Math.round(3 + t * 27);
          this.onSlicePreview?.({ pid: this.barPigmentId, grams, clientX: e.clientX, clientY: e.clientY });
          return;
        }
        this.onSlicePreview?.(null);
      }

      // Hovering over another board smoothly slides it out (mouse only; touch uses tap)
      if (e.pointerType === 'mouse' && !this.isDraggingCut && !this.rollAnim) {
        const rackPid = getRackHitPid(e.clientX, e.clientY);
        if (rackPid !== null) {
          if (!this.barActive || this.barPigmentId !== rackPid) {
            this.openPigmentBar(rackPid);
            this.onSelectPigment?.(rackPid);
          }
          return;
        }
      }

      if (!this.isDraggingCut || !this.cutStartUV || !this.prevMaterialUV) return;
      const hit = this.getRollerUVFromPointer(e.clientX, e.clientY);
      if (!hit) return;

      // Peel open in real time from the edge as the scraper moves inward, exposing bare steel!
      const gridH = this.bridge.engine.grid_h();
      const advectedDelta = (this.bridge.engine.total_v_advected() - this.cutStartAdvected) / gridH;
      const matV = ((hit.uv.y - advectedDelta) % 1 + 1) % 1;
      const hitU = hit.uv.x;

      this.bridge.engine.update_peel_cut(hitU, matV);
      this.prevMaterialUV.set(hitU, matV);
      this.cutEndUV?.set(hitU, matV);

      this.scraperBlade.position.copy(hit.world);
      this.scraperBlade.position.y += 0.14;
    });

    const finishCut = (e: PointerEvent) => {
      if (this.isDraggingBarSlice && this.barActive) {
        this.isDraggingBarSlice = false;
        if (canvas.hasPointerCapture(e.pointerId)) {
          canvas.releasePointerCapture(e.pointerId);
        }
        // Chop & drop the sliced chunk (clean 3g ~ 30g range)
        const t = THREE.MathUtils.clamp((this.barSliceFrac - 0.06) / (0.65 - 0.06), 0, 1);
        const grams = Math.round(3 + t * 27);
        this.onSlicePreview?.(null);
        this.closePigmentBar();
        if (this.onChopPigment) {
          this.onChopPigment(this.barPigmentId, grams);
        }
        return;
      }

      if (!this.isDraggingCut || !this.cutStartUV || !this.cutEndUV) return;
      this.isDraggingCut = false;
      this.scraperBlade.visible = false;
      if (canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }
      const dist = this.cutStartUV.distanceTo(this.cutEndUV);
      if (dist > 0.06 && this.onSliceCut) {
        this.spawnCurvedFoldFlap(this.cutStartUV.x, this.cutEndUV.x);
        this.onSliceCut({
          u0: this.cutStartUV.x,
          v0: this.cutStartUV.y,
          u1: this.cutEndUV.x,
          v1: this.cutEndUV.y,
        });
      } else {
        this.bridge.engine.cancel_peel_cut();
      }
      this.cutStartUV = null;
      this.cutEndUV = null;
      this.prevMaterialUV = null;
    };

    canvas.addEventListener('pointerup', finishCut);
    canvas.addEventListener('pointercancel', finishCut);
  }

  private handleResize = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const aspect = w / Math.max(1, h);
    this.camera.fov = this.computeResponsiveFov(w, h);
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.canvasRect = this.renderer.domElement.getBoundingClientRect();
  };
}
