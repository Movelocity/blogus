import { useCallback, useEffect, useState } from "react";

interface TypeLine {
  text: string;
  tone: "cmd" | "ok" | "dim";
}

const LINES: readonly TypeLine[] = [
  { text: "> focus --field hdf-n --exposure 100h", tone: "cmd" },
  { text: "  [ OK ] 342 exposures stacked · aperture calm", tone: "ok" },
  { text: "  [ OK ] 3,000+ distant points resolved", tone: "ok" },
  { text: "  light arrives slowly — scroll to enter", tone: "dim" },
];

/**
 * 提炼自 03-signal.html 的无背景打字机效果：
 * 去除 Wow! 主题、边框与 CRT 面板，直接融入 DEEP FIELD 首屏排版中。
 */
export function SignalTypewriter() {
  const [runKey, setRunKey] = useState(0);
  const [completed, setCompleted] = useState<TypeLine[]>([]);
  const [typing, setTyping] = useState<TypeLine | null>(null);
  const [finished, setFinished] = useState(false);

  useEffect(() => {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      setCompleted([...LINES]);
      setTyping(null);
      setFinished(true);
      return;
    }

    setCompleted([]);
    setTyping(null);
    setFinished(false);

    let timer = 0;
    let lineIdx = 0;
    let charIdx = 0;
    const done: TypeLine[] = [];

    const tick = () => {
      if (lineIdx >= LINES.length) {
        setTyping(null);
        setFinished(true);
        return;
      }

      const line = LINES[lineIdx];
      charIdx += 1;
      setTyping({ text: line.text.slice(0, charIdx), tone: line.tone });

      if (charIdx >= line.text.length) {
        done.push(line);
        setCompleted([...done]);
        setTyping(null);
        lineIdx += 1;
        charIdx = 0;
        timer = window.setTimeout(tick, line.tone === "cmd" ? 320 : 140);
      } else {
        timer = window.setTimeout(tick, line.tone === "cmd" ? 28 : 10);
      }
    };

    // 在 DEEP FIELD 大标题逐字浮现后自然接续打字
    timer = window.setTimeout(tick, runKey === 0 ? 1050 : 120);

    return () => {
      window.clearTimeout(timer);
    };
  }, [runKey]);

  const handleReplay = useCallback(() => {
    setRunKey((k) => k + 1);
  }, []);

  return (
    <div className="lp-type" aria-live="polite">
      <div className="lp-type-lines">
        {completed.map((line, idx) => (
          <div key={idx} className={`lp-type-line lp-type-line--${line.tone}`}>
            {line.text}
            {finished && idx === completed.length - 1 ? (
              <>
                <span className="lp-type-cursor" aria-hidden="true" />
                <button
                  type="button"
                  className="lp-type-replay"
                  onClick={handleReplay}
                  title="重播打字机"
                  aria-label="重播打字机"
                >
                  ↻
                </button>
              </>
            ) : null}
          </div>
        ))}
        {typing ? (
          <div className={`lp-type-line lp-type-line--${typing.tone}`}>
            {typing.text}
            <span className="lp-type-cursor" aria-hidden="true" />
          </div>
        ) : completed.length === 0 ? (
          <div className="lp-type-line">
            <span className="lp-type-cursor" aria-hidden="true" />
          </div>
        ) : null}
      </div>
    </div>
  );
}
