export function AmbientHorizonSvg() {
  return (
    <svg
      className="z-horizon-scene"
      viewBox="0 0 1200 640"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <defs>
        <radialGradient id="zSkyAtmosphere" cx="50%" cy="18%" r="58%">
          <stop offset="0%" stopColor="#3B6E8C" stopOpacity="0.45" />
          <stop offset="52%" stopColor="#1B3C4E" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#0E222E" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="zHorizonSun" cx="50%" cy="79%" r="36%">
          <stop offset="0%" stopColor="#E69F2C" stopOpacity="0.26" />
          <stop offset="50%" stopColor="#1F5869" stopOpacity="0.18" />
          <stop offset="100%" stopColor="#081620" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="zUpperCloud" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#FAF6EC" stopOpacity="0.14" />
          <stop offset="100%" stopColor="#FAF6EC" stopOpacity="0.01" />
        </linearGradient>
        <linearGradient id="zLowerWater" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#0C202C" stopOpacity="0.65" />
          <stop offset="100%" stopColor="#06121A" stopOpacity="0.98" />
        </linearGradient>
      </defs>

      {/* Upper sky warmth (strictly above hero text stack) */}
      <rect width="1200" height="640" fill="url(#zSkyAtmosphere)" />
      <rect width="1200" height="640" fill="url(#zHorizonSun)" />

      {/* High atmospheric clouds tucked cleanly at top corners (y: 40..135) */}
      <g className="z-horizon-clouds">
        <path
          d="M 40 128 Q 115 72 205 104 Q 275 56 365 98 Q 425 84 468 128 Z"
          fill="url(#zUpperCloud)"
        />
        <path
          d="M 740 118 Q 825 64 915 96 Q 992 54 1085 94 Q 1142 84 1185 124 Z"
          fill="url(#zUpperCloud)"
        />
      </g>

      {/* Faint stars high in upper twilight sky */}
      <circle cx="195" cy="72" r="2" fill="#FAF6EC" opacity="0.45" className="z-mote z-mote-a" />
      <circle cx="385" cy="52" r="1.6" fill="#E69F2C" opacity="0.55" className="z-mote z-mote-b" />
      <circle cx="820" cy="64" r="2" fill="#9BD1DF" opacity="0.4" className="z-mote z-mote-c" />
      <circle cx="1010" cy="86" r="1.8" fill="#FAF6EC" opacity="0.35" className="z-mote z-mote-a" />

      {/* Distant architectural silhouette ridges strictly below CTA buttons (y >= 496) */}
      <path
        d="M 0 510 L 1200 510 L 1200 640 L 0 640 Z"
        fill="url(#zLowerWater)"
      />
      <path
        d="M 0 510 Q 170 492 340 508 T 680 504 T 1020 509 L 1200 502 L 1200 520 L 0 520 Z"
        fill="rgba(250, 246, 236, 0.05)"
      />
      <line x1="0" y1="510" x2="1200" y2="510" stroke="rgba(250, 246, 236, 0.14)" strokeWidth="1" />

      {/* Quiet shoreline reflection ripples strictly inside lower water area (y: 540..610) */}
      <ellipse cx="600" cy="552" rx="220" ry="11" fill="none" stroke="rgba(230, 159, 44, 0.18)" strokeWidth="1.2" />
      <ellipse cx="600" cy="582" rx="330" ry="15" fill="none" stroke="rgba(155, 209, 223, 0.12)" strokeWidth="1" />
    </svg>
  );
}
