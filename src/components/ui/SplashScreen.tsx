import React from 'react';

interface SplashScreenProps {
  isExiting?: boolean;
}

const ORBIT_PARTICLES_INNER = [
  { angle: 0, size: 5, color: '#22d3ee', glow: 'rgba(34,211,238,0.9)' },
  { angle: 72, size: 4, color: '#a855f7', glow: 'rgba(168,85,247,0.9)' },
  { angle: 144, size: 6, color: '#3b82f6', glow: 'rgba(59,130,246,0.9)' },
  { angle: 216, size: 4, color: '#c084fc', glow: 'rgba(192,132,252,0.85)' },
  { angle: 288, size: 5, color: '#38bdf8', glow: 'rgba(56,189,248,0.9)' },
];

const ORBIT_PARTICLES_OUTER = [
  { angle: 30, size: 4, color: '#a855f7', glow: 'rgba(168,85,247,0.85)' },
  { angle: 105, size: 5, color: '#22d3ee', glow: 'rgba(34,211,238,0.85)' },
  { angle: 195, size: 3.5, color: '#60a5fa', glow: 'rgba(96,165,250,0.85)' },
  { angle: 270, size: 4.5, color: '#d946ef', glow: 'rgba(217,70,239,0.85)' },
  { angle: 330, size: 3.5, color: '#22d3ee', glow: 'rgba(34,211,238,0.8)' },
];

export const SplashScreen: React.FC<SplashScreenProps> = ({ isExiting = false }) => {
  return (
    <div
      aria-label="Launching LiveConnect"
      className={`fixed inset-0 z-[100] min-h-screen-safe w-full flex flex-col items-center justify-center overflow-hidden select-none transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
        isExiting
          ? 'opacity-0 scale-[1.035] pointer-events-none'
          : 'opacity-100 scale-100'
      }`}
      style={{
        background:
          'radial-gradient(circle at 50% 46%, #070b1c 0%, #03050c 52%, #000000 100%)',
      }}
    >
      {/* Ambient Neon Glow Backdrop */}
      <div
        className="lc-launch-final-bloom absolute w-[340px] h-[340px] sm:w-[420px] sm:h-[420px] rounded-full blur-3xl pointer-events-none"
        style={{
          background:
            'radial-gradient(circle, rgba(168,85,247,0.34) 0%, rgba(59,130,246,0.24) 38%, rgba(34,211,238,0.14) 62%, transparent 78%)',
        }}
      />

      {/* Central Cinematic Stage */}
      <div className="relative z-10 flex flex-col items-center justify-center">
        <div className="relative flex items-center justify-center w-64 h-64 sm:w-72 sm:h-72">
          {/* Expanding Shockwave Pulse */}
          <div
            className="lc-launch-shockwave absolute w-52 h-52 sm:w-56 sm:h-56 rounded-full border border-cyan-300/60 pointer-events-none"
            style={{
              boxShadow: '0 0 24px rgba(34,211,238,0.35), inset 0 0 20px rgba(168,85,247,0.28)',
            }}
          />

          {/* Circular Neon Energy Ring */}
          <div className="lc-launch-ring-wrap absolute w-52 h-52 sm:w-56 sm:h-56 flex items-center justify-center pointer-events-none">
            {/* Soft Glow Halo Ring */}
            <div
              className="lc-launch-ring-spin absolute inset-0 rounded-full blur-md opacity-75"
              style={{
                background:
                  'conic-gradient(from 0deg, rgba(192,38,211,0.85), rgba(99,102,241,0.55), rgba(34,211,238,0.95), rgba(59,130,246,0.5), rgba(168,85,247,0.9), rgba(192,38,211,0.85))',
                WebkitMaskImage:
                  'radial-gradient(circle, transparent 64%, black 67%, black 72%, transparent 76%)',
                maskImage:
                  'radial-gradient(circle, transparent 64%, black 67%, black 72%, transparent 76%)',
              }}
            />
            {/* Sharp Razor Energy Ring */}
            <div
              className="lc-launch-ring-spin absolute inset-0 rounded-full"
              style={{
                background:
                  'conic-gradient(from 0deg, #d946ef 0deg, #8b5cf6 75deg, #3b82f6 150deg, #22d3ee 225deg, #6366f1 300deg, #d946ef 360deg)',
                WebkitMaskImage:
                  'radial-gradient(circle, transparent 66.5%, black 68%, black 70.2%, transparent 71.8%)',
                maskImage:
                  'radial-gradient(circle, transparent 66.5%, black 68%, black 70.2%, transparent 71.8%)',
              }}
            />
          </div>

          {/* Smooth Rotating Blue & Purple Light Particles */}
          <div className="lc-launch-orbit-in absolute inset-0 flex items-center justify-center pointer-events-none">
            <div className="lc-launch-orbit-cw absolute w-56 h-56 sm:w-64 sm:h-64">
              {ORBIT_PARTICLES_INNER.map((p, idx) => (
                <div
                  key={`inner-${idx}`}
                  className="absolute inset-0"
                  style={{ transform: `rotate(${p.angle}deg)` }}
                >
                  <span
                    className="absolute top-0 left-1/2 -translate-x-1/2 rounded-full"
                    style={{
                      width: `${p.size}px`,
                      height: `${p.size}px`,
                      backgroundColor: p.color,
                      boxShadow: `0 0 12px 2px ${p.glow}`,
                    }}
                  />
                </div>
              ))}
            </div>

            <div className="lc-launch-orbit-ccw absolute w-64 h-64 sm:w-72 sm:h-72 opacity-85">
              {ORBIT_PARTICLES_OUTER.map((p, idx) => (
                <div
                  key={`outer-${idx}`}
                  className="absolute inset-0"
                  style={{ transform: `rotate(${p.angle}deg)` }}
                >
                  <span
                    className="absolute top-0 left-1/2 -translate-x-1/2 rounded-full"
                    style={{
                      width: `${p.size}px`,
                      height: `${p.size}px`,
                      backgroundColor: p.color,
                      boxShadow: `0 0 10px 2px ${p.glow}`,
                    }}
                  />
                </div>
              ))}
            </div>
          </div>

          {/* Neon Backlight + Instant Crisp LiveConnect Logo + Light Sweep */}
          <div
            className="lc-launch-logo-glow absolute w-40 h-40 sm:w-44 sm:h-44 rounded-full blur-2xl pointer-events-none"
            style={{
              background:
                'radial-gradient(circle, rgba(168,85,247,0.45) 0%, rgba(34,211,238,0.35) 55%, transparent 78%)',
            }}
          />

          <div
            className="lc-launch-logo relative w-32 h-32 sm:w-36 sm:h-36 rounded-[22%] overflow-hidden flex items-center justify-center"
            style={{
              filter: 'drop-shadow(0 0 24px rgba(56,189,248,0.42))',
            }}
          >
            <picture className="w-full h-full block">
              <source srcSet="/icons/splash-logo-512.webp" type="image/webp" />
              <img
                src="/icons/splash-logo-512.png"
                alt="LiveConnect"
                decoding="sync"
                fetchPriority="high"
                className="w-full h-full object-contain pointer-events-none"
              />
            </picture>
            {/* Subtle Light Sweep Across Logo */}
            <div
              className="lc-launch-sheen absolute inset-y-0 w-1/2 pointer-events-none"
              style={{
                background:
                  'linear-gradient(105deg, transparent 15%, rgba(255,255,255,0.08) 38%, rgba(165,243,252,0.38) 50%, rgba(192,132,252,0.22) 60%, transparent 82%)',
              }}
            />
          </div>
        </div>

        {/* LiveConnect Wordmark Reveal Below the Logo */}
        <div className="lc-launch-wordmark flex flex-col items-center mt-2">
          <h1 className="text-[28px] sm:text-[34px] font-extrabold tracking-tight leading-none">
            <span className="text-white drop-shadow-[0_0_16px_rgba(255,255,255,0.28)]">
              Live
            </span>
            <span
              className="bg-clip-text text-transparent"
              style={{
                backgroundImage:
                  'linear-gradient(90deg, #e879f9 0%, #818cf8 48%, #22d3ee 100%)',
                filter: 'drop-shadow(0 0 14px rgba(56,189,248,0.35))',
              }}
            >
              Connect
            </span>
          </h1>
          <div
            className="lc-launch-horizon mt-2.5 h-[2px] w-28 sm:w-32 rounded-full"
            style={{
              background:
                'linear-gradient(90deg, transparent 0%, #c084fc 28%, #38bdf8 52%, #22d3ee 74%, transparent 100%)',
              boxShadow: '0 0 12px rgba(56,189,248,0.65)',
            }}
          />
        </div>
      </div>
    </div>
  );
};
