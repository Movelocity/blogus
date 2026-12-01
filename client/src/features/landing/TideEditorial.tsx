import { useEffect, useRef, useState } from "react";

/**
 * 参考 02-tide.html 的 `I · WHY THE SEA BREATHES` 纵横对照排版：
 * 左侧竖排宋体四行逐列浮现，右侧宽字距无衬线眉题配三段散文，
 * 内容与 DEEP FIELD 保持同一叙事世界，自然衔接而不割裂。
 */
export function TideEditorial() {
  const sectionRef = useRef<HTMLElement | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = sectionRef.current;
    if (!el) return;

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setVisible(true);
      return;
    }

    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setVisible(true);
            io.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.22 },
    );

    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <section
      ref={sectionRef}
      className={`lp-tide-section${visible ? " is-in" : ""}`}
      aria-labelledby="lp-tide-heading"
    >
      <div className="lp-tide-poem">
        <div className="lp-tide-vert" aria-label="凝视一片空无一物的黑夜，三千星系浮现">
          <span>凝视一片</span>
          <span>空无一物的</span>
          <span>
            <em>黑夜</em>
          </span>
          <span>三千星系浮现</span>
        </div>

        <div className="lp-tide-prose">
          <span id="lp-tide-heading" className="lp-tide-label">
            I · WHY THE DARKNESS SPEAKS
          </span>
          <p>
            大熊座北斗柄旁有一块极小的暗区，大小只相当于一百米外的一颗网球。肉眼望去空无一物，连业余望远镜也找不到一颗星。
          </p>
          <p>
            1995 年底，连续十天、三百四十二次曝光之后，黑暗里浮现出三千多个光点。它们几乎全都是星系——旋涡的、椭圆的、彼此牵引碰撞的。
          </p>
          <p>
            最遥远的一束光出发时，地球尚未诞生。夜空从来不是空的，只是抵达需要时间。
          </p>
        </div>
      </div>
    </section>
  );
}
