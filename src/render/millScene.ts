import * as THREE from 'three';
import { WasmMillBridge } from '../wasm/bridge';
import { createSiliconeMaterial } from './siliconeShader';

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

  // 3D Pigment Bar Slicing state (one unified clay loaf + 3D knife cut plane)
  private barGroup!: THREE.Group;
  private barLoafMesh!: THREE.Mesh;
  private barKnife!: THREE.Group;
  private barCutPlane!: THREE.Mesh;
  private barDropHighlight!: THREE.Mesh;
  private barDropArrow!: THREE.Group;
  private barMat!: THREE.MeshStandardMaterial;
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

  public onSliceCut?: (cut: CutEvent) => void;
  public onChopPigment?: (pigmentId: number, grams: number) => void;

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
    this.renderer.toneMappingExposure = 1.08;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xf6efe2);

    // Centered front-elevated Perspective Camera (horizontal rollers + natural 3D depth)
    const aspect = window.innerWidth / window.innerHeight;
    const fov = aspect < 0.85 ? 46 : 36;
    this.camera = new THREE.PerspectiveCamera(fov, aspect, 0.1, 50);
    this.camera.position.set(0, 4.35, 6.85);
    this.camera.lookAt(0, 0.05, 0.15);

    // Zero-copy GPU textures bound to Wasm linear memory
    const views = bridge.getViews();
    this.colorArrayTex = new THREE.DataArrayTexture(views.colorGrid, gridW, gridH, layers);
    this.colorArrayTex.format = THREE.RGBAFormat;
    this.colorArrayTex.type = THREE.UnsignedByteType;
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
    this.bindPointerEvents(canvas);
    window.addEventListener('resize', this.handleResize);
  }

  private setupLighting(): void {
    const hemi = new THREE.HemisphereLight(0xfff6e8, 0x8b6f5c, 0.95);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xfff1d6, 1.85);
    key.position.set(6, 10, 5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 25;
    key.shadow.camera.left = -5;
    key.shadow.camera.right = 5;
    key.shadow.camera.top = 5;
    key.shadow.camera.bottom = -5;
    key.shadow.bias = -0.001;
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0xbbe4ff, 0.55);
    rim.position.set(-6, 4, -5);
    this.scene.add(rim);
  }

  private buildEnvironment(): void {
    // Warm wooden workbench with dark trim bevel
    const tableMat = new THREE.MeshStandardMaterial({
      color: 0xd9a066,
      roughness: 0.78,
      flatShading: true,
    });
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0xa6703d,
      roughness: 0.8,
      flatShading: true,
    });
    const table = new THREE.Mesh(new THREE.BoxGeometry(12.2, 0.5, 8.2), tableMat);
    table.position.set(0, -1.45, 0);
    table.receiveShadow = true;
    this.scene.add(table);

    const trim = new THREE.Mesh(new THREE.BoxGeometry(12.4, 0.18, 8.4), trimMat);
    trim.position.set(0, -1.68, 0);
    this.scene.add(trim);

    // Open low-poly CMYKW pigment tubs on the left side of the bench
    const tubMat = new THREE.MeshStandardMaterial({
      color: 0xf4efe6,
      roughness: 0.65,
      flatShading: true,
    });
    PIGMENT_HEX.forEach((hex, idx) => {
      const tubGroup = new THREE.Group();
      const base = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.24, 0.66), tubMat);
      base.castShadow = true;
      base.receiveShadow = true;
      tubGroup.add(base);

      const clay = new THREE.Mesh(
        new THREE.BoxGeometry(0.52, 0.18, 0.52),
        new THREE.MeshStandardMaterial({ color: hex, roughness: 0.45, flatShading: true })
      );
      clay.position.y = 0.1;
      clay.castShadow = true;
      tubGroup.add(clay);

      const row = Math.floor(idx / 2);
      const col = idx % 2;
      tubGroup.position.set(-4.0 + col * 0.82, -1.08, -1.2 + row * 0.85);
      tubGroup.rotation.y = (idx - 2) * 0.08;
      this.scene.add(tubGroup);
    });
  }

  private createLowPolyGear(radius: number, teeth: number, color: number): THREE.Group {
    const group = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({
      color,
      roughness: 0.45,
      metalness: 0.35,
      flatShading: true,
    });

    const core = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.78, radius * 0.78, 0.24, 12), mat);
    core.rotation.z = Math.PI / 2;
    core.castShadow = true;
    group.add(core);

    const toothGeo = new THREE.BoxGeometry(0.22, radius * 0.34, radius * 0.28);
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
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0xb2bac6,
      roughness: 0.32,
      metalness: 0.25,
    });
    const frameMat = new THREE.MeshStandardMaterial({
      color: 0x2c6e7a, // Overcooked-inspired industrial teal
      roughness: 0.55,
      flatShading: true,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: 0xf47c3c, // Warm orange cheek guards
      roughness: 0.5,
      flatShading: true,
    });

    // Side cheek housings + bearing caps & bolts
    const cheekGeo = new THREE.BoxGeometry(0.38, 1.9, 4.4);
    const boltGeo = new THREE.CylinderGeometry(0.08, 0.08, 0.14, 6);
    const chromeMat = new THREE.MeshStandardMaterial({
      color: 0xd0d7e2,
      roughness: 0.25,
      metalness: 0.85,
      flatShading: true,
    });

    for (const side of [-1, 1]) {
      const cheek = new THREE.Mesh(cheekGeo, frameMat);
      cheek.position.set(side * (this.rollerWidth / 2 + 0.19), -0.25, 0);
      cheek.castShadow = true;
      cheek.receiveShadow = true;
      this.scene.add(cheek);

      const cap = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.28, 4.55), accentMat);
      cap.position.set(side * (this.rollerWidth / 2 + 0.19), 0.75, 0);
      cap.castShadow = true;
      this.scene.add(cap);

      // Bearing blocks & hex bolts on top of cheeks
      for (const bz of [-1.04, 1.04]) {
        const bolt = new THREE.Mesh(boltGeo, chromeMat);
        bolt.position.set(side * (this.rollerWidth / 2 + 0.19), 0.94, bz);
        bolt.castShadow = true;
        this.scene.add(bolt);
      }
    }

    // Stainless steel catch/drip tray beneath the rollers
    const tray = new THREE.Mesh(new THREE.BoxGeometry(this.rollerWidth - 0.1, 0.12, 3.8), chromeMat);
    tray.position.set(0, -1.12, 0);
    tray.receiveShadow = true;
    this.scene.add(tray);

    // Front chrome safety/guide bar
    const guideBar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.055, 0.055, this.rollerWidth + 0.3, 10),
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
           float radScale = clamp(1.35 * sqrt(max(bVol, 0.0)), 0.0, 2.35);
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
    this.bankMesh.position.set(0, 0.42, 0.0);
    this.bankMesh.castShadow = true;
    this.scene.add(this.bankMesh);

    // 3D Black Putty Scraper (油漆刮刀) for slicing & folding on the roller
    this.scraperBlade = this.createPuttyScraper();
    this.scraperBlade.visible = false;
    this.scene.add(this.scraperBlade);

    // 3D Pigment Bar on a wooden cutting board hovering in front when slicing pigment
    this.barGroup = new THREE.Group();
    const board = new THREE.Mesh(
      new THREE.BoxGeometry(this.barLength + 0.45, 0.10, 0.95),
      new THREE.MeshStandardMaterial({ color: 0xe2b887, roughness: 0.75, flatShading: true })
    );
    board.position.y = -0.05;
    board.castShadow = true;
    board.receiveShadow = true;

    this.barMat = new THREE.MeshStandardMaterial({
      color: PIGMENT_HEX[0],
      roughness: 0.44,
      flatShading: true,
    });

    this.barLoafMesh = new THREE.Mesh(
      this.createClayGeometry(this.barLength, 0.42, 0.56, 10),
      this.barMat
    );
    this.barLoafMesh.position.y = 0.20;
    this.barLoafMesh.castShadow = true;

    // Crisp cut-plane indicator + angled Putty Scraper showing exact slice position
    this.barCutPlane = new THREE.Mesh(
      new THREE.BoxGeometry(0.025, 0.52, 0.68),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.88 })
    );
    this.barCutPlane.position.y = 0.22;

    this.barKnife = this.createPuttyScraper();
    // Align blade flush with the YZ cut plane (rotation.y = PI/2) while board angles for clear 3D view
    this.barKnife.rotation.set(0.25, Math.PI / 2, 0);

    // Highlight strip on the board + 3D downward arrow showing the RIGHT piece will drop in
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

    this.barGroup.add(
      board,
      this.barLoafMesh,
      this.barCutPlane,
      this.barKnife,
      this.barDropHighlight,
      this.barDropArrow
    );
    this.barGroup.position.set(0, 1.92, 1.35);
    this.barGroup.rotation.set(0.28, -0.35, 0);
    this.barGroup.scale.set(0.68, 0.68, 0.68);
    this.barGroup.visible = false;
    this.scene.add(this.barGroup);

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
    this.barPigmentId = pigmentId;
    this.barActive = true;
    this.scraperActive = false;
    this.isDraggingCut = false;

    const hex = PIGMENT_HEX[pigmentId] ?? 0xffffff;
    this.barMat.color.setHex(hex);
    this.barSliceFrac = 0.25;
    this.updateBarVisual();
    this.barGroup.visible = true;
  }

  public closePigmentBar(): void {
    this.barActive = false;
    this.barGroup.visible = false;
  }

  private createPuttyScraper(): THREE.Group {
    const group = new THREE.Group();
    const steelBladeMat = new THREE.MeshStandardMaterial({
      color: 0xd8e0ea,
      roughness: 0.22,
      metalness: 0.42,
      flatShading: true,
    });
    const gripMat = new THREE.MeshStandardMaterial({
      color: 0x222428,
      roughness: 0.62,
      metalness: 0.08,
      flatShading: true,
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

  private spawnCurvedFoldFlap(u0: number, u1: number): void {
    if (this.foldFlapAnim) {
      this.scene.remove(this.foldFlapAnim.pivot);
      this.foldFlapAnim.mesh.geometry.dispose();
      (this.foldFlapAnim.mesh.material as THREE.Material).dispose();
    }
    const midU = (u0 + u1) * 0.5;
    const foldFromLeft = midU < 0.5;
    const pivotX = (0.5 - midU) * (this.rollerWidth - 0.15);
    const cutSpan = Math.max(0.18, Math.abs(u1 - u0));
    const flapW = cutSpan * (this.rollerWidth - 0.15);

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
    mesh.position.set(foldFromLeft ? flapW * 0.5 : -flapW * 0.5, 0, 0);

    const pivot = new THREE.Group();
    pivot.position.set(pivotX, 0.14, 1.04);
    pivot.add(mesh);
    this.scene.add(pivot);

    this.foldFlapAnim = {
      mesh,
      pivot,
      progress: 0,
      duration: 0.95,
      flipSign: foldFromLeft ? -1 : 1,
    };
  }

  public spawnFallingBlock(pigmentId: number, uNorm: number, grams: number): void {
    if (this.fallingBlock) {
      this.scene.remove(this.fallingBlock.mesh);
      this.fallingBlock.mesh.geometry.dispose();
      (this.fallingBlock.mesh.material as THREE.Material).dispose();
    }
    // Match the actual sliced width from the 3D pigment bar (3g sliver -> 30g chunk)
    const t = THREE.MathUtils.clamp((grams - 3) / 27, 0, 1);
    const f = 0.06 + t * 0.59;
    const sliceW = this.barLength * f * 0.68;
    const geo = this.createClayGeometry(sliceW, 0.28, 0.38, 4);
    const mat = new THREE.MeshStandardMaterial({
      color: PIGMENT_HEX[pigmentId] ?? 0xffffff,
      roughness: 0.45,
      flatShading: true,
    });
    const mesh = new THREE.Mesh(geo, mat);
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

    // Compute per-column silicone mass profile so the rolled bundle reflects the real distribution
    const colThick = new Float32Array(gridW);
    for (let u = 0; u < gridW; u++) {
      let sum = 0;
      for (let v = 0; v < gridH; v += 8) {
        sum += views.heightfield[v * gridW + u];
      }
      const avgH = sum / (gridH / 8);
      colThick[u] = avgH + views.bankVolume[u] * 0.4;
    }

    // Find active coated span so the roll length matches where silicone actually exists
    let minU = gridW - 1;
    let maxU = 0;
    for (let u = 0; u < gridW; u++) {
      if (colThick[u] > 0.18) {
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
      }
    }
    if (maxU <= minU) {
      minU = 0;
      maxU = gridW - 1;
    }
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
      duration: 2.4,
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

  public syncAndRender(dt: number): void {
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
        fb.mesh.scale.set(1.0 + p * 0.8, Math.max(0.05, 1.0 - p * 0.95), 1.0 + p * 0.8);
        fb.mesh.position.y = 0.86 - p * 0.12;
        if (fb.life <= 0) {
          this.scene.remove(fb.mesh);
          fb.mesh.geometry.dispose();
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

    // Gentle bobbing animation on the drop-side arrow when pigment bar is open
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
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(ndc, this.camera);

    const hits = this.raycaster.intersectObject(this.siliconeMesh, false);
    if (hits.length > 0 && hits[0].uv) {
      return { uv: hits[0].uv.clone(), world: hits[0].point.clone() };
    }

    // Forgiving bounding-plane projection for near-miss touch swipes
    const pt = new THREE.Vector3();
    if (this.raycaster.ray.intersectPlane(this.fallbackPlane, pt)) {
      const u = THREE.MathUtils.clamp(0.5 - pt.x / this.rollerWidth, 0, 1);
      const v = THREE.MathUtils.clamp((pt.z - 0.1) / 2.0 + 0.5, 0, 1);
      return { uv: new THREE.Vector2(u, v), world: pt };
    }
    return null;
  }

  private bindPointerEvents(canvas: HTMLCanvasElement): void {
    const getBarHitFrac = (clientX: number, clientY: number): number | null => {
      const rect = this.renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1
      );
      this.raycaster.setFromCamera(ndc, this.camera);
      const hits = this.raycaster.intersectObject(this.barGroup, true);
      if (hits.length === 0) return null;
      const localX = this.barGroup.worldToLocal(hits[0].point.clone()).x;
      // Right side of the bar is the cut chunk (1 - normalized X)
      const frac = 0.5 - localX / this.barLength;
      return THREE.MathUtils.clamp(frac, 0.06, 0.65);
    };

    canvas.addEventListener('pointerdown', (e) => {
      if (this.barActive) {
        const frac = getBarHitFrac(e.clientX, e.clientY);
        if (frac !== null) {
          this.barSliceFrac = frac;
          this.updateBarVisual();
          canvas.setPointerCapture(e.pointerId);
        } else {
          this.closePigmentBar();
        }
        return;
      }

      if (!this.scraperActive) return;
      const hit = this.getRollerUVFromPointer(e.clientX, e.clientY);
      if (!hit) return;

      // Must start cutting from the left (u < 0.25) or right (u > 0.75) edge!
      if (hit.uv.x > 0.25 && hit.uv.x < 0.75) {
        return;
      }
      const fromLeft = hit.uv.x <= 0.25;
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
      if (this.barActive) {
        const frac = getBarHitFrac(e.clientX, e.clientY);
        if (frac !== null) {
          this.barSliceFrac = frac;
          this.updateBarVisual();
        }
        return;
      }

      if (!this.isDraggingCut || !this.cutStartUV || !this.prevMaterialUV) return;
      const hit = this.getRollerUVFromPointer(e.clientX, e.clientY);
      if (!hit) return;

      // Peel open in real time from the edge as the scraper moves inward, exposing bare steel!
      const gridH = this.bridge.engine.grid_h();
      const advectedDelta = (this.bridge.engine.total_v_advected() - this.cutStartAdvected) / gridH;
      const matV = ((hit.uv.y - advectedDelta) % 1 + 1) % 1;
      const curMatUV = new THREE.Vector2(hit.uv.x, matV);

      this.bridge.engine.update_peel_cut(curMatUV.x, curMatUV.y);
      this.prevMaterialUV.copy(curMatUV);
      this.cutEndUV = curMatUV;

      this.scraperBlade.position.copy(hit.world);
      this.scraperBlade.position.y += 0.14;
    });

    const finishCut = (e: PointerEvent) => {
      if (this.barActive) {
        if (canvas.hasPointerCapture(e.pointerId)) {
          canvas.releasePointerCapture(e.pointerId);
          // Chop & drop the sliced chunk (clean 3g ~ 30g range)
          const t = THREE.MathUtils.clamp((this.barSliceFrac - 0.06) / (0.65 - 0.06), 0, 1);
          const grams = Math.round(3 + t * 27);
          this.closePigmentBar();
          if (this.onChopPigment) {
            this.onChopPigment(this.barPigmentId, grams);
          }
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
    const aspect = w / h;
    this.camera.fov = aspect < 0.85 ? 46 : 36;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  };
}
