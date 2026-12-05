import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { ChevronDown, ChevronUp, Compass, Eye, Maximize2, Minimize2, Radio } from 'lucide-react';
import type { AdaptationMode, PipelineStageId, RtmpDispatchStatus } from '../types/effects';

export type CameraPresetId = 'overview' | 'intake' | 'openai' | 'kling' | 'rtmp';

interface ThreePipelineReactorProps {
  activeCategory: 'all' | AdaptationMode;
  activeStage: PipelineStageId | null;
  isJobRunning: boolean;
  rtmpStatus?: RtmpDispatchStatus;
  templatesCount: number;
  playersTrackedCount: number;
  readyGiftsCount: number;
  preparingSpinnerUrl?: string;
  onSelectCategory: (cat: 'all' | AdaptationMode) => void;
}

const CAMERA_PRESETS: Record<
  CameraPresetId,
  { label: string; pos: [number, number, number]; target: [number, number, number] }
> = {
  overview: {
    label: 'מבט על הצנרת',
    pos: [0.4, 5.1, 11.2],
    target: [-0.8, 0.35, 0],
  },
  intake: {
    label: 'צנרת 3 הקטגוריות',
    pos: [9.4, 3.9, 7.0],
    target: [5.2, 0.25, 0],
  },
  openai: {
    label: 'כור דמות OpenAI',
    pos: [0.4, 2.8, 6.2],
    target: [0, 0.6, 0],
  },
  kling: {
    label: 'טורבינת Kling',
    pos: [-3.4, 3.0, 6.0],
    target: [-3.8, 0.3, -0.4],
  },
  rtmp: {
    label: 'משדר RTMP ללייב',
    pos: [-8.2, 3.8, 6.6],
    target: [-8.4, 1.0, -1.0],
  },
};

// Reusable scratch math objects allocated once at module scope (zero per-frame GC)
const _vec3A = new THREE.Vector3();
const _vec3B = new THREE.Vector3();
const _upVec = new THREE.Vector3(0, 1, 0);
const _quat = new THREE.Quaternion();
const _scaleVec = new THREE.Vector3();
const _mat4 = new THREE.Matrix4();
const _color = new THREE.Color();

function detectSoftwareWebGL(): boolean {
  try {
    const probeCanvas = document.createElement('canvas');
    const gl = probeCanvas.getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function createProceduralDeckTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#0a1222';
    ctx.fillRect(0, 0, 512, 512);

    // Subtle precision engineering grid
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.18)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 512; i += 32) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, 512);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(512, i);
      ctx.stroke();
    }

    // Major quadrant lines
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.42)';
    ctx.lineWidth = 2.5;
    for (let i = 0; i <= 512; i += 128) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, 512);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(512, i);
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(8, 5);
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function createRadialContactShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(128, 128, 12, 128, 128, 124);
    grad.addColorStop(0, 'rgba(0, 0, 0, 0.72)');
    grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.32)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
  }
  const tex = new THREE.CanvasTexture(canvas);
  return tex;
}

export const ThreePipelineReactor: React.FC<ThreePipelineReactorProps> = ({
  activeCategory,
  activeStage,
  isJobRunning,
  rtmpStatus,
  templatesCount,
  playersTrackedCount,
  readyGiftsCount,
  preparingSpinnerUrl,
  onSelectCategory,
}) => {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const [cameraPreset, setCameraPreset] = useState<CameraPresetId>('overview');
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [expandedHeight, setExpandedHeight] = useState(false);
  const [webglFallback, setWebglFallback] = useState(false);

  // Store mutable props in ref so React state updates never recreate WebGLRenderer
  const livePropsRef = useRef({
    activeCategory,
    activeStage,
    isJobRunning,
    rtmpStatus,
    cameraPreset,
    presetTransitionActive: false,
  });

  useEffect(() => {
    livePropsRef.current.activeCategory = activeCategory;
    livePropsRef.current.activeStage = activeStage;
    livePropsRef.current.isJobRunning = isJobRunning;
    livePropsRef.current.rtmpStatus = rtmpStatus;
  }, [activeCategory, activeStage, isJobRunning, rtmpStatus]);

  const selectPreset = (preset: CameraPresetId) => {
    setCameraPreset(preset);
    livePropsRef.current.cameraPreset = preset;
    livePropsRef.current.presetTransitionActive = true;
  };

  useEffect(() => {
    const container = canvasMountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareWebGL();
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
        preserveDrawingBuffer: true,
      });
    } catch {
      setWebglFallback(true);
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.28;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    let currentW = Math.max(320, container.clientWidth || 1000);
    let currentH = Math.max(320, container.clientHeight || 500);
    renderer.setSize(currentW, currentH);
    renderer.domElement.setAttribute('data-testid', 'pipeline-3d-canvas');
    renderer.domElement.className = 'block w-full h-full outline-none';
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setWebglFallback(true);
    };
    const onContextRestored = () => {
      setWebglFallback(false);
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x050811);
    scene.fog = new THREE.FogExp2(0x050811, 0.018);

    // Mandatory Studio PBR Reflection Environment
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const envRT = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envRT.texture;
    pmremGenerator.dispose();

    const camera = new THREE.PerspectiveCamera(42, currentW / currentH, 0.1, 120);
    camera.position.set(...CAMERA_PRESETS.overview.pos);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(...CAMERA_PRESETS.overview.target);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.07;
    controls.maxPolarAngle = Math.PI * 0.48;
    controls.minDistance = 4.2;
    controls.maxDistance = 24;
    controls.update();

    const onControlStart = () => {
      livePropsRef.current.presetTransitionActive = false;
    };
    controls.addEventListener('start', onControlStart);

    // Warm/Cool 3-Point Studio Lighting Rig
    const hemiLight = new THREE.HemisphereLight(0x38bdf8, 0x090d16, 0.95);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfde68a, 2.2);
    keyLight.position.set(8, 14, 9);
    if (!isSoftwareGl) {
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.left = -13;
      keyLight.shadow.camera.right = 13;
      keyLight.shadow.camera.top = 10;
      keyLight.shadow.camera.bottom = -10;
      keyLight.shadow.bias = -0.0005;
    }
    scene.add(keyLight);

    const rimLightCyan = new THREE.PointLight(0x06b6d4, 6.5, 22, 1.6);
    rimLightCyan.position.set(0, 3.6, -4.5);
    scene.add(rimLightCyan);

    const rimLightAmber = new THREE.PointLight(0xf43f5e, 5.2, 20, 1.6);
    rimLightAmber.position.set(-7.5, 3.4, 2.8);
    scene.add(rimLightAmber);

    const disposables: Array<{ dispose: () => void }> = [envRT];
    const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
      disposables.push(g);
      return g;
    };
    const trackMat = <T extends THREE.Material>(m: T): T => {
      disposables.push(m);
      return m;
    };

    const floorY = -1.6;
    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    const deckTex = createProceduralDeckTexture(maxAniso);
    disposables.push(deckTex);

    // Grounded Deck Plane
    const deckMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: deckTex,
        roughness: 0.68,
        metalness: 0.32,
      })
    );
    const deckMesh = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(46, 28)), deckMat);
    deckMesh.rotation.x = -Math.PI / 2;
    deckMesh.position.y = floorY;
    deckMesh.receiveShadow = true;
    scene.add(deckMesh);

    // Contact Shadow Discs (offset >= 0.02 on Y to prevent Z-fighting)
    const shadowTex = createRadialContactShadowTexture();
    disposables.push(shadowTex);
    const shadowDiscGeo = trackGeo(new THREE.CircleGeometry(2.3, 32));
    const shadowDiscMat = trackMat(
      new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      })
    );
    const addContactShadow = (x: number, z: number, scale = 1) => {
      const disc = new THREE.Mesh(shadowDiscGeo, shadowDiscMat);
      disc.rotation.x = -Math.PI / 2;
      disc.position.set(x, floorY + 0.02, z);
      disc.scale.setScalar(scale);
      scene.add(disc);
    };

    // Shared PBR Materials with distinct roughness/metalness contrast (>= 0.25 delta)
    const darkTitaniumMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1e293b,
        metalness: 0.85,
        roughness: 0.44,
        envMapIntensity: 1.5,
      })
    );
    const brushedChromeMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe2e8f0,
        metalness: 0.94,
        roughness: 0.16,
        envMapIntensity: 1.9,
      })
    );
    const copperAccentMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        emissive: 0x78350f,
        emissiveIntensity: 0.35,
        metalness: 0.88,
        roughness: 0.22,
        envMapIntensity: 1.7,
      })
    );
    const outerPipeGlassMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0369a1,
        emissiveIntensity: 0.32,
        metalness: 0.25,
        roughness: 0.12,
        transparent: true,
        opacity: 0.36,
        depthWrite: false,
      })
    );

    // Overhead Structural Reactor Gantry Arches spanning the 3D pipe deck
    const archGeo = trackGeo(new THREE.TorusGeometry(5.6, 0.09, 10, 40, Math.PI));
    const archRimGeo = trackGeo(new THREE.TorusGeometry(5.6, 0.032, 8, 40, Math.PI));
    const archGlowMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x22d3ee,
        emissive: 0x06b6d4,
        emissiveIntensity: 1.4,
      })
    );
    [-5.8, 0.0, 5.4].forEach((archX) => {
      const arch = new THREE.Mesh(archGeo, darkTitaniumMat);
      arch.rotation.y = Math.PI / 2;
      arch.position.set(archX, floorY, 0);
      scene.add(arch);

      const archRim = new THREE.Mesh(archRimGeo, archGlowMat);
      archRim.rotation.y = Math.PI / 2;
      archRim.position.set(archX + 0.12, floorY, 0);
      scene.add(archRim);
    });

    // =========================================================================
    // 1. THREE CATEGORY INTAKE MANIFOLDS (Composite 6-part THREE.Groups)
    // =========================================================================
    const intakeSpecs: Array<{
      id: AdaptationMode;
      z: number;
      hex: number;
      coreMat?: THREE.MeshStandardMaterial;
    }> = [
      { id: 'replace', z: -3.2, hex: 0x06b6d4 },
      { id: 'join', z: 0.0, hex: 0x818cf8 },
      { id: 'ride', z: 3.2, hex: 0xf59e0b },
    ];

    const intakeBaseGeo = trackGeo(new THREE.CylinderGeometry(0.85, 1.02, 0.36, 8));
    const intakeTankGeo = trackGeo(new THREE.CylinderGeometry(0.56, 0.56, 1.75, 20));
    const intakeCoreGeo = trackGeo(new THREE.CylinderGeometry(0.36, 0.36, 1.55, 16));
    const intakeCollarGeo = trackGeo(new THREE.TorusGeometry(0.6, 0.075, 12, 24));
    const intakeCapGeo = trackGeo(new THREE.SphereGeometry(0.54, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.5));

    intakeSpecs.forEach((spec) => {
      const group = new THREE.Group();
      group.position.set(7.4, floorY, spec.z);
      addContactShadow(7.4, spec.z, 0.65);

      const base = new THREE.Mesh(intakeBaseGeo, darkTitaniumMat);
      base.position.y = 0.18;
      base.castShadow = true;
      group.add(base);

      const outerShell = new THREE.Mesh(intakeTankGeo, outerPipeGlassMat);
      outerShell.position.y = 1.22;
      outerShell.renderOrder = 2;
      group.add(outerShell);

      const coreMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: spec.hex,
          emissive: spec.hex,
          emissiveIntensity: 1.35,
          roughness: 0.2,
          metalness: 0.1,
        })
      );
      spec.coreMat = coreMat;

      const core = new THREE.Mesh(intakeCoreGeo, coreMat);
      core.position.y = 1.22;
      group.add(core);

      const collarLow = new THREE.Mesh(intakeCollarGeo, brushedChromeMat);
      collarLow.rotation.x = Math.PI / 2;
      collarLow.position.y = 0.55;
      group.add(collarLow);

      const collarHigh = new THREE.Mesh(intakeCollarGeo, brushedChromeMat);
      collarHigh.rotation.x = Math.PI / 2;
      collarHigh.position.y = 1.88;
      group.add(collarHigh);

      const cap = new THREE.Mesh(intakeCapGeo, darkTitaniumMat);
      cap.position.y = 2.08;
      group.add(cap);

      scene.add(group);
    });

    // =========================================================================
    // 2. STATION 1: CLEAN 720x1280 SEGMENT JUNCTION HUB (x = +3.8, z = 0)
    // =========================================================================
    const hubGroup = new THREE.Group();
    hubGroup.position.set(3.8, floorY, 0);
    addContactShadow(3.8, 0, 0.78);

    const hubPedestal = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(1.0, 1.2, 0.5, 12)),
      darkTitaniumMat
    );
    hubPedestal.position.y = 0.25;
    hubGroup.add(hubPedestal);

    const hubBody = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.82, 0.88, 1.6, 16)),
      brushedChromeMat
    );
    hubBody.position.y = 1.3;
    hubGroup.add(hubBody);

    const stage1CoreMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x06b6d4,
        emissive: 0x06b6d4,
        emissiveIntensity: 1.2,
        roughness: 0.2,
      })
    );
    const hubRing = new THREE.Mesh(
      trackGeo(new THREE.TorusGeometry(0.92, 0.08, 12, 28)),
      stage1CoreMat
    );
    hubRing.rotation.x = Math.PI / 2;
    hubRing.position.y = 1.45;
    hubGroup.add(hubRing);

    const hubDome = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.45, 0.75, 0.45, 12)),
      darkTitaniumMat
    );
    hubDome.position.y = 2.3;
    hubGroup.add(hubDome);
    scene.add(hubGroup);

    // =========================================================================
    // 3. STATION 2: CENTRAL OPENAI CHARACTER FORGE (8-part Gyroscope Reactor at x = 0, z = 0)
    // =========================================================================
    const forgeGroup = new THREE.Group();
    forgeGroup.position.set(0, floorY, 0);
    addContactShadow(0, 0, 1.35);

    const forgePlinth = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(1.85, 2.15, 0.42, 16)),
      darkTitaniumMat
    );
    forgePlinth.position.y = 0.21;
    forgeGroup.add(forgePlinth);

    const forgeStep = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(1.35, 1.55, 0.28, 16)),
      brushedChromeMat
    );
    forgeStep.position.y = 0.56;
    forgeGroup.add(forgeStep);

    const stage2CoreMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x22d3ee,
        emissive: 0x06b6d4,
        emissiveIntensity: 1.8,
        roughness: 0.15,
      })
    );
    const holoPad = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(1.05, 1.05, 0.08, 32)),
      stage2CoreMat
    );
    holoPad.position.y = 0.74;
    forgeGroup.add(holoPad);

    // 3 Motorized Gimbal Gyroscope Rings
    const gyroRingOuter = new THREE.Mesh(
      trackGeo(new THREE.TorusGeometry(1.55, 0.065, 14, 48)),
      brushedChromeMat
    );
    gyroRingOuter.position.y = 2.15;
    forgeGroup.add(gyroRingOuter);

    const gyroRingMid = new THREE.Mesh(
      trackGeo(new THREE.TorusGeometry(1.24, 0.055, 14, 42)),
      copperAccentMat
    );
    gyroRingMid.position.y = 2.15;
    forgeGroup.add(gyroRingMid);

    const gyroRingInner = new THREE.Mesh(
      trackGeo(new THREE.TorusGeometry(0.95, 0.045, 12, 36)),
      stage2CoreMat
    );
    gyroRingInner.position.y = 2.15;
    forgeGroup.add(gyroRingInner);

    const avatarCrystal = new THREE.Mesh(
      trackGeo(new THREE.OctahedronGeometry(0.52, 1)),
      stage2CoreMat
    );
    avatarCrystal.position.y = 2.15;
    forgeGroup.add(avatarCrystal);

    const forgeCrown = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.32, 0.68, 0.55, 12)),
      darkTitaniumMat
    );
    forgeCrown.position.y = 3.95;
    forgeGroup.add(forgeCrown);
    scene.add(forgeGroup);

    // =========================================================================
    // 4. STATION 3: KLING MOTION-SYNTHESIS TURBINE (7-part Group at x = -3.8, z = -0.5)
    // =========================================================================
    const klingGroup = new THREE.Group();
    klingGroup.position.set(-3.8, floorY, -0.5);
    addContactShadow(-3.8, -0.5, 0.95);

    const klingSupportL = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.45, 1.5, 1.4)),
      darkTitaniumMat
    );
    klingSupportL.position.set(-0.75, 0.75, 0);
    klingGroup.add(klingSupportL);

    const klingSupportR = new THREE.Mesh(klingSupportL.geometry, darkTitaniumMat);
    klingSupportR.position.set(0.75, 0.75, 0);
    klingGroup.add(klingSupportR);

    const klingBarrel = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.88, 0.88, 2.2, 24, 1, true)),
      outerPipeGlassMat
    );
    klingBarrel.rotation.z = Math.PI / 2;
    klingBarrel.position.y = 1.65;
    klingBarrel.renderOrder = 2;
    klingGroup.add(klingBarrel);

    const stage3CoreMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xa855f7,
        emissive: 0x9333ea,
        emissiveIntensity: 1.45,
        roughness: 0.22,
      })
    );
    const klingCore = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.36, 0.36, 2.1, 16)),
      stage3CoreMat
    );
    klingCore.rotation.z = Math.PI / 2;
    klingCore.position.y = 1.65;
    klingGroup.add(klingCore);

    const rotorGroup = new THREE.Group();
    rotorGroup.position.y = 1.65;
    const bladeGeo = trackGeo(new THREE.BoxGeometry(1.5, 0.14, 0.28));
    for (let b = 0; b < 6; b++) {
      const blade = new THREE.Mesh(bladeGeo, brushedChromeMat);
      blade.rotation.x = (b / 6) * Math.PI;
      blade.position.x = (b - 2.5) * 0.26;
      rotorGroup.add(blade);
    }
    klingGroup.add(rotorGroup);
    scene.add(klingGroup);

    // =========================================================================
    // 5. STATION 4: WEBP ALPHA PRISM CHAMBER (x = -6.5, z = +1.1)
    // =========================================================================
    const webpGroup = new THREE.Group();
    webpGroup.position.set(-6.5, floorY, 1.1);
    addContactShadow(-6.5, 1.1, 0.72);

    const webpBase = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.95, 1.12, 0.45, 6)),
      darkTitaniumMat
    );
    webpBase.position.y = 0.225;
    webpGroup.add(webpBase);

    const stage4CoreMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x34d399,
        emissive: 0x10b981,
        emissiveIntensity: 1.5,
        roughness: 0.16,
      })
    );
    const alphaPrism = new THREE.Mesh(
      trackGeo(new THREE.IcosahedronGeometry(0.52, 0)),
      stage4CoreMat
    );
    alphaPrism.position.y = 1.55;
    webpGroup.add(alphaPrism);

    const webpShell = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.75, 0.75, 1.8, 6)),
      outerPipeGlassMat
    );
    webpShell.position.y = 1.45;
    webpShell.renderOrder = 2;
    webpGroup.add(webpShell);

    const webpCap = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.5, 0.82, 0.32, 6)),
      brushedChromeMat
    );
    webpCap.position.y = 2.48;
    webpGroup.add(webpCap);
    scene.add(webpGroup);

    // =========================================================================
    // 6. STATION 5: RTMP LIVE BROADCAST UPLINK TOWER & DISH (x = -9.0, z = -1.1)
    // =========================================================================
    const rtmpGroup = new THREE.Group();
    rtmpGroup.position.set(-9.0, floorY, -1.1);
    addContactShadow(-9.0, -1.1, 0.9);

    const rtmpTowerBase = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(1.0, 1.3, 0.55, 8)),
      darkTitaniumMat
    );
    rtmpTowerBase.position.y = 0.275;
    rtmpGroup.add(rtmpTowerBase);

    const rtmpMast = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.28, 0.48, 2.2, 12)),
      brushedChromeMat
    );
    rtmpMast.position.y = 1.5;
    rtmpGroup.add(rtmpMast);

    // Parabolic Dish via LatheGeometry
    const dishPoints = [
      new THREE.Vector2(0.05, 0),
      new THREE.Vector2(0.55, 0.12),
      new THREE.Vector2(1.05, 0.38),
      new THREE.Vector2(1.38, 0.72),
    ];
    const dishGeo = trackGeo(new THREE.LatheGeometry(dishPoints, 28));
    const dishMesh = new THREE.Mesh(dishGeo, brushedChromeMat);
    dishMesh.position.set(0, 2.55, 0);
    dishMesh.rotation.z = -0.32;
    dishMesh.material.side = THREE.DoubleSide;
    rtmpGroup.add(dishMesh);

    const stage5CoreMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xf43f5e,
        emissive: 0xe11d48,
        emissiveIntensity: 1.6,
        roughness: 0.2,
      })
    );
    const feedHorn = new THREE.Mesh(
      trackGeo(new THREE.SphereGeometry(0.24, 16, 16)),
      stage5CoreMat
    );
    feedHorn.position.set(0.35, 3.45, 0);
    rtmpGroup.add(feedHorn);

    // Ascending Uplink Rings
    const uplinkRings: THREE.Mesh[] = [];
    const uplinkRingGeo = trackGeo(new THREE.TorusGeometry(0.65, 0.035, 10, 28));
    for (let r = 0; r < 3; r++) {
      const ring = new THREE.Mesh(uplinkRingGeo, stage5CoreMat);
      ring.rotation.x = Math.PI / 2;
      ring.rotation.y = 0.32;
      ring.position.set(0.5 + r * 0.25, 3.8 + r * 0.75, 0);
      uplinkRings.push(ring);
      rtmpGroup.add(ring);
    }
    scene.add(rtmpGroup);

    // =========================================================================
    // 7. CURVED 3D CONDUIT PIPES (TubeGeometry + Flange Collars + Flowing Pulses)
    // =========================================================================
    interface PipeCircuit {
      curve: THREE.CatmullRomCurve3;
      categoryTag?: AdaptationMode;
      stageIndex: number;
      coreMat: THREE.MeshStandardMaterial;
      baseHex: number;
    }

    const circuits: PipeCircuit[] = [
      // 3 Intake Pipes -> Station 1 Hub
      {
        categoryTag: 'replace',
        stageIndex: 0,
        baseHex: 0x06b6d4,
        coreMat: trackMat(
          new THREE.MeshStandardMaterial({
            color: 0x06b6d4,
            emissive: 0x06b6d4,
            emissiveIntensity: 1.3,
          })
        ),
        curve: new THREE.CatmullRomCurve3([
          new THREE.Vector3(7.4, floorY + 1.25, -3.2),
          new THREE.Vector3(6.1, floorY + 1.65, -2.5),
          new THREE.Vector3(5.0, floorY + 1.35, -0.9),
          new THREE.Vector3(3.8, floorY + 1.35, -0.25),
        ]),
      },
      {
        categoryTag: 'join',
        stageIndex: 0,
        baseHex: 0x818cf8,
        coreMat: trackMat(
          new THREE.MeshStandardMaterial({
            color: 0x818cf8,
            emissive: 0x6366f1,
            emissiveIntensity: 1.3,
          })
        ),
        curve: new THREE.CatmullRomCurve3([
          new THREE.Vector3(7.4, floorY + 1.25, 0),
          new THREE.Vector3(6.0, floorY + 2.05, 0),
          new THREE.Vector3(4.8, floorY + 1.55, 0),
          new THREE.Vector3(3.8, floorY + 1.45, 0),
        ]),
      },
      {
        categoryTag: 'ride',
        stageIndex: 0,
        baseHex: 0xf59e0b,
        coreMat: trackMat(
          new THREE.MeshStandardMaterial({
            color: 0xf59e0b,
            emissive: 0xd97706,
            emissiveIntensity: 1.3,
          })
        ),
        curve: new THREE.CatmullRomCurve3([
          new THREE.Vector3(7.4, floorY + 1.25, 3.2),
          new THREE.Vector3(6.1, floorY + 1.65, 2.5),
          new THREE.Vector3(5.0, floorY + 1.35, 0.9),
          new THREE.Vector3(3.8, floorY + 1.35, 0.25),
        ]),
      },
      // Station 1 (Segment Hub) -> Station 2 (OpenAI Character Forge) — Upper & Lower Twin Conduits
      {
        stageIndex: 1,
        baseHex: 0x22d3ee,
        coreMat: trackMat(
          new THREE.MeshStandardMaterial({
            color: 0x22d3ee,
            emissive: 0x06b6d4,
            emissiveIntensity: 1.5,
          })
        ),
        curve: new THREE.CatmullRomCurve3([
          new THREE.Vector3(3.6, floorY + 1.85, -0.2),
          new THREE.Vector3(2.4, floorY + 3.15, -0.8),
          new THREE.Vector3(1.1, floorY + 3.15, -0.4),
          new THREE.Vector3(0.0, floorY + 2.25, 0.0),
        ]),
      },
      {
        stageIndex: 1,
        baseHex: 0x38bdf8,
        coreMat: trackMat(
          new THREE.MeshStandardMaterial({
            color: 0x38bdf8,
            emissive: 0x0284c7,
            emissiveIntensity: 1.2,
          })
        ),
        curve: new THREE.CatmullRomCurve3([
          new THREE.Vector3(3.6, floorY + 0.95, 0.25),
          new THREE.Vector3(2.3, floorY + 0.65, 1.15),
          new THREE.Vector3(1.1, floorY + 0.75, 0.85),
          new THREE.Vector3(0.0, floorY + 0.95, 0.0),
        ]),
      },
      // Station 2 (OpenAI Forge) -> Station 3 (Kling Turbine)
      {
        stageIndex: 2,
        baseHex: 0xa855f7,
        coreMat: trackMat(
          new THREE.MeshStandardMaterial({
            color: 0xc084fc,
            emissive: 0x9333ea,
            emissiveIntensity: 1.5,
          })
        ),
        curve: new THREE.CatmullRomCurve3([
          new THREE.Vector3(-0.3, floorY + 2.15, 0.0),
          new THREE.Vector3(-1.4, floorY + 2.95, -1.1),
          new THREE.Vector3(-2.6, floorY + 2.45, -0.9),
          new THREE.Vector3(-3.8, floorY + 1.65, -0.5),
        ]),
      },
      // Station 3 (Kling Turbine) -> Station 4 (WebP Alpha Prism)
      {
        stageIndex: 3,
        baseHex: 0x34d399,
        coreMat: trackMat(
          new THREE.MeshStandardMaterial({
            color: 0x34d399,
            emissive: 0x059669,
            emissiveIntensity: 1.5,
          })
        ),
        curve: new THREE.CatmullRomCurve3([
          new THREE.Vector3(-4.6, floorY + 1.65, -0.5),
          new THREE.Vector3(-5.3, floorY + 1.15, 0.45),
          new THREE.Vector3(-5.9, floorY + 1.35, 1.05),
          new THREE.Vector3(-6.5, floorY + 1.5, 1.1),
        ]),
      },
      // Station 4 (WebP Alpha Prism) -> Station 5 (RTMP Uplink Tower)
      {
        stageIndex: 4,
        baseHex: 0xf43f5e,
        coreMat: trackMat(
          new THREE.MeshStandardMaterial({
            color: 0xfb7185,
            emissive: 0xe11d48,
            emissiveIntensity: 1.55,
          })
        ),
        curve: new THREE.CatmullRomCurve3([
          new THREE.Vector3(-6.5, floorY + 1.85, 1.1),
          new THREE.Vector3(-7.4, floorY + 2.55, 0.5),
          new THREE.Vector3(-8.2, floorY + 2.25, -0.45),
          new THREE.Vector3(-9.0, floorY + 1.9, -1.1),
        ]),
      },
    ];

    // Build Outer Glass Conduits + Inner Plasma Cores + Collect Flange Positions
    const flangeTransforms: Array<{ pos: THREE.Vector3; quat: THREE.Quaternion }> = [];

    circuits.forEach((circuit) => {
      const outerGeo = trackGeo(new THREE.TubeGeometry(circuit.curve, 36, 0.25, 12, false));
      const outerMesh = new THREE.Mesh(outerGeo, outerPipeGlassMat);
      outerMesh.renderOrder = 2;
      scene.add(outerMesh);

      const innerGeo = trackGeo(new THREE.TubeGeometry(circuit.curve, 36, 0.105, 8, false));
      const innerMesh = new THREE.Mesh(innerGeo, circuit.coreMat);
      scene.add(innerMesh);

      // 7 metallic pipe collar flanges per conduit
      for (let k = 1; k <= 7; k++) {
        const u = k / 8;
        const pt = circuit.curve.getPointAt(u);
        const tangent = circuit.curve.getTangentAt(u).normalize();
        const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), tangent);
        flangeTransforms.push({ pos: pt, quat: q });
      }
    });

    // InstancedMesh for all 56 Pipe Collar Flanges (> 20 identical parts rule)
    const flangeGeo = trackGeo(new THREE.TorusGeometry(0.285, 0.044, 10, 20));
    const flangeInstanced = new THREE.InstancedMesh(
      flangeGeo,
      brushedChromeMat,
      flangeTransforms.length
    );
    _scaleVec.set(1, 1, 1);
    flangeTransforms.forEach((tr, idx) => {
      _mat4.compose(tr.pos, tr.quat, _scaleVec);
      flangeInstanced.setMatrixAt(idx, _mat4);
    });
    flangeInstanced.instanceMatrix.needsUpdate = true;
    flangeInstanced.computeBoundingSphere();
    scene.add(flangeInstanced);

    // InstancedMesh for 64 Flowing Photon / Video Data Pulses inside the 3D Pipes
    const pulsesPerCircuit = 8;
    const totalPulses = circuits.length * pulsesPerCircuit;
    const pulseGeo = trackGeo(new THREE.SphereGeometry(0.145, 12, 12));
    const pulseMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
      })
    );
    const pulseInstanced = new THREE.InstancedMesh(pulseGeo, pulseMat, totalPulses);
    pulseInstanced.frustumCulled = false;
    pulseInstanced.instanceColor = new THREE.InstancedBufferAttribute(
      new Float32Array(totalPulses * 3),
      3
    );
    for (let cIdx = 0; cIdx < circuits.length; cIdx++) {
      _color.setHex(circuits[cIdx].baseHex).lerp(new THREE.Color(0xffffff), 0.45);
      for (let p = 0; p < pulsesPerCircuit; p++) {
        pulseInstanced.setColorAt(cIdx * pulsesPerCircuit + p, _color);
      }
    }
    pulseInstanced.instanceColor.needsUpdate = true;
    scene.add(pulseInstanced);

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    // ResizeObserver keeps viewport crisp without wiping buffer when dimensions haven't changed
    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = Math.max(280, Math.floor(entry.contentRect.width));
      const h = Math.max(280, Math.floor(entry.contentRect.height));
      if (w === currentW && h === currentH) return;
      currentW = w;
      currentH = h;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      renderer.render(scene, camera);
    });
    resizeObserver.observe(container);

    // Software-WebGL fence-paced loop vs GPU rAF loop
    let frameId = 0;
    let isUnmounted = false;
    const startPerfMs = performance.now();
    let prevPerfMs = startPerfMs;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      gl.flush();
      const poll = () => {
        if (isUnmounted) return;
        const state = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function tick() {
      if (isUnmounted) return;
      const nowMs = performance.now();
      const dt = Math.min(0.1, Math.max(0.001, (nowMs - prevPerfMs) / 1000));
      prevPerfMs = nowMs;
      const elapsed = (nowMs - startPerfMs) / 1000;
      const props = livePropsRef.current;

      // Smooth exponential camera preset transitions
      if (props.presetTransitionActive) {
        const spec = CAMERA_PRESETS[props.cameraPreset];
        const dampFactor = 1 - Math.exp(-5.2 * dt);
        _vec3A.set(spec.pos[0], spec.pos[1], spec.pos[2]);
        _vec3B.set(spec.target[0], spec.target[1], spec.target[2]);
        camera.position.lerp(_vec3A, dampFactor);
        controls.target.lerp(_vec3B, dampFactor);
        if (
          camera.position.distanceToSquared(_vec3A) < 0.004 &&
          controls.target.distanceToSquared(_vec3B) < 0.004
        ) {
          props.presetTransitionActive = false;
        }
      }
      controls.update();

      const speedBoost = props.isJobRunning ? 2.35 : 1.0;

      // Animate Central OpenAI Gyroscope Rings & Levitating Crystal
      gyroRingOuter.rotation.y = elapsed * 0.55 * speedBoost;
      gyroRingOuter.rotation.x = Math.sin(elapsed * 0.7) * 0.35;
      gyroRingMid.rotation.x = elapsed * 0.85 * speedBoost;
      gyroRingMid.rotation.z = Math.cos(elapsed * 0.6) * 0.45;
      gyroRingInner.rotation.z = -elapsed * 1.15 * speedBoost;
      avatarCrystal.rotation.y = elapsed * 1.25 * speedBoost;
      avatarCrystal.position.y = 2.15 + Math.sin(elapsed * 2.4) * 0.09;

      // Animate Kling Turbine Rotor & WebP Alpha Prism
      rotorGroup.rotation.x = elapsed * 2.8 * speedBoost;
      alphaPrism.rotation.y = -elapsed * 0.9 * speedBoost;
      alphaPrism.rotation.x = elapsed * 0.45;

      // Animate RTMP Uplink Rings shooting skyward along dish axis
      const rtmpStreaming =
        props.rtmpStatus === 'streaming' ||
        props.rtmpStatus === 'sent' ||
        props.activeStage === 'ready_for_live';
      for (let r = 0; r < uplinkRings.length; r++) {
        const ring = uplinkRings[r];
        const cycle = ((elapsed * (rtmpStreaming ? 1.6 : 0.65) + r * 0.33) % 1.0);
        ring.position.set(0.38 + cycle * 0.85, 3.5 + cycle * 2.2, 0);
        const s = 0.55 + cycle * 1.15;
        ring.scale.set(s, s, s);
      }

      // Highlight selected category intake core
      for (let i = 0; i < intakeSpecs.length; i++) {
        const spec = intakeSpecs[i];
        if (!spec.coreMat) continue;
        const isHighlighted =
          props.activeCategory === 'all' || props.activeCategory === spec.id;
        spec.coreMat.emissiveIntensity = isHighlighted ? 1.75 : 0.42;
      }

      // Advance all 64 Photon Data Pulses along the curved 3D Conduit Pipes
      const stageMap: Record<PipelineStageId, number> = {
        preparing_segment: 0,
        creating_character_openai: 1,
        editing_kling: 2,
        exporting_webp: 3,
        ready_for_live: 4,
      };
      const activeIdx = props.activeStage ? stageMap[props.activeStage] : -1;

      for (let cIdx = 0; cIdx < circuits.length; cIdx++) {
        const circuit = circuits[cIdx];
        const catActive =
          !circuit.categoryTag ||
          props.activeCategory === 'all' ||
          props.activeCategory === circuit.categoryTag;

        const isStageHot = activeIdx === circuit.stageIndex;
        circuit.coreMat.emissiveIntensity = !catActive
          ? 0.35
          : isStageHot
          ? 2.4
          : 1.25;

        const localSpeed = (isStageHot ? 0.68 : 0.34) * speedBoost;
        for (let p = 0; p < pulsesPerCircuit; p++) {
          const instanceIdx = cIdx * pulsesPerCircuit + p;
          const u = (elapsed * localSpeed + p / pulsesPerCircuit) % 1.0;
          circuit.curve.getPointAt(u, _vec3A);
          const pulseScale = catActive ? (isStageHot ? 1.35 : 0.95) : 0.38;
          _scaleVec.setScalar(pulseScale);
          _quat.identity();
          _mat4.compose(_vec3A, _quat, _scaleVec);
          pulseInstanced.setMatrixAt(instanceIdx, _mat4);
        }
      }
      pulseInstanced.instanceMatrix.needsUpdate = true;

      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = window.requestAnimationFrame(tick);
      }
    }

    tick();

    return () => {
      isUnmounted = true;
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      resizeObserver.disconnect();
      controls.removeEventListener('start', onControlStart);
      controls.dispose();
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
    };
  }, []);

  return (
    <section
      aria-label="כור צנרת תלת־ממדי להפקת מתנות לייב"
      className={`relative w-full rounded-3xl overflow-hidden border border-slate-800 bg-[#050811] select-none transition-all ${
        expandedHeight ? 'h-[640px] sm:h-[700px]' : 'h-[470px] sm:h-[520px]'
      }`}
    >
      {/* Dedicated Empty WebGL Mount Container (Zero backdrop-filter over canvas) */}
      <div
        ref={canvasMountRef}
        data-testid="pipeline-3d-mount"
        className="absolute inset-0 w-full h-full"
      />

      {webglFallback && (
        <div className="absolute inset-0 flex items-center justify-center bg-[#050811] text-slate-300 text-sm p-6 text-center">
          תצוגת התלת־ממד מושעית כעת בדפדפן זה — כל כלי ההפקה, ה־API ושידור ה־RTMP פעילים באופן מלא.
        </div>
      )}

      {/* Top Minimal HUD Title & Real Metrics (Unobstructed Center Viewport) */}
      <div className="pointer-events-none absolute top-4 right-4 left-4 z-10 flex flex-wrap items-start justify-between gap-3">
        <div className="pointer-events-auto bg-[#070B14]/92 border border-slate-800 rounded-2xl px-4 py-3 max-w-xl">
          <h1 className="font-display text-base sm:text-lg font-bold text-slate-50 tracking-tight">
            כור הפקת מתנות לייב בתלת־ממד (API ← OpenAI ← Kling ← RTMP)
          </h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400 font-mono-tabular">
            <span>{templatesCount} תבניות נקיות</span>
            <span aria-hidden="true">·</span>
            <span>{playersTrackedCount} שחקנים במעקב הצעות</span>
            <span aria-hidden="true">·</span>
            <span>{readyGiftsCount} מוכנות לשידור</span>
          </div>
        </div>

        {/* Active Preparing Spinning WebP Indicator + Expand Height Button */}
        <div className="pointer-events-auto flex items-center gap-2.5">
          {preparingSpinnerUrl && (
            <div className="flex items-center gap-2.5 bg-[#070B14]/95 border border-cyan-500/60 rounded-2xl px-3 py-1.5">
              <img
                src={preparingSpinnerUrl}
                alt="אנימציית הכנה מסתובבת לשחקן"
                referrerPolicy="no-referrer"
                className="w-10 h-10 object-contain shrink-0"
              />
              <div className="text-xs">
                <p className="font-semibold text-cyan-300 whitespace-nowrap">
                  מחזיר WebP מסתובב ב־API
                </p>
                <p className="text-[11px] text-slate-400 whitespace-nowrap">
                  מכין סרטון אישי לשידור RTMP
                </p>
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={() => setExpandedHeight((v) => !v)}
            aria-label={expandedHeight ? 'הקטן תצוגת תלת־ממד' : 'הגדל תצוגת תלת־ממד'}
            className="h-10 px-3 rounded-xl bg-[#070B14]/92 border border-slate-800 hover:border-cyan-500/60 text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            {expandedHeight ? (
              <>
                <Minimize2 className="w-3.5 h-3.5 text-cyan-400" />
                <span>גובה רגיל</span>
              </>
            ) : (
              <>
                <Maximize2 className="w-3.5 h-3.5 text-cyan-400" />
                <span>הרחב תלת־ממד</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Collapsible Unified Bottom Control Dock (Zero Side-Panel Occlusion) */}
      <div className="pointer-events-none absolute bottom-4 inset-x-4 z-10 flex flex-col items-center">
        <button
          type="button"
          onClick={() => setDockCollapsed((c) => !c)}
          className="pointer-events-auto mb-1.5 px-3 py-1 rounded-t-xl rounded-b-md bg-[#070B14]/95 border border-slate-800 hover:border-slate-700 text-[11px] font-medium text-slate-300 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
        >
          {dockCollapsed ? (
            <>
              <ChevronUp className="w-3.5 h-3.5 text-cyan-400" />
              <span>הצג פקדי מצלמה וצנרת</span>
            </>
          ) : (
            <>
              <ChevronDown className="w-3.5 h-3.5 text-cyan-400" />
              <span>הסתר פקדים (מצב קולנוע)</span>
            </>
          )}
        </button>

        {!dockCollapsed && (
          <div className="pointer-events-auto w-full max-w-4xl bg-[#070B14]/95 border border-slate-800 rounded-2xl p-2.5 flex flex-wrap items-center justify-between gap-2">
            {/* Camera Station Presets */}
            <div
              role="group"
              aria-label="זוויות מצלמה בכור התלת־ממדי"
              className="flex flex-wrap items-center gap-1"
            >
              {(Object.keys(CAMERA_PRESETS) as CameraPresetId[]).map((presetKey) => {
                const active = cameraPreset === presetKey;
                return (
                  <button
                    key={presetKey}
                    type="button"
                    onClick={() => selectPreset(presetKey)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-medium transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5 ${
                      active
                        ? 'bg-cyan-500 text-slate-950 font-semibold'
                        : 'text-slate-300 hover:bg-slate-800/90 hover:text-white'
                    }`}
                  >
                    {presetKey === 'rtmp' ? (
                      <Radio className="w-3.5 h-3.5" />
                    ) : presetKey === 'overview' ? (
                      <Eye className="w-3.5 h-3.5" />
                    ) : (
                      <Compass className="w-3.5 h-3.5" />
                    )}
                    <span>{CAMERA_PRESETS[presetKey].label}</span>
                  </button>
                );
              })}
            </div>

            {/* 3 Conduit Category Selector */}
            <div
              role="group"
              aria-label="סינון צנרת לפי שלוש הקטגוריות"
              className="flex flex-wrap items-center gap-1 border-r border-slate-800 pr-2"
            >
              {(
                [
                  { id: 'all', label: 'כל הצינורות' },
                  { id: 'replace', label: 'החלפת דמות' },
                  { id: 'join', label: 'צירוף דמות' },
                  { id: 'ride', label: 'רכיבה על יצור' },
                ] as Array<{ id: 'all' | AdaptationMode; label: string }>
              ).map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => {
                    onSelectCategory(cat.id);
                    if (cat.id !== 'all') selectPreset('intake');
                  }}
                  className={`px-2.5 py-1.5 rounded-xl text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    activeCategory === cat.id
                      ? 'bg-slate-100 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/80'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
