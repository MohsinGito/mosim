import { useEffect, useRef, useState } from "react";
import {
  AmbientLight,
  type AnimationAction,
  type AnimationClip,
  AnimationMixer,
  Box3,
  Clock,
  Color,
  DirectionalLight,
  GridHelper,
  HemisphereLight,
  LoopOnce,
  LoopRepeat,
  type Object3D,
  PerspectiveCamera,
  Scene,
  Vector3,
  WebGLRenderer,
} from "three";
import { cn } from "@/lib/utils";

export type LightPreset = "studio" | "warm" | "night";

const FORWARD: Record<string, number> = {
  "+z": 0,
  "-z": Math.PI,
  "+x": -Math.PI / 2,
  "-x": Math.PI / 2,
};

function lights(scene: Scene, preset: LightPreset): Object3D[] {
  const out: Object3D[] = [];
  const add = (o: Object3D) => {
    scene.add(o);
    out.push(o);
  };
  if (preset === "night") {
    add(new AmbientLight(0x6070a0, 0.6));
    const moon = new DirectionalLight(0x9fb4ff, 1.2);
    moon.position.set(-3, 5, 2);
    add(moon);
  } else if (preset === "warm") {
    add(new HemisphereLight(0xfff0dc, 0x3a2418, 1.1));
    const sun = new DirectionalLight(0xffb070, 2.2);
    sun.position.set(3, 4, 3);
    add(sun);
  } else {
    add(new HemisphereLight(0xffffff, 0x444444, 1.4));
    const key = new DirectionalLight(0xffffff, 2);
    key.position.set(3, 5, 4);
    add(key);
  }
  return out;
}

/**
 * A glTF model viewer for 3D characters: orbit, lights preset, ground, the file's clips, and a
 * cross-faded play preview. Reports the clips it finds and the playhead.
 */
export function Viewer3D({
  url,
  clip,
  playing = true,
  speed = 1,
  loop = true,
  scale = 1,
  forward = "+z",
  preset = "studio",
  ground = true,
  mini = false,
  background,
  onClips,
  onTime,
  onError,
  className,
}: {
  url: string;
  /** The file's clip name to play. */
  clip?: string | undefined;
  playing?: boolean;
  speed?: number;
  loop?: boolean;
  scale?: number;
  forward?: string;
  preset?: LightPreset;
  ground?: boolean;
  /** Card preview: slow turntable, no controls. */
  mini?: boolean;
  background?: string;
  onClips?: (names: string[], durations: number[]) => void;
  onTime?: (t: number) => void;
  onError?: (message: string) => void;
  className?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const state = useRef<{
    scene: Scene;
    model?: Object3D;
    mixer?: AnimationMixer;
    clips: AnimationClip[];
    action?: AnimationAction | undefined;
    lights: Object3D[];
    grid: GridHelper;
    playing: boolean;
    speed: number;
  } | null>(null);
  const [ready, setReady] = useState(0);
  const [noGl, setNoGl] = useState(false);
  const cb = useRef({ onClips, onTime, onError });
  cb.current = { onClips, onTime, onError };

  // Renderer, camera, controls, loop: once per URL. Other props apply in the effects below.
  // biome-ignore lint/correctness/useExhaustiveDependencies: rebuilt per model only
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let disposed = false;
    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setNoGl(true);
      cb.current.onError?.("WebGL isn't available here, so the 3D preview can't draw.");
      return;
    }
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    el.appendChild(renderer.domElement);
    renderer.domElement.style.display = "block";
    const scene = new Scene();
    const camera = new PerspectiveCamera(40, 1, 0.01, 1000);
    camera.position.set(2.5, 2, 3.5);
    const grid = new GridHelper(10, 20, 0x666666, 0x333333);
    scene.add(grid);
    const s: NonNullable<typeof state.current> = {
      scene,
      clips: [],
      lights: lights(scene, preset),
      grid,
      playing,
      speed,
    };
    state.current = s;
    const target = new Vector3(0, 0.5, 0);
    let controls: {
      update: () => void;
      target: Vector3;
      dispose: () => void;
      autoRotate: boolean;
    } | null = null;
    if (!mini) {
      void import("three/examples/jsm/controls/OrbitControls.js").then(({ OrbitControls }) => {
        if (disposed) return;
        const c = new OrbitControls(camera, renderer.domElement);
        c.enableDamping = true;
        c.target.copy(target);
        controls = c;
      });
    }
    const resize = () => {
      const w = el.clientWidth || 1;
      const h = el.clientHeight || 1;
      renderer.setSize(w, h, false);
      renderer.domElement.style.width = "100%";
      renderer.domElement.style.height = "100%";
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();

    void import("three/examples/jsm/loaders/GLTFLoader.js").then(({ GLTFLoader }) =>
      new GLTFLoader().loadAsync(url).then(
        (gltf) => {
          if (disposed) return;
          s.model = gltf.scene;
          s.clips = gltf.animations;
          s.mixer = new AnimationMixer(gltf.scene);
          scene.add(gltf.scene);
          // Frame the model.
          const box = new Box3().setFromObject(gltf.scene);
          const size = box.getSize(new Vector3()).length() || 1;
          box.getCenter(target);
          camera.position.copy(target).add(new Vector3(0.7, 0.5, 1).multiplyScalar(size * 2.1));
          camera.lookAt(target);
          controls?.target.copy(target);
          cb.current.onClips?.(
            gltf.animations.map((a) => a.name),
            gltf.animations.map((a) => a.duration),
          );
          setReady((n) => n + 1);
        },
        (err: unknown) => cb.current.onError?.(err instanceof Error ? err.message : String(err)),
      ),
    );

    const clock = new Clock();
    let raf = 0;
    let angle = 0;
    const frame = () => {
      const dt = clock.getDelta();
      if (s.playing) s.mixer?.update(dt);
      if (s.action) cb.current.onTime?.(s.action.time);
      if (mini && s.model) {
        angle += dt * 0.5;
        const d = camera.position.distanceTo(target);
        camera.position.set(
          target.x + Math.sin(angle) * d,
          camera.position.y,
          target.z + Math.cos(angle) * d,
        );
        camera.lookAt(target);
      }
      controls?.update();
      renderer.render(scene, camera);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    // Drawing stops while the preview isn't on screen (another tab, scrolled away), and picks
    // up where it was when it is back.
    const seen = new IntersectionObserver(([e]) => {
      cancelAnimationFrame(raf);
      if (e?.isIntersecting ?? true) {
        clock.getDelta();
        raf = requestAnimationFrame(frame);
      }
    });
    seen.observe(el);
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      seen.disconnect();
      ro.disconnect();
      controls?.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
      state.current = null;
    };
  }, [url, mini]);

  // Lights, ground, background.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `ready` re-applies once the model loads
  useEffect(() => {
    const s = state.current;
    if (!s) return;
    for (const l of s.lights) s.scene.remove(l);
    s.lights = lights(s.scene, preset);
    s.grid.visible = ground;
    s.scene.background = background ? new Color(background) : null;
  }, [preset, ground, background, ready]);

  // Scale and forward-axis fix.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `ready` re-applies once the model loads
  useEffect(() => {
    const m = state.current?.model;
    if (!m) return;
    m.scale.setScalar(scale);
    m.rotation.y = FORWARD[forward] ?? 0;
  }, [scale, forward, ready]);

  // Clip: cross-fade from the current one (the blend preview).
  // biome-ignore lint/correctness/useExhaustiveDependencies: `ready` re-applies once the model loads
  useEffect(() => {
    const s = state.current;
    if (!s?.mixer) return;
    const anim = s.clips.find((a) => a.name === clip) ?? (clip ? undefined : s.clips[0]);
    if (!anim) {
      s.action?.fadeOut(0.2);
      s.action = undefined;
      return;
    }
    const next = s.mixer.clipAction(anim);
    next.reset();
    next.setLoop(loop ? LoopRepeat : LoopOnce, Number.POSITIVE_INFINITY);
    next.clampWhenFinished = true;
    next.timeScale = speed;
    if (s.action && s.action !== next) next.crossFadeFrom(s.action, 0.3, false);
    next.play();
    s.action = next;
  }, [clip, loop, ready]);

  useEffect(() => {
    const s = state.current;
    if (!s) return;
    s.playing = playing;
    s.speed = speed;
    if (s.action) s.action.timeScale = speed;
  }, [playing, speed]);

  return (
    <div ref={host} className={cn("relative min-h-0 overflow-hidden", className)}>
      {noGl ? (
        <p className="absolute inset-0 grid place-items-center p-3 text-center text-xs text-faint">
          No WebGL: 3D preview off
        </p>
      ) : null}
    </div>
  );
}
