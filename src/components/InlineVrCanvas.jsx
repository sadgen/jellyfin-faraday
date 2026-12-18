import { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react';
import * as THREE from 'three';
import { Glasses, X } from 'lucide-react';
import { normalizeGyroSweepDeg } from '../utils/playbackDefaults';
import { gyroSensitivityFactor, scaleQuaternionAngle } from '../utils/gyroMath';

export const VR_MODES = [
  { id: '180_3d_sbs', label: '180° 3D (左右 SBS)' },
  { id: '180_2d', label: '180° 半球全景 (Dome)' },
  { id: '360_2d', label: '360° 全景 (2D)' },
  { id: '360_3d_sbs', label: '360° 3D (左右 SBS)' },
  { id: '360_3d_tb', label: '360° 3D (上下 Top-Bottom)' },
  { id: 'plane_cinema', label: '📺 虚拟曲面巨幕' }
];

// three.js DeviceOrientationControls 同款换算：设备欧拉角 → 相机四元数，
// 并按屏幕旋转角（横屏 90°/270°）补偿轴向。朴素的 alpha→yaw 映射在横握手机时
// 左右/俯仰轴完全错乱，这是"陀螺仪用起来不对"的主因。
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const FLIP_X = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5));
const _euler = new THREE.Euler();
const _qScreen = new THREE.Quaternion();
function deviceOrientationToQuat(alphaDeg, betaDeg, gammaDeg, screenAngleDeg, out) {
  _euler.set(
    THREE.MathUtils.degToRad(betaDeg),
    THREE.MathUtils.degToRad(alphaDeg),
    -THREE.MathUtils.degToRad(gammaDeg),
    'YXZ'
  );
  out.setFromEuler(_euler);
  out.multiply(FLIP_X);
  out.multiply(_qScreen.setFromAxisAngle(Z_AXIS, -THREE.MathUtils.degToRad(screenAngleDeg)));
  return out;
}
function getScreenAngleDeg() {
  const angle = window.screen?.orientation?.angle ?? window.orientation ?? 0;
  return angle || 0;
}

export default function InlineVrCanvas({
  videoRef,
  isActive,
  onClose,
  initialMode = '180_3d_sbs',
  gyroActive = false,
  gyroSweepDeg = 90,
  recenterSignal = 0
}) {
  const containerRef = useRef(null);
  const sceneRef = useRef(null);
  const cameraRef = useRef(null);
  const rendererRef = useRef(null);
  const meshRef = useRef(null);
  const textureRef = useRef(null);
  const animFrameRef = useRef(null);

  // Rotation & State
  const isUserInteractingRef = useRef(false);
  const onPointerDownPointerXRef = useRef(0);
  const onPointerDownPointerYRef = useRef(0);
  const onPointerDownLonRef = useRef(0);
  const onPointerDownLatRef = useRef(0);
  const lonRef = useRef(0);
  const latRef = useRef(0);
  const phiRef = useRef(0);
  const thetaRef = useRef(0);
  const fovRef = useRef(100);

  const [vrMode, setVrMode] = useState(initialMode);
  const [_fov, setFov] = useState(100);
  const [swapEyes, setSwapEyes] = useState(false);

  // 设备朝向 → 生效的相机朝向：相对零点旋转角按灵敏度倍率缩放。
  // factor=1（高/90°）直接返回原设备朝向（零开销，与原行为完全一致）。
  const computeEffectiveGyroQuat = (deviceQ, factor) => {
    const out = effectiveGyroQuatRef.current;
    const zeroQ = gyroZeroQuatRef.current;
    if (!deviceQ || !zeroQ || Math.abs(factor - 1) < 1e-4 || factor <= 0) {
      return out.copy(deviceQ);
    }
    relGyroQuatRef.current.copy(zeroQ).invert().multiply(deviceQ);
    scaleQuaternionAngle(relGyroQuatRef.current, factor, scaledGyroQuatRef.current);
    return out.copy(zeroQ).multiply(scaledGyroQuatRef.current);
  };

  // 陀螺仪（四元数模式）：gyroQuat = 当前设备朝向，gyroZeroQuat = 零点校准瞬间的设备朝向，
  // recenterQuat = 零点校准偏置。渲染循环取 camera.quaternion = recenter × effectiveGyro，
  // 其中 effectiveGyro 把「相对零点的旋转角」按灵敏度倍率缩放（gyroSweepDeg=0 视为关闭）。
  // 拖拽拖动 recenter 实现手动转向。
  const normalizedGyroSweep = normalizeGyroSweepDeg(gyroSweepDeg);
  const gyroEnabled = gyroActive && normalizedGyroSweep > 0;
  const isGyroActiveRef = useRef(false);
  isGyroActiveRef.current = gyroEnabled;
  const gyroSweepRef = useRef(normalizedGyroSweep);
  gyroSweepRef.current = normalizedGyroSweep;
  const gyroQuatRef = useRef(null);
  const gyroZeroQuatRef = useRef(null);
  const recenterQuatRef = useRef(null);
  const relGyroQuatRef = useRef(null);
  const scaledGyroQuatRef = useRef(null);
  const effectiveGyroQuatRef = useRef(null);
  if (!relGyroQuatRef.current) {
    relGyroQuatRef.current = new THREE.Quaternion();
    scaledGyroQuatRef.current = new THREE.Quaternion();
    effectiveGyroQuatRef.current = new THREE.Quaternion();
  }

  useEffect(() => {
    if (initialMode) {
      setVrMode(initialMode);
    }
  }, [initialMode]);

  // Setup Geometry based on VR mode
  const setupGeometry = useCallback((mode, isSwap = swapEyes) => {
    const scene = sceneRef.current;
    if (!scene || !textureRef.current) return;

    if (meshRef.current) {
      scene.remove(meshRef.current);
      if (meshRef.current.geometry) meshRef.current.geometry.dispose();
      if (meshRef.current.material) meshRef.current.material.dispose();
      meshRef.current = null;
    }

    let geometry;
    const radius = 500;

    switch (mode) {
      case '180_2d':
        // 180 Hemisphere Dome
        geometry = new THREE.SphereGeometry(radius, 64, 32, -Math.PI / 2, Math.PI, 0, Math.PI);
        geometry.scale(-1, 1, 1);
        break;

      case '180_3d_sbs': {
        // 180 SBS 3D: 正常取左眼 [0.0, 0.5]，Swap Eyes 取右眼 [0.5, 1.0]
        geometry = new THREE.SphereGeometry(radius, 64, 32, -Math.PI / 2, Math.PI, 0, Math.PI);
        geometry.scale(-1, 1, 1);
        const uvs180 = geometry.attributes.uv;
        const uOffset = isSwap ? 0.5 : 0.0;
        for (let i = 0; i < uvs180.count; i++) {
          uvs180.setX(i, uvs180.getX(i) * 0.5 + uOffset);
        }
        uvs180.needsUpdate = true;
        break;
      }

      case '360_3d_sbs': {
        // 360 SBS 3D: 正常取左眼 [0.0, 0.5]，Swap Eyes 取右眼 [0.5, 1.0]
        geometry = new THREE.SphereGeometry(radius, 64, 32);
        geometry.scale(-1, 1, 1);
        const uvs360 = geometry.attributes.uv;
        const uOffset = isSwap ? 0.5 : 0.0;
        for (let i = 0; i < uvs360.count; i++) {
          uvs360.setX(i, uvs360.getX(i) * 0.5 + uOffset);
        }
        uvs360.needsUpdate = true;
        break;
      }

      case '360_3d_tb': {
        // 360 Top-Bottom 3D: 正常取上半部 [0.5, 1.0]，Swap Eyes 取下半部 [0.0, 0.5]
        geometry = new THREE.SphereGeometry(radius, 64, 32);
        geometry.scale(-1, 1, 1);
        const uvsTb = geometry.attributes.uv;
        const vOffset = isSwap ? 0.0 : 0.5;
        for (let i = 0; i < uvsTb.count; i++) {
          uvsTb.setY(i, uvsTb.getY(i) * 0.5 + vOffset);
        }
        uvsTb.needsUpdate = true;
        break;
      }

      case 'plane_cinema':
        // Curved Virtual Cinema Screen
        geometry = new THREE.CylinderGeometry(radius * 0.8, radius * 0.8, radius * 0.9, 48, 1, true, -Math.PI / 3, (2 * Math.PI) / 3);
        geometry.scale(-1, 1, 1);
        break;

      case '360_2d':
      default:
        // Full 360 Equirectangular Sphere
        geometry = new THREE.SphereGeometry(radius, 64, 32);
        geometry.scale(-1, 1, 1);
        break;
    }

    const material = new THREE.MeshBasicMaterial({
      map: textureRef.current,
      side: THREE.FrontSide
    });

    const mesh = new THREE.Mesh(geometry, material);
    scene.add(mesh);
    meshRef.current = mesh;
  }, [swapEyes]);

  // Initialize Three.js WebGL Engine inside current window/tile container
  useEffect(() => {
    if (!isActive || !containerRef.current || !videoRef.current) return;

    const container = containerRef.current;
    const width = container.clientWidth || 400;
    const height = container.clientHeight || 225;

    // 1. Scene
    const scene = new THREE.Scene();
    sceneRef.current = scene;

    // 2. Camera
    const camera = new THREE.PerspectiveCamera(fovRef.current, width / height, 1, 1100);
    camera.target = new THREE.Vector3(0, 0, 0);
    cameraRef.current = camera;

    // 3. Renderer
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    rendererRef.current = renderer;

    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    // 4. Video Texture bound directly to current playing <video> element
    const video = videoRef.current;
    const texture = new THREE.VideoTexture(video);
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.format = THREE.RGBAFormat;
    textureRef.current = texture;

    setupGeometry(vrMode);

    // 5. Render Loop
    let isRunning = true;
    const animate = () => {
      if (!isRunning) return;
      animFrameRef.current = requestAnimationFrame(animate);

      if (isGyroActiveRef.current && recenterQuatRef.current && gyroQuatRef.current) {
        // 陀螺仪模式：视图朝向 = 零点校准偏置 × 生效设备朝向（相对零点旋转按灵敏度倍率缩放）
        const eff = computeEffectiveGyroQuat(
          gyroQuatRef.current,
          gyroSensitivityFactor(gyroSweepRef.current)
        );
        camera.quaternion.copy(recenterQuatRef.current).multiply(eff);
      } else {
        latRef.current = Math.max(-85, Math.min(85, latRef.current));
        phiRef.current = THREE.MathUtils.degToRad(90 - latRef.current);
        thetaRef.current = THREE.MathUtils.degToRad(lonRef.current);

        camera.target.x = 500 * Math.sin(phiRef.current) * Math.cos(thetaRef.current);
        camera.target.y = 500 * Math.cos(phiRef.current);
        camera.target.z = 500 * Math.sin(phiRef.current) * Math.sin(thetaRef.current);
        camera.lookAt(camera.target);
      }

      renderer.render(scene, camera);
    };
    animate();

    const handleResize = () => {
      if (!container || !renderer || !camera) return;
      const w = container.clientWidth || 400;
      const h = container.clientHeight || 225;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };

    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(container);

    return () => {
      isRunning = false;
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
      resizeObserver.disconnect();
      if (meshRef.current) {
        scene.remove(meshRef.current);
        if (meshRef.current.geometry) meshRef.current.geometry.dispose();
        if (meshRef.current.material) meshRef.current.material.dispose();
      }
      if (textureRef.current) textureRef.current.dispose();
      if (rendererRef.current) rendererRef.current.dispose();
      if (container) container.innerHTML = '';
    };
  }, [isActive, setupGeometry, vrMode, videoRef]);

  // 零点校准：把「当前持机朝向」定义为画面正中（即 2D 视角 lon=0/lat=0 的朝向）。
  // recenter = 画面正中朝向 × 当前设备朝⁻¹；gyroZeroQuat 记下校准瞬间设备朝向，
  // 渲染时把相对零点的旋转按灵敏度倍率缩放后叠加。
  const calibrateGyro = useCallback(() => {
    const deviceQ = gyroQuatRef.current;
    if (!deviceQ) return;
    const centerQ = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().lookAt(new THREE.Vector3(0, 0, 0), new THREE.Vector3(500, 0, 0), Y_AXIS)
    );
    gyroZeroQuatRef.current = deviceQ.clone();
    recenterQuatRef.current = centerQ.multiply(deviceQ.clone().invert());
  }, []);
  const calibrateGyroRef = useRef(calibrateGyro);
  calibrateGyroRef.current = calibrateGyro;

  // 重置按钮由外部控制盘提供（recenterSignal 递增触发零点校准）
  useEffect(() => {
    if (recenterSignal > 0) calibrateGyroRef.current();
  }, [recenterSignal]);

  // Gyroscope / DeviceOrientation Listener on Mobile
  useEffect(() => {
    if (!gyroEnabled) return;

    const handleDeviceOrientation = (e) => {
      if (e.alpha === null || e.beta === null || e.gamma === null) return;
      const target = deviceOrientationToQuat(e.alpha, e.beta, e.gamma, getScreenAngleDeg(), new THREE.Quaternion());
      // 低通 + 死区：slerp 追目标姿态，滤掉手持微颤（<0.3°/事件忽略）
      if (!gyroQuatRef.current) {
        gyroQuatRef.current = target;
      } else if (gyroQuatRef.current.angleTo(target) > 0.008) {
        gyroQuatRef.current.slerp(target, 0.15);
      }
      // 首个事件自动校准一次：开启陀螺仪的瞬间，正对画面中心
      if (!recenterQuatRef.current) calibrateGyroRef.current();
    };

    window.addEventListener('deviceorientation', handleDeviceOrientation, true);
    return () => {
      window.removeEventListener('deviceorientation', handleDeviceOrientation, true);
    };
  }, [gyroEnabled]);

  // 陀螺仪关闭（含灵敏度=关闭）时清掉校准状态，回落到普通拖拽视角；
  // 关闭瞬间把当前朝向换算回 lon/lat，避免画面跳回默认正前方
  useEffect(() => {
    if (!gyroEnabled) {
      const cam = cameraRef.current;
      if (gyroQuatRef.current && cam) {
        const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
        const phi = Math.acos(Math.max(-1, Math.min(1, fwd.y)));
        latRef.current = 90 - THREE.MathUtils.radToDeg(phi);
        lonRef.current = THREE.MathUtils.radToDeg(Math.atan2(fwd.z, fwd.x));
      }
      recenterQuatRef.current = null;
      gyroQuatRef.current = null;
      gyroZeroQuatRef.current = null;
    }
  }, [gyroEnabled]);

  // 灵敏度档位切换时以「当前设备朝向」为新零点重锚，保持当前画面朝向不跳
  const prevGyroSweepRef = useRef(normalizedGyroSweep);
  useLayoutEffect(() => {
    const prevSweep = prevGyroSweepRef.current;
    prevGyroSweepRef.current = normalizedGyroSweep;
    if (prevSweep === normalizedGyroSweep) return;
    if (!isGyroActiveRef.current || normalizedGyroSweep <= 0 || prevSweep <= 0) return;
    const deviceQ = gyroQuatRef.current;
    const zeroQ = gyroZeroQuatRef.current;
    if (!deviceQ || !zeroQ || !recenterQuatRef.current) return;
    const rel = zeroQ.clone().invert().multiply(deviceQ);
    const scaled = new THREE.Quaternion();
    scaleQuaternionAngle(rel, gyroSensitivityFactor(prevSweep), scaled);
    const oldEff = zeroQ.clone().multiply(scaled);
    const currentCam = recenterQuatRef.current.clone().multiply(oldEff);
    gyroZeroQuatRef.current = deviceQ.clone();
    recenterQuatRef.current = currentCam;
  }, [normalizedGyroSweep]);

  // Pointer Drag to Look Around (Pitch & Yaw)
  const lastDragXRef = useRef(0);
  const lastDragYRef = useRef(0);
  const handlePointerDown = (e) => {
    isUserInteractingRef.current = true;
    onPointerDownPointerXRef.current = e.clientX || e.touches?.[0]?.clientX || 0;
    onPointerDownPointerYRef.current = e.clientY || e.touches?.[0]?.clientY || 0;
    lastDragXRef.current = onPointerDownPointerXRef.current;
    lastDragYRef.current = onPointerDownPointerYRef.current;
    lastDragXRef.current = onPointerDownPointerXRef.current;
    onPointerDownLonRef.current = lonRef.current;
    onPointerDownLatRef.current = latRef.current;
  };

  const handlePointerMove = (e) => {
    if (!isUserInteractingRef.current) return;
    const clientX = e.clientX || e.touches?.[0]?.clientX || 0;
    const clientY = e.clientY || e.touches?.[0]?.clientY || 0;

    if (isGyroActiveRef.current && recenterQuatRef.current) {
      // 陀螺仪模式下拖拽 = 手动调整零点朝向（水平 + 俯仰），与体感追踪叠加
      const dYaw = THREE.MathUtils.degToRad((lastDragXRef.current - clientX) * 0.18);
      const dPitch = THREE.MathUtils.degToRad((clientY - lastDragYRef.current) * 0.18);
      lastDragXRef.current = clientX;
      lastDragYRef.current = clientY;
      recenterQuatRef.current.premultiply(
        new THREE.Quaternion().setFromAxisAngle(Y_AXIS, dYaw)
      );
      // 俯仰绕当前视图右轴旋转（recenter × 生效朝向 的 X 轴），上下视角都能调
      const eff = computeEffectiveGyroQuat(
        gyroQuatRef.current || new THREE.Quaternion(),
        gyroSensitivityFactor(gyroSweepRef.current)
      );
      const totalQ = recenterQuatRef.current.clone().multiply(eff);
      const rightAxis = new THREE.Vector3(1, 0, 0).applyQuaternion(totalQ);
      recenterQuatRef.current.premultiply(
        new THREE.Quaternion().setFromAxisAngle(rightAxis, dPitch)
      );
      return;
    }

    lonRef.current = (onPointerDownPointerXRef.current - clientX) * 0.18 + onPointerDownLonRef.current;
    latRef.current = (clientY - onPointerDownPointerYRef.current) * 0.18 + onPointerDownLatRef.current;
  };

  const handlePointerUp = () => {
    isUserInteractingRef.current = false;
  };

  // Wheel to adjust FOV / Seek
  const handleWheel = (e) => {
    if (e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      const deltaFov = e.deltaY > 0 ? 4 : -4;
      const nextFov = Math.max(50, Math.min(130, fovRef.current + deltaFov));
      fovRef.current = nextFov;
      setFov(nextFov);
      if (cameraRef.current) {
        cameraRef.current.fov = nextFov;
        cameraRef.current.updateProjectionMatrix();
      }
    }
  };

  const resetOrientation = (e) => {
    if (e) e.stopPropagation();
    if (isGyroActiveRef.current && gyroQuatRef.current) {
      // 陀螺仪模式下 = 零点校准：当前持机朝向重设为画面正中
      calibrateGyroRef.current();
      return;
    }
    lonRef.current = 0;
    latRef.current = 0;
    fovRef.current = 100;
    setFov(100);
    if (cameraRef.current) {
      cameraRef.current.fov = 100;
      cameraRef.current.updateProjectionMatrix();
    }
  };

  if (!isActive) return null;

  return (
    <div className="absolute inset-0 z-20 flex flex-col bg-black overflow-hidden select-none">
      {/* Top Inline VR HUD inside this tile */}
      <div 
        className="absolute top-2 inset-x-2 z-30 flex items-center justify-between pointer-events-auto gap-1"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-1.5 bg-black/80 backdrop-blur-md px-2 py-0.5 rounded-lg border border-cyan-500/40 text-[11px] font-bold text-cyan-300 shadow-md">
          <Glasses size={13} className="animate-pulse text-amber-400" />
          <span className="hidden sm:inline">VR 模式</span>
        </div>

        <div className="flex items-center gap-1">
          {/* Mode Selector */}
          <select
            value={vrMode}
            onChange={(e) => {
              const mode = e.target.value;
              setVrMode(mode);
              setupGeometry(mode);
            }}
            className="px-2 py-0.5 rounded-lg bg-black/85 border border-cyan-400/50 text-cyan-300 text-[10px] sm:text-[11px] font-medium focus:outline-none cursor-pointer max-w-[130px] sm:max-w-none truncate"
          >
            {VR_MODES.map(m => (
              <option key={m.id} value={m.id} className="bg-slate-900 text-white">
                {m.label}
              </option>
            ))}
          </select>

          {/* 3D 左右眼互换 (Swap Eyes) */}
          {['180_3d_sbs', '360_3d_sbs', '360_3d_tb'].includes(vrMode) && (
            <button
              onClick={() => {
                const next = !swapEyes;
                setSwapEyes(next);
                setupGeometry(vrMode, next);
              }}
              className={`px-2 py-0.5 rounded-lg border text-[10px] sm:text-[11px] font-bold transition ${
                swapEyes
                  ? 'bg-amber-500/40 border-amber-400 text-amber-300 shadow-sm'
                  : 'bg-black/80 hover:bg-black border-white/20 text-gray-300 hover:text-white'
              }`}
              title={swapEyes ? '已切换为右眼主视角 (Swap Eyes)' : '点击切换左右眼主视角 (解决 3D 交叉眼倒置)'}
            >
              <span>{swapEyes ? '👀 互换' : '左右眼'}</span>
            </button>
          )}


          {/* Exit VR */}
          <button
            onClick={onClose}
            className="p-1 rounded-lg bg-red-950/90 hover:bg-red-900 border border-red-500/50 text-red-200 transition"
            title="退出 VR"
          >
            <X size={13} />
          </button>
        </div>
      </div>

      {/* WebGL Canvas */}
      <div
        ref={containerRef}
        onMouseDown={handlePointerDown}
        onMouseMove={handlePointerMove}
        onMouseUp={handlePointerUp}
        onTouchStart={handlePointerDown}
        onTouchMove={handlePointerMove}
        onTouchEnd={handlePointerUp}
        onWheel={handleWheel}
        className="w-full h-full cursor-grab active:cursor-grabbing bg-black touch-none"
      />
    </div>
  );
}
