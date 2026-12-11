import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";

interface DialogOverlayProps {
  onClose?: () => void;
  closeDisabled?: boolean;
  backdropClassName?: string;
  zIndexClassName?: string;
  children: ReactNode;
}

interface ViewportMetrics {
  top: number;
  height: number;
  keyboardOpen: boolean;
}

function readViewportMetrics(): ViewportMetrics | null {
  if (typeof window === "undefined") return null;
  const vv = window.visualViewport;
  const layoutHeight = window.innerHeight || document.documentElement.clientHeight;
  if (!vv) {
    return {
      top: 0,
      height: layoutHeight,
      keyboardOpen: false
    };
  }
  return {
    top: vv.offsetTop,
    height: vv.height,
    keyboardOpen: layoutHeight - vv.height > 110
  };
}

/**
 * 统一弹窗蒙层与移动端可视区定位容器：
 * 1. 摒弃无手势沉底贴边，移动端与桌面端统一采用四周留白的全圆角悬浮卡片；
 * 2. 未弹软键盘时在移动端处于 38% / 62% 视觉黄金偏上位置，缩短顶部按钮触发后的视线跨度；
 * 3. 软键盘弹起时跟随 visualViewport 实时收缩并居中于键盘上方可见区，防止 iOS Safari 软键盘遮挡输入框与确认按钮。
 */
export function DialogOverlay({
  onClose,
  closeDisabled = false,
  backdropClassName = "bg-black/50 backdrop-blur-[1px]",
  zIndexClassName = "z-50",
  children
}: DialogOverlayProps) {
  const [metrics, setMetrics] = useState<ViewportMetrics | null>(() => readViewportMetrics());
  const pointerDownOutsideRef = useRef(false);

  useEffect(() => {
    const update = () => {
      setMetrics(readViewportMetrics());
    };
    update();

    const vv = window.visualViewport;
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    window.addEventListener("resize", update);

    return () => {
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, []);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  useEffect(() => {
    if (!onClose) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing && !closeDisabled) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, closeDisabled]);

  const frameStyle: CSSProperties = metrics
    ? ({
        top: `${metrics.top}px`,
        height: `${metrics.height}px`,
        "--dialog-max-h": `${Math.max(180, metrics.height - 32)}px`
      } as CSSProperties)
    : ({
        top: 0,
        height: "100dvh",
        "--dialog-max-h": "calc(100dvh - 2rem)"
      } as CSSProperties);

  const keyboardOpen = metrics?.keyboardOpen ?? false;

  return (
    <div className={`fixed inset-0 ${zIndexClassName} ${backdropClassName}`}>
      <div
        style={frameStyle}
        className="absolute inset-x-0 flex flex-col items-center px-4 py-4"
        onPointerDown={(e) => {
          pointerDownOutsideRef.current = e.target === e.currentTarget;
        }}
        onClick={(e) => {
          if (pointerDownOutsideRef.current && e.target === e.currentTarget && !closeDisabled) {
            onClose?.();
          }
          pointerDownOutsideRef.current = false;
        }}
      >
        <div
          aria-hidden="true"
          className={
            keyboardOpen
              ? "pointer-events-none w-full flex-1"
              : "pointer-events-none w-full flex-[0.68] sm:flex-1"
          }
        />
        {children}
        <div
          aria-hidden="true"
          className={
            keyboardOpen
              ? "pointer-events-none w-full flex-1"
              : "pointer-events-none w-full flex-[1.32] sm:flex-1"
          }
        />
      </div>
    </div>
  );
}
