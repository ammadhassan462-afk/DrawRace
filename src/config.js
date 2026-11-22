/**
 * Central tunable gameplay, track, physics, bot, collision, camera, and UI constants for Track Racer.
 * All values live in one object so playtest tuning stays in a single place.
 */
export const CONFIG = {
  // Track geometry & scale (wider road + larger world to prevent inner-edge folds)
  trackWorldSize: 420,        // Normalized track bounding span in world XZ units (~420x420)
  trackSamples: 320,          // Evenly spaced spline samples around the closed loop
  trackSmoothPasses: 1,       // Light closed-loop smoothing pass on normalized points
  roadHalfWidth: 11.0,        // ~1.7x original 6.5 (22 units total asphalt width)
  curbWidth: 1.7,             // Scaled proportionally with wider road
  minSectionClearanceMargin: 4.0, // Extra margin beyond 2*(roadHalfWidth+curbWidth) for non-adjacent sections
  startLineLength: 5.5,       // Length of the checkered start/finish strip at t = 0
  groundSize: 2200,           // >5x track size so fog hides the edge cleanly
  worldSoftBoundary: 990,     // Soft boundary at far edge of ground (almost never reached)

  // Race rules & starting grid
  totalLaps: 3,               // Laps to complete a race (progress >= 3)
  countdownDuration: 3.0,     // Seconds before GO! (3 -> 2 -> 1 -> GO!)
  goBannerDuration: 0.75,     // Seconds to keep "GO!" visible after launch
  grid: {
    startBackOffset: 9.0,     // Front-row distance behind t = 0 (world units)
    rowSpacing: 7.5,          // Longitudinal spacing between staggered grid rows
    laneOffsetFraction: 0.44, // Fraction of roadHalfWidth for 2-wide grid columns
  },

  // Free-roam player arcade physics (world XZ, manual throttle/brake/reverse/steering)
  maxSpeed: 44,               // Tuned for 20.5-24.5s clean lap on standard 420x420 ovals (target 20-25s)
  speedToKmh: 4.1,            // Display multiplier from world units/sec to KM/H (~180 KM/H top)
  player: {
    maxReverseSpeed: 11,      // 25% of top speed
    reverseThreshold: 0.15,   // Forward speed below which holding brake transitions into reverse
    accelRate: 26,            // Base forward acceleration (tapers smoothly near top speed)
    accelTaper: 0.55,         // Taper factor near top speed (0..1)
    brakeBaseDecel: 36,       // Initial progressive braking decel (world units/sec^2)
    brakeRampRate: 0.85,      // Progressive brake buildup per second held
    brakeMaxMult: 1.65,       // Max progressive brake multiplier (~59.4 units/sec^2)
    brakeTurnReduction: 0.78, // Longitudinal brake sharing while turning/drifting (preserves straight brake)
    brakeDriftGripShift: 0.35, // Lateral grip budget shift when braking into a turn (enables drift sustain)
    reverseAccel: 18,         // Reverse acceleration rate
    reverseRecoveryDecel: 64, // Snappy deceleration when pressing gas while reversing
    coastAeroDrag: 0.016,     // Nonlinear aerodynamic coasting drag coefficient (|v|^1.5)
    coastRollDrag: 3.0,       // Low-speed rolling resistance so car stops cleanly
    offRoadSpeedFactor: 0.45, // ~45% top speed on grass (never stops the car)
    offRoadDecel: 26,         // Smooth speed bleed when driving onto grass above off-road cap
    gripOnRoad: 11.0,         // Lateral velocity damping on asphalt (crisp)
    gripOffRoad: 4.2,         // Lateral velocity damping on grass (slight slide)
    lateralGripLimit: 38.0,   // Centripetal demand (|v * yawRate|) threshold on asphalt before sliding
    slideGripReduction: 0.62, // Fraction of lateral grip lost at full slide (0..0.8, keeps grip > 0)
    slideBuildRate: 4.5,      // Progressive slide buildup rate when over grip limit
    slideRecoverRate: 3.2,    // Gradual grip recovery rate when cornering demand drops
    countersteerAssist: 1.4,  // Extra lateral damping & recovery boost when countersteering
    maxSlipRatio: 0.42,       // Max |vLateral| / |vForward| clamp (prevents uncontrollable spins)
    visualSlipMax: 0.18,      // Max subtle render-only car body slip yaw (~10.3 deg, clamped)
    yawRateMinSpeed: 0.5,     // Below this speed, yaw rate ramps to 0 (no spinning in place)
    yawRatePeakSpeed: 14,     // Speed at which steering reaches full yaw authority
    yawRateMax: 2.25,         // Peak yaw rate (rad/s)
    yawRateTopSpeedFactor: 0.68, // Eases steering down slightly near top speed
    yawRateOffRoadFactor: 0.72,  // Reduced steering authority on grass
    steerTurnRate: 11.5,      // Controlled steering buildup rate when actively steering
    steerReturnRate: 18.0,    // Faster asymmetric self-centering rate on release/reversal
    yawAccelRate: 13.0,       // Yaw angular inertia rate toward active target yaw rate
    yawSettleRate: 16.5,      // Yaw stabilization rate when steering is released
    maxProgressStepFraction: 0.08, // Reject single-frame t jumps larger than 8% of track
    wrongWayDotThreshold: -0.45,   // Heading dot tangent threshold for wrong-way detection
  },

  // AI bots (4 opponents, none blue; spline-locked with fractional lane offsets)
  bots: {
    count: 4,
    colors: [0xe53935, 0xf8b808, 0x43a047, 0xf2f5fa], // Red, Yellow, Green, White
    laneFractions: [-0.56, 0.56, -0.22, 0.22],        // Base lanes as fractions of roadHalfWidth
    maxSafeLaneFraction: 0.80,                        // Keep bots inside asphalt edges
    speedFactorMin: 0.82,     // Min fraction of player maxSpeed
    speedFactorMax: 0.96,     // Max fraction of player maxSpeed
    acceleration: 20,         // Bot acceleration rate (world units/sec^2)
    weaveFreqMin: 0.50,       // Sinusoidal lateral weave frequency min (rad/sec)
    weaveFreqMax: 0.95,       // Sinusoidal lateral weave frequency max (rad/sec)
    weaveAmpMinFraction: 0.07, // Lateral weave amplitude min (fraction of roadHalfWidth)
    weaveAmpMaxFraction: 0.16, // Lateral weave amplitude max (fraction of roadHalfWidth)
    laneLerp: 3.5,            // Lateral steering smoothing for bots
    avoidLongitudinalDist: 7.5, // Longitudinal proximity trigger for bot avoidance
    avoidLateralDist: 2.8,      // Lateral overlap trigger for bot avoidance
    avoidNudgeRate: 7.0,        // Lateral avoidance nudge speed
    avoidSlowFactor: 0.90,      // Slight slowdown while avoiding another car
  },

  // Player vs Bot world-space proximity contact
  collision: {
    radius: 2.45,             // World-space center-to-center contact radius (~car width/length blend)
    speedPenaltyFactor: 0.92, // 8% speed reduction on contact
    pushImpulse: 1.4,         // Lateral/radial world-space separation nudge
    shakeAmp: 0.26,           // Short impact camera shake amplitude
    shakeDuration: 0.28,      // Impact camera shake duration (seconds)
    cooldown: 0.45,           // Seconds before another bump can trigger
  },

  // Camera rig (follows CAR position & heading; offsets in car-local space where car faces -Z)
  camera: {
    chase: {
      offset: { x: 0, y: 2.7, z: 6.4 }, // Behind and above the car
      lookAhead: 12,                    // Distance ahead along car heading to aim at
      posLerp: 9.0,                     // Smooth chase follow rate
      lookLerp: 13.0,                   // Smooth look-target follow rate
      maxRoll: 0.045,                   // Subtle roll from yaw rate in chase mode (radians)
    },
    hood: {
      offset: { x: 0, y: 1.15, z: -0.5 }, // Mounted at the hood looking forward
      lookAhead: 20,                      // Distance ahead along car heading
      posLerp: 32,                        // Tight follow in hood mode
      lookLerp: 26,                       // Tight look-target in hood mode
      maxRoll: 0.08,                      // Stronger roll from yaw rate in hood mode (radians)
    },
    baseFov: 62,             // Base perspective FOV at rest (degrees)
    maxFovBoost: 14,         // Additional FOV at top speed (degrees)
    fovLerp: 6,              // Smooth FOV transition rate
    rollLerp: 9,             // Smooth roll transition rate
    offRoadRumbleAmp: 0.08,  // Subtle vertical/lateral rumble amplitude on grass
    offRoadRumbleFreq: 42,   // Rumble oscillation frequency (rad/sec)
    finishOrbitRadius: 10.0, // Gentle orbit distance around player car on FINISH
    finishOrbitHeight: 3.6,  // Orbit camera height on FINISH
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
    fogNear: 180,
    fogFar: 620,
    asphalt: '#686878',
    curbRed: '#E53935',
    grassLit: '#6CC03C',
    grassShade: '#4A9428',
    playerCarColor: 0x0868f8,
  },
};
