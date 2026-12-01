import { useEffect, useRef } from "react";

interface DustPoint {
  x: number;
  y: number;
  z: number;
  r: number;
  vx: number;
  vy: number;
  phase: number;
  tone: 0 | 1 | 2;
}

const POINT_COUNT = 128;

function isDarkTheme() {
  return document.documentElement.classList.contains("dark");
}

/**
 * 极克制的背景微粒画布：仅保留少量低速漂移的细微光点与柔和鼠标视差，
 * 无星系精灵、无拖尾星轨，实时响应 html.dark 亮暗主题切换。
 */
export function DeepFieldCanvas() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let dark = isDarkTheme();
    let W = window.innerWidth;
    let H = window.innerHeight;
    let DPR = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      W = window.innerWidth;
      H = window.innerHeight;
      DPR = Math.min(window.devicePixelRatio || 1, 2);
      cv.width = W * DPR;
      cv.height = H * DPR;
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    };
    resize();

    const points: DustPoint[] = Array.from({ length: POINT_COUNT }, () => {
      const z = 0.25 + Math.random() * 0.75;
      const pick = Math.random();
      return {
        x: Math.random(),
        y: Math.random(),
        z,
        r: 0.65 + z * 1.15,
        vx: (Math.random() - 0.5) * 0.000045 * z,
        vy: -(0.00002 + Math.random() * 0.00004) * z,
        phase: Math.random() * Math.PI * 2,
        tone: pick < 0.14 ? 1 : pick < 0.28 ? 2 : 0,
      };
    });

    let mx = 0;
    let my = 0;
    let tmx = 0;
    let tmy = 0;
    let rafId = 0;

    const onPointerMove = (e: PointerEvent) => {
      tmx = e.clientX / Math.max(W, 1) - 0.5;
      tmy = e.clientY / Math.max(H, 1) - 0.5;
    };

    const draw = (timeSec: number, animate: boolean) => {
      ctx.clearRect(0, 0, W, H);

      const darkPalette = ["236, 239, 255", "255, 184, 118", "126, 178, 255"];
      const lightPalette = ["24, 30, 48", "176, 94, 24", "38, 92, 176"];
      const palette = dark ? darkPalette : lightPalette;
      const scrollShift = (window.scrollY * 0.04) / Math.max(H, 1);

      for (const p of points) {
        if (animate) {
          p.x = (p.x + p.vx + 1) % 1;
          p.y = (p.y + p.vy + 1) % 1;
        }

        const parallaxX = -mx * 26 * p.z;
        const parallaxY = -my * 22 * p.z;
        const wrappedY = ((p.y - scrollShift * p.z) % 1 + 1) % 1;
        const px = p.x * W + parallaxX;
        const py = wrappedY * H + parallaxY;

        const twinkle = animate ? 0.72 + 0.28 * Math.sin(timeSec * 0.8 + p.phase) : 0.85;
        const baseAlpha = dark ? 0.16 + p.z * 0.44 : 0.1 + p.z * 0.26;
        ctx.fillStyle = `rgba(${palette[p.tone]}, ${(baseAlpha * twinkle).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(px, py, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    const observer = new MutationObserver(() => {
      const nextDark = isDarkTheme();
      if (nextDark !== dark) {
        dark = nextDark;
        if (reducedMotion) draw(0, false);
      }
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", onPointerMove, { passive: true });

    if (reducedMotion) {
      draw(0, false);
      const onScroll = () => draw(0, false);
      window.addEventListener("scroll", onScroll, { passive: true });
      return () => {
        observer.disconnect();
        window.removeEventListener("resize", resize);
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("scroll", onScroll);
      };
    }

    const frame = (now: number) => {
      mx += (tmx - mx) * 0.045;
      my += (tmy - my) * 0.045;
      draw(now * 0.001, true);
      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);

    return () => {
      window.cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onPointerMove);
    };
  }, []);

  return <canvas ref={canvasRef} className="lp-sky" aria-hidden="true" />;
}
