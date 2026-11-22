/**
 * Central tunable gameplay, track, bot, collision, camera, and UI constants for Track Racer.
 * All values live in one object so playtest tuning stays in a single place.
 */
export const CONFIG = {
  // Track geometry & scale
  trackWorldSize: 300,      // Normalized track bounding span in world XZ units (~300x300)
  trackSamples: 280,        // Number of evenly spaced spline samples around the closed loop
  roadHalfWidth: 6.5,       // Half-width of asphalt ribbon (13 units total road width)
  curbWidth: 1.15,          // Width of each red/white edge curb strip
  startLineLength: 4.5,     // Length of the checkered start/finish strip at t = 0
  groundSize: 1400,         // Side length of the sunlit grass ground plane
  maxOffRoadOffset: 16,     // Hard lateral clamp from centerline so player stays in bounds

  // Race rules & starting grid
  totalLaps: 3,             // Laps to complete a race (progress >= 3)
  countdownDuration: 3.0,   // Seconds before GO! (3 -> 2 -> 1 -> GO!)
  goBannerDuration: 0.75,   // Seconds to keep "GO!" visible after launch
  grid: {
    startBackOffset: 8.5,   // Front-row distance behind t = 0 (world units)
    rowSpacing: 7.2,        // Longitudinal spacing between staggered grid rows
    laneOffset: 2.5,        // Left/right lateral offset for 2-wide grid slots
  },

  // Driving physics & feel
  maxSpeed: 58,             // Top on-road speed in world units/sec (~180 KM/H arcade display)
  speedToKmh: 3.1,          // Display multiplier from world units/sec to KM/H
  acceleration: 24,         // Auto-acceleration rate (world units/sec^2)
  offRoadDecel: 36,         // Deceleration rate when coasting down onto off-road cap
  offRoadSpeedFactor: 0.6,  // Max speed multiplier when |lateralOffset| > roadHalfWidth
  steerRate: 13.5,          // Lateral steering speed (world units/sec)
  steerSmoothing: 12,       // Exponential smoothing factor for steering input
  carMaxYaw: 0.22,          // Max visual yaw angle (radians) of car mesh into steering

  // AI bots (4 opponents, none blue)
  bots: {
    count: 4,
    colors: [0xe53935, 0xf8b808, 0x43a047, 0xf2f5fa], // Red, Yellow, Green, White
    speedFactorMin: 0.80,   // Min fraction of player maxSpeed
    speedFactorMax: 0.97,   // Max fraction of player maxSpeed
    acceleration: 22,       // Bot acceleration rate (world units/sec^2)
    weaveFreqMin: 0.55,     // Sinusoidal lateral weave frequency min (rad/sec)
    weaveFreqMax: 1.05,     // Sinusoidal lateral weave frequency max (rad/sec)
    weaveAmpMin: 0.75,      // Lateral weave amplitude min (world units)
    weaveAmpMax: 1.75,      // Lateral weave amplitude max (world units)
    laneLerp: 3.5,          // Lateral steering smoothing for bots
    avoidLongitudinalDist: 7.0, // Longitudinal proximity trigger for bot avoidance
    avoidLateralDist: 2.6,      // Lateral overlap trigger for bot avoidance
    avoidNudgeRate: 6.5,        // Lateral avoidance nudge speed
    avoidSlowFactor: 0.90,      // Slight slowdown while avoiding another car
  },

  // Player vs Bot contact
  collision: {
    longitudinalDist: 4.3,  // World-unit longitudinal contact threshold
    lateralDist: 2.15,      // World-unit lateral contact threshold
    speedPenaltyFactor: 0.92, // 8% speed reduction on contact
    lateralNudge: 1.15,     // Lateral push away from bumped bot
    shakeAmp: 0.26,         // Short impact camera shake amplitude
    shakeDuration: 0.28,    // Impact camera shake duration (seconds)
    cooldown: 0.45,         // Seconds before another bump can trigger
  },

  // Camera rig (offsets in car-local space; car faces -Z, so +Z is behind the car)
  camera: {
    chase: {
      offset: { x: 0, y: 2.5, z: 6 }, // Behind and above the car
      lookAhead: 14,                  // Distance ahead along spline to aim at
      posLerp: 8.5,                   // Smooth chase follow rate
      lookLerp: 12,                   // Smooth look-target follow rate
      maxRoll: 0.04,                  // Subtle turn roll in chase mode (radians)
    },
    hood: {
      offset: { x: 0, y: 1.1, z: -0.5 }, // Mounted at the hood looking forward
      lookAhead: 22,                     // Distance ahead along spline to aim at
      posLerp: 30,                       // Tight follow in hood mode
      lookLerp: 24,                      // Tight look-target in hood mode
      maxRoll: 0.075,                    // Stronger turn roll in hood mode (radians)
    },
    baseFov: 62,             // Base perspective FOV at rest (degrees)
    maxFovBoost: 14,         // Additional FOV at top speed (degrees)
    fovLerp: 6,              // Smooth FOV transition rate
    rollLerp: 8,             // Smooth roll transition rate
    offRoadRumbleAmp: 0.07,  // Subtle vertical/lateral rumble amplitude when off-road
    offRoadRumbleFreq: 42,   // Rumble oscillation frequency (rad/sec)
    finishOrbitRadius: 9.5,  // Gentle orbit distance around player car on FINISH
    finishOrbitHeight: 3.4,  // Orbit camera height on FINISH
    finishOrbitSpeed: 0.45,  // Orbit angular speed (rad/sec)
  },

  // Finish confetti (capped 2D canvas effect for top 3 only)
  confetti: {
    maxParticles: 72,
    duration: 4.0,
    colors: ['#F8C808', '#0888F8', '#FFFFFF', '#FF4D6D', '#39FF9E', '#FF9F1C'],
  },

  // Renderer & daytime world palette (from docs/ART_BIBLE.md)
  maxDpr: 1.5,
  world: {
    skyColor: 0x48a8f8,
    fogNear: 120,
    fogFar: 420,
    asphalt: '#686878',
    curbRed: '#E53935',
    grassLit: '#6CC03C',
    grassShade: '#4A9428',
    playerCarColor: 0x0868f8,
  },
};
