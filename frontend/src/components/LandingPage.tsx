import { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowRight,
  CheckCircle2,
  KeyRound,
  PlayCircle,
  Scale,
  Sparkles,
  XCircle,
} from "lucide-react";
import type { Translations } from "../i18n/en";
import type { Capabilities, Language, Role } from "../types";
import { AmbientHorizonSvg } from "./AmbientHorizonSvg";

interface LandingPageProps {
  language: Language;
  t: Translations;
  capabilities: Capabilities | null;
  activeSession?: { code: string; role: Role } | null;
  onResumeActiveSession?: () => void;
  onLanguageChange: (lang: Language) => void;
  onStartNew: () => void;
  onJoinExisting: () => void;
  onLaunchDemo: (
    scenario: "balanced_mix" | "all_match" | "disagreement",
    workerLang: Language,
    employerLang: Language,
  ) => Promise<void>;
}

interface JourneyGeometry {
  width: number;
  height: number;
  pathD: string;
  milestoneY: number[];
  milestoneX: number[];
  isMobile: boolean;
}

export function LandingPage({
  language,
  t,
  capabilities,
  activeSession,
  onResumeActiveSession,
  onLanguageChange,
  onStartNew,
  onJoinExisting,
  onLaunchDemo,
}: LandingPageProps) {
  const [showDemoModal, setShowDemoModal] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);
  const [activeTermIdx, setActiveTermIdx] = useState(0);
  const [activeScenarioIdx, setActiveScenarioIdx] = useState(0);
  const [showStickyNav, setShowStickyNav] = useState(false);

  const [riverProgress, setRiverProgress] = useState(0.18);
  const [activeStepIdx, setActiveStepIdx] = useState(0);
  const [dotCoord, setDotCoord] = useState<{ x: number; y: number }>({ x: 80, y: 120 });
  const [pathMetrics, setPathMetrics] = useState<{ totalLength: number }>({ totalLength: 1600 });
  const [geom, setGeom] = useState<JourneyGeometry>({
    width: 240,
    height: 1560,
    pathD: "M 110 80 C 165 290, 65 460, 120 680 C 175 900, 65 1090, 118 1460",
    milestoneY: [140, 540, 940, 1340],
    milestoneX: [110, 96, 136, 110],
    isMobile: false,
  });

  const journeyWrapRef = useRef<HTMLDivElement | null>(null);
  const stepRefs = useRef<Array<HTMLElement | null>>([]);
  const svgPathRef = useRef<SVGPathElement | null>(null);

  // Measure actual step positions so the living scroll ribbon spans every storytelling card symmetrically
  useEffect(() => {
    const computeGeometry = () => {
      const wrap = journeyWrapRef.current;
      if (!wrap) return;
      const isMobile = window.innerWidth <= 768;
      const w = isMobile ? 64 : window.innerWidth <= 980 ? 130 : 240;
      const wrapRect = wrap.getBoundingClientRect();
      const h = Math.max(880, Math.round(wrapRect.height || wrap.scrollHeight || 1560));

      const rawY = stepRefs.current.map((el, idx) => {
        if (!el) return Math.round(((idx + 0.5) / 4) * h);
        const r = el.getBoundingClientRect();
        return Math.max(56, Math.min(h - 60, Math.round(r.top - wrapRect.top + r.height * 0.34)));
      });

      const cxBase = isMobile ? 32 : Math.round(w * 0.48);
      const amp = isMobile ? 11 : Math.round(w * 0.22);
      const pts = rawY.map((y, idx) => ({
        x: idx % 2 === 0 ? cxBase - amp * 0.6 : cxBase + amp * 0.7,
        y,
      }));

      const topY = Math.max(38, pts[0].y - 80);
      const botY = Math.min(h - 36, pts[pts.length - 1].y + 110);
      const allPts = [{ x: cxBase, y: topY }, ...pts, { x: cxBase, y: botY }];

      let d = `M ${allPts[0].x} ${allPts[0].y}`;
      for (let i = 0; i < allPts.length - 1; i += 1) {
        const p0 = allPts[i];
        const p1 = allPts[i + 1];
        const midY = Math.round((p0.y + p1.y) / 2);
        d += ` C ${p0.x} ${midY}, ${p1.x} ${midY}, ${p1.x} ${p1.y}`;
      }

      setGeom({
        width: w,
        height: h,
        pathD: d,
        milestoneY: pts.map((p) => p.y),
        milestoneX: pts.map((p) => p.x),
        isMobile,
      });
    };

    computeGeometry();
    const ro =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(computeGeometry) : null;
    if (ro && journeyWrapRef.current) {
      ro.observe(journeyWrapRef.current);
    }
    window.addEventListener("resize", computeGeometry);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", computeGeometry);
    };
  }, [language]);

  // Recalculate SVG totalLength & scroll beacon position cleanly
  useEffect(() => {
    const updateScrollMotion = () => {
      setShowStickyNav(window.scrollY > 440);
      const vh = window.innerHeight || 800;

      document.querySelectorAll<HTMLElement>("[data-reveal]:not(.is-visible)").forEach((el) => {
        if (el.getBoundingClientRect().top <= vh + 180) {
          el.classList.add("is-visible");
        }
      });

      const wrap = journeyWrapRef.current;
      const pathEl = svgPathRef.current;
      if (!wrap) return;

      const rect = wrap.getBoundingClientRect();
      const startTop = vh * 0.52;
      const travel = Math.max(1, rect.height - vh * 0.25);
      const progressed = startTop - rect.top;
      const clamped = Math.max(0.06, Math.min(1, progressed / travel));

      const prefersReduced =
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
      const effectiveProgress = prefersReduced ? 1 : clamped;
      setRiverProgress(effectiveProgress);

      // Find nearest active step milestone
      const midScreen = vh * 0.48;
      let nearest = 0;
      let bestDist = Infinity;
      stepRefs.current.forEach((el, idx) => {
        if (!el) return;
        const r = el.getBoundingClientRect();
        const dist = Math.abs(r.top + r.height * 0.35 - midScreen);
        if (dist < bestDist) {
          bestDist = dist;
          nearest = idx;
        }
      });
      setActiveStepIdx(nearest);

      if (pathEl && typeof pathEl.getTotalLength === "function") {
        try {
          const totalLen = Math.max(1, pathEl.getTotalLength());
          setPathMetrics({ totalLength: totalLen });
          if (typeof pathEl.getPointAtLength === "function") {
            const pt = pathEl.getPointAtLength(totalLen * effectiveProgress);
            if (Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
              setDotCoord({ x: pt.x, y: pt.y });
            }
          }
        } catch {
          // jsdom SVG fallback
        }
      }
    };

    updateScrollMotion();
    window.addEventListener("scroll", updateScrollMotion, { passive: true });
    return () => window.removeEventListener("scroll", updateScrollMotion);
  }, [geom]);

  useEffect(() => {
    const targets = document.querySelectorAll<HTMLElement>("[data-reveal]");
    if (targets.length === 0) return;

    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;

    if (prefersReduced || typeof IntersectionObserver === "undefined") {
      targets.forEach((el) => el.classList.add("is-visible"));
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.01, rootMargin: "140px 0px 140px 0px" },
    );

    targets.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [language]);

  const handleDemo = async (scenario: "balanced_mix" | "all_match" | "disagreement") => {
    setDemoLoading(true);
    try {
      await onLaunchDemo(scenario, "hi", "en");
      setShowDemoModal(false);
    } finally {
      setDemoLoading(false);
    }
  };

  const activeTermCard = t.sevenTermCards[activeTermIdx] || t.sevenTermCards[0];
  const activeScenario = t.scenarioItems[activeScenarioIdx] || t.scenarioItems[0];
  const strokeDashoffset = Math.max(0, pathMetrics.totalLength * (1 - riverProgress));
  const strokeW = geom.isMobile ? 20 : 38;
  const beaconCoreR = geom.isMobile ? 12 : 21;
  const beaconHaloR = geom.isMobile ? 20 : 34;

  const stepSpecimenPreviews = [
    language === "hi" ? "अलग टोकन · निजी आवाज़" : "Isolated tokens · Private audio",
    language === "hi" ? "₹10,000 → 'हाँ, सही है'" : "₹10,000 → 'Yes, confirmed'",
    language === "hi" ? "निष्पक्ष आमने-सामने तुलना" : "Neutral side-by-side comparison",
    language === "hi" ? "दोनों की सहमति से रिकॉर्ड" : "Mutually confirmed record",
  ];

  return (
    <div className="z-landing">
      {/* Frosted sticky bar when scrolling past hero */}
      <div className={`z-sticky-bar ${showStickyNav ? "visible" : ""}`} aria-hidden={!showStickyNav}>
        <div className="z-sticky-inner">
          <div className="z-brand-light">
            <span className="brand-dot" aria-hidden="true" />
            <span>
              {t.brand}
              <span className="z-punct">.</span>
            </span>
          </div>
          <span className="z-sticky-tagline">{t.stickyTagline}</span>
          <div className="z-sticky-actions">
            {activeSession && onResumeActiveSession ? (
              <button type="button" className="btn btn-saffron btn-pill-sm" onClick={onResumeActiveSession}>
                {t.resumeActiveBtn} #{activeSession.code}
              </button>
            ) : (
              <button type="button" className="btn btn-saffron btn-pill-sm" onClick={onStartNew}>
                {t.startNew}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Serene Architectural Slate-Dusk Atmospheric Hero */}
      <header className="z-hero">
        <AmbientHorizonSvg />

        <div className="z-hero-container">
          <nav className="z-hero-nav">
            <div className="z-brand-light">
              <span className="brand-dot" aria-hidden="true" />
              <span>{t.brand}</span>
            </div>

            <div className="inline-actions">
              {activeSession && onResumeActiveSession && (
                <button
                  type="button"
                  className="z-resume-pill"
                  onClick={onResumeActiveSession}
                >
                  <Sparkles size={14} aria-hidden="true" />
                  <span>
                    {t.resumeActiveBtn} #{activeSession.code}
                  </span>
                </button>
              )}

              <div className="lang-toggle lang-toggle-dark" role="group" aria-label={t.chooseLanguage}>
                <button
                  type="button"
                  className={`lang-pill ${language === "en" ? "active" : ""}`}
                  onClick={() => onLanguageChange("en")}
                >
                  English
                </button>
                <button
                  type="button"
                  className={`lang-pill ${language === "hi" ? "active" : ""}`}
                  onClick={() => onLanguageChange("hi")}
                >
                  हिन्दी
                </button>
              </div>
            </div>
          </nav>

          <div className="z-hero-body">
            {activeSession && onResumeActiveSession && (
              <div className="z-active-session-banner" role="region" aria-label={t.resumeActiveTitle}>
                <span>
                  {t.resumeActiveTitle}: <strong className="z-mono">#{activeSession.code}</strong> (
                  {activeSession.role === "worker" ? t.roleWorker : t.roleEmployer})
                </span>
                <button
                  type="button"
                  className="btn btn-saffron btn-pill-sm"
                  onClick={onResumeActiveSession}
                >
                  {t.resumeActiveBtn}
                </button>
              </div>
            )}

            <div className="z-hero-wordmark-giant" aria-hidden="true">
              {language === "hi" ? "ज़ुबान" : "Zubaan"}
              <span className="z-punct">.</span>
            </div>
            <h1 className="z-hero-title">{t.tagline}</h1>
            <p className="z-hero-subtitle">{t.subtitle}</p>

            <div className="z-hero-actions">
              <button type="button" className="btn btn-saffron btn-pill-lg" onClick={onStartNew}>
                <span>{t.startNew}</span>
                <ArrowRight size={19} aria-hidden="true" />
              </button>
              <button type="button" className="btn btn-glass btn-pill-lg" onClick={onJoinExisting}>
                <KeyRound size={19} aria-hidden="true" />
                <span>{t.joinExisting}</span>
              </button>
            </div>

            <div className="z-hero-whisper">
              <button type="button" className="btn-link-light" onClick={() => setShowDemoModal(true)}>
                <PlayCircle size={16} aria-hidden="true" />
                <span>{t.tryDemo}</span>
              </button>
              <span className="z-whisper-sep" aria-hidden="true">·</span>
              <span className="z-privacy-hero">{t.privacyStrip}</span>
            </div>
          </div>

          <button
            type="button"
            className="z-hero-scroll-cue"
            onClick={() => document.getElementById("z-intro-story")?.scrollIntoView({ behavior: "smooth" })}
          >
            <span>{t.heroScrollCue}</span>
            <ArrowDown size={14} aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* Deep Horizon Editorial Statement Band */}
      <section id="z-intro-story" className="z-intro-deep" data-reveal>
        <div className="z-container">
          <h2 className="z-intro-display">
            {t.storyProblemHeading}
            <span className="z-punct">.</span>
          </h2>
          <p className="z-intro-lead">{t.storyProblemLead}</p>
        </div>
      </section>

      {/* Warm Cream Paper Sheet (#F4EFE4) */}
      <main className="z-paper-sheet">
        {/* Scroll-Driven Full-Span Living Ribbon Storytelling (Marble-Caliber) */}
        <section className="z-section z-journey-section">
          <div className="z-container">
            <div className="z-section-intro" data-reveal>
              <h2 className="z-display-heading-lg">{t.howItWorksTitle}</h2>
              <p className="z-body-muted">{t.howItWorksLead}</p>
            </div>

            <div className="z-journey-wrap" ref={journeyWrapRef}>
              <svg
                className="z-journey-rail"
                viewBox={`0 0 ${geom.width} ${geom.height}`}
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                {/* Soft vermilion track spanning full section */}
                <path
                  d={geom.pathD}
                  fill="none"
                  stroke="rgba(217, 78, 40, 0.14)"
                  strokeWidth={strokeW}
                  strokeLinecap="round"
                />
                {/* Living filled ribbon driven smoothly by scroll */}
                <path
                  ref={svgPathRef}
                  d={geom.pathD}
                  fill="none"
                  stroke="#D94E28"
                  strokeWidth={strokeW}
                  strokeLinecap="round"
                  strokeDasharray={pathMetrics.totalLength}
                  strokeDashoffset={strokeDashoffset}
                />
                {/* Milestone markers beside each chapter */}
                {geom.milestoneY.map((cy, idx) => {
                  const cx = geom.milestoneX[idx] ?? geom.width / 2;
                  const reached = idx <= activeStepIdx;
                  return (
                    <circle
                      key={idx}
                      cx={cx}
                      cy={cy}
                      r={geom.isMobile ? 5 : 8}
                      fill={reached ? "#FFFFFF" : "rgba(255,255,255,0.65)"}
                      stroke={reached ? "#D94E28" : "rgba(217,78,40,0.35)"}
                      strokeWidth={geom.isMobile ? 2.5 : 3.5}
                    />
                  );
                })}
                {/* Prominent sliding beacon node (Marble halo + crisp core) */}
                <g transform={`translate(${dotCoord.x}, ${dotCoord.y})`}>
                  <circle r={beaconHaloR} fill="rgba(217, 78, 40, 0.18)" />
                  <circle
                    r={beaconCoreR}
                    fill="#FFFFFF"
                    stroke="#D94E28"
                    strokeWidth={geom.isMobile ? 3.5 : 5}
                  />
                </g>
              </svg>

              <div className="z-journey-steps">
                {t.howStepTitles.map((title, idx) => (
                  <article
                    key={idx}
                    ref={(el) => {
                      stepRefs.current[idx] = el;
                    }}
                    className={`z-journey-step ${activeStepIdx === idx ? "is-active" : ""}`}
                    data-reveal
                  >
                    <div className="z-journey-step-num">0{idx + 1}</div>
                    <h3 className="z-journey-step-title">{title}</h3>
                    <p className="z-journey-step-body">{t.howStepBodies[idx]}</p>
                    <div className="z-journey-specimen">{stepSpecimenPreviews[idx]}</div>
                  </article>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Interactive Two-Voice Scenario Playground */}
        <section className="z-section" data-reveal>
          <div className="z-container">
            <div className="z-section-intro">
              <h2 className="z-display-heading-lg">{t.scenarioTitle}</h2>
              <p className="z-body-muted">{t.scenarioLead}</p>
            </div>

            <div className="z-scenario-grid">
              <div className="z-scenario-choices">
                <div className="z-scenario-kicker">{t.scenarioPromptLabel}</div>
                {t.scenarioItems.map((item, idx) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`z-scenario-choice-btn ${activeScenarioIdx === idx ? "active" : ""}`}
                    onClick={() => setActiveScenarioIdx(idx)}
                  >
                    {item.choice}
                  </button>
                ))}
              </div>

              <div className="z-scenario-stage" role="region" aria-live="polite">
                <div className="z-scenario-pair">
                  <div className="z-scenario-bubble">{activeScenario.workerLine}</div>
                  <div className="z-scenario-bubble">{activeScenario.employerLine}</div>
                </div>
                <p className="z-scenario-note">{activeScenario.neutralNote}</p>
                <div>
                  <span
                    className={`badge ${
                      activeScenario.outcomeKind === "confirmed"
                        ? "badge-confirmed"
                        : activeScenario.outcomeKind === "vague"
                        ? "badge-vague"
                        : "badge-proposed"
                    }`}
                  >
                    <Scale size={14} aria-hidden="true" />
                    <span>{activeScenario.outcomeLabel}</span>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Interactive 7-Term Explorer */}
        <section className="z-section" data-reveal>
          <div className="z-container">
            <div className="z-section-intro">
              <h2 className="z-display-heading-lg">{t.sevenTermsHeading}</h2>
              <p className="z-body-muted">{t.sevenTermsLead}</p>
            </div>

            <div className="z-pill-cluster" role="tablist" aria-label={t.sevenTermsHeading}>
              {t.sevenTermCards.map((item, idx) => (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={activeTermIdx === idx}
                  className={`z-term-pill ${activeTermIdx === idx ? "active" : ""}`}
                  onClick={() => setActiveTermIdx(idx)}
                >
                  <span className="z-mono">0{idx + 1}</span>
                  <span>{item.label}</span>
                </button>
              ))}
            </div>

            <div className="z-term-preview-card" role="tabpanel">
              <div className="z-term-preview-badge">
                <Sparkles size={15} aria-hidden="true" />
                <span>
                  0{activeTermIdx + 1} / 07 · {activeTermCard.label}
                </span>
              </div>
              <p className="z-term-preview-text">{activeTermCard.detail}</p>
            </div>
          </div>
        </section>

        {/* Completed Record Specimen */}
        <section className="z-section" data-reveal>
          <div className="z-container">
            <div className="z-section-intro">
              <h2 className="z-display-heading-lg">{t.sampleLedgerHeading}</h2>
              <p className="z-body-muted">{t.sampleLedgerLead}</p>
            </div>

            <div className="z-sample-frame">
              <div className="z-sample-head">
                <span>{t.colTerm}</span>
                <span>{t.colWorker}</span>
                <span>{t.colEmployer}</span>
                <span>{t.colStatus}</span>
              </div>
              {t.sampleLedgerRows.map((row, idx) => (
                <div key={idx} className="z-sample-row">
                  <div className="z-sample-term">{row.term}</div>
                  <div>{row.worker}</div>
                  <div>{row.employer}</div>
                  <div>
                    {row.status === "CONFIRMED" ? (
                      <span className="badge badge-confirmed">
                        <CheckCircle2 size={14} aria-hidden="true" />
                        <span>{t.statusLabels.CONFIRMED}</span>
                      </span>
                    ) : (
                      <span className="badge badge-not-agreed">
                        <XCircle size={14} aria-hidden="true" />
                        <span>{t.statusLabels.NOT_AGREED}</span>
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Dark Editorial Boundaries Band */}
        <section className="z-dark-band" data-reveal>
          <div className="z-container">
            <h2 className="z-dark-heading">{t.boundariesHeading}</h2>
            <div className="z-boundaries-grid">
              {t.boundariesItems.map((item, idx) => (
                <div key={idx} className="z-boundary-card">
                  <div className="z-boundary-index">0{idx + 1}</div>
                  <h3 className="z-boundary-title">{item.title}</h3>
                  <p className="z-boundary-body">{item.body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Organic 3-Pillar Architecture Triptych */}
        <section className="z-section" data-reveal>
          <div className="z-container">
            <div className="z-section-intro centered">
              <h2 className="z-display-heading-lg">{t.pillarsHeading}</h2>
              <p className="z-body-muted">{t.pillarsLead}</p>
            </div>

            <div className="z-triptych-grid">
              {t.pillarsTriptych.map((pillar, idx) => {
                const variant = idx === 0 ? "warm" : idx === 1 ? "sage" : "obsidian";
                const actionHandler =
                  idx === 0 ? onStartNew : idx === 1 ? () => setShowDemoModal(true) : onJoinExisting;
                return (
                  <article key={pillar.num} className={`z-pillar-panel ${variant}`}>
                    <div>
                      <span className="z-pillar-num">{pillar.num}</span>
                      <h3 className="z-pillar-title">{pillar.title}</h3>
                      <p className="z-pillar-body">{pillar.body}</p>
                    </div>
                    <button type="button" className="z-pillar-action" onClick={actionHandler}>
                      <span>{pillar.cta}</span>
                      <ArrowRight size={15} aria-hidden="true" />
                    </button>
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        {/* Closing Anchor */}
        <section className="z-closing" data-reveal>
          <div className="z-container-narrow">
            <h2 className="z-display-heading-lg">{t.closingHeading}</h2>
            <p className="z-body-muted" style={{ marginBottom: 28 }}>
              {t.closingBody}
            </p>
            <div className="z-hero-actions">
              <button type="button" className="btn btn-obsidian btn-pill-lg" onClick={onStartNew}>
                <span>{t.startNew}</span>
                <ArrowRight size={18} aria-hidden="true" />
              </button>
              <button type="button" className="btn btn-secondary btn-pill-lg" onClick={onJoinExisting}>
                <KeyRound size={18} aria-hidden="true" />
                <span>{t.joinExisting}</span>
              </button>
            </div>
          </div>
        </section>
      </main>

      <footer className="z-footer">
        <div className="z-footer-inner">
          <div className="z-brand-light">
            <span className="brand-dot" aria-hidden="true" />
            <span>{t.brand}</span>
          </div>
          <div className="z-footer-center">
            <div className="z-footer-meta">{t.footerMeta}</div>
            {capabilities && (
              <div className="z-footer-engine" role="status">
                <span className={`z-hero-ai-dot ${capabilities.ai_available ? "on" : ""}`} aria-hidden="true" />
                <span>{capabilities.ai_available ? t.aiAvailableBanner : t.aiUnavailableBanner}</span>
              </div>
            )}
          </div>
          <button type="button" className="btn-link-light" onClick={() => setShowDemoModal(true)}>
            <PlayCircle size={15} aria-hidden="true" />
            <span>{t.tryDemo}</span>
          </button>
        </div>
      </footer>

      {showDemoModal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="demo-modal-title">
          <div className="modal-card">
            <h2 id="demo-modal-title" className="modal-title">
              {t.demoModalTitle}
            </h2>
            <p className="modal-body">{t.demoModalDesc}</p>
            <div className="stack-sm">
              <button
                type="button"
                className="btn btn-primary"
                disabled={demoLoading}
                onClick={() => handleDemo("balanced_mix")}
              >
                {t.demoScenarioBalanced}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={demoLoading}
                onClick={() => handleDemo("all_match")}
              >
                {t.demoScenarioMatch}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={demoLoading}
                onClick={() => handleDemo("disagreement")}
              >
                {t.demoScenarioDisagreement}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={demoLoading}
                onClick={() => setShowDemoModal(false)}
              >
                {t.cancelBtn}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
