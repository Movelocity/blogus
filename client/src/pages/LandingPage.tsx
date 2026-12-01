import { type CSSProperties } from "react";
import { Footer } from "../components/Footer";
import { Navigation } from "../components/Navigation";
import { DeepFieldCanvas } from "../features/landing/DeepFieldCanvas";
import { RoutePortals } from "../features/landing/RoutePortals";
import { SignalTypewriter } from "../features/landing/SignalTypewriter";
import { TideEditorial } from "../features/landing/TideEditorial";
import "./landing.css";

const HERO_TITLE = "DEEP FIELD";

export function LandingPage() {
  return (
    <div className="lp">
      <DeepFieldCanvas />
      <div className="lp-ambient" aria-hidden="true" />

      <Navigation variant="landing" />

      <main className="lp-main">
        {/* 01 · DEEP FIELD 大标题 + 无背景打字机自然融合 */}
        <section className="lp-hero" aria-label="Deep Field">
          <div className="lp-df-kicker">A LOVE LETTER TO 100 HOURS OF DARKNESS</div>
          <h1 className="lp-df-title" aria-label={HERO_TITLE}>
            {[...HERO_TITLE].map((ch, idx) =>
              ch === " " ? (
                <span key={idx} className="lp-df-gap" aria-hidden="true">
                  {" "}
                </span>
              ) : (
                <span
                  key={idx}
                  className="lp-df-char"
                  style={{ "--char-delay": `${(0.08 * idx + 0.18).toFixed(2)}s` } as CSSProperties}
                >
                  {ch}
                </span>
              ),
            )}
          </h1>

          <SignalTypewriter />

          <div className="lp-df-scroll" aria-hidden="true">
            SCROLL
          </div>
        </section>

        {/* 02 · 纵横对照排版（承接 02-tide 版式，内容与深场统一） */}
        <TideEditorial />

        {/* 03 · 全宽三列路由与径向背光（承接 index.html 交互） */}
        <RoutePortals />
      </main>

      <div className="lp-footer-shell">
        <Footer variant="landing" />
      </div>
    </div>
  );
}
