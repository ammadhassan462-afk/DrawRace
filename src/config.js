/**
 * Central tunable gameplay, track, physics, bot, collision, camera, and UI constants for Track Racer.
 * All values live in one object so playtest tuning stays in a single place.
 */
export const CONFIG = {
  // Track geometry & scale (Stage 4 wider arcade road + generous world span)
  trackWorldSize: 500,        // Normalized track bounding span in world XZ units (~500x500)
  trackSamples: 320,          // Evenly spaced spline samples around the closed loop
  trackSmoothPasses: 1,       // Light closed-loop smoothing pass on normalized points
  roadHalfWidth: 16.5,        // Spacious arcade drifting road (33.0 units total asphalt; was 14.5 / 29.0)
  curbWidth: 2.3,             // Scaled proportionally with wider road (37.6 units total with curbs)
  minSectionClearanceMargin: 4.0, // Extra margin beyond 2*(roadHalfWidth+curbWidth) for non-adjacent sections
  startLineLength: 6.8,       // Length of the checkered start/finish strip at t = 0
  // Stage 6: Track ramp geometry & safe placement
  ramps: {
    maxCount: 2,              // 1-2 carefully placed ramps per track on straightaways
    length: 18.0,             // Ramp length along track spline (world units)
    height: 2.35,             // Peak lip height above road (crisp arcade jump, never blocks view)
    widthFraction: 0.45,      // Deliberate jump target (~14.85u wide on 33u road; -16.7% from 0.54)
    edgeMargin: 2.0,          // Minimum safety clearance between ramp edge and road/curb boundary
    offsetScale: 0.78,        // Fraction of max safe lateral offset used for left/right placement
    landingClearance: 46.0,   // Required clean stretch ahead of ramp lip for safe landing
    minStartClearT: 0.16,     // Minimum spline distance from t=0 start/finish arch & grid
    minSpacingT: 0.32,        // Minimum spline separation between two ramps
  },
  // Stage 7: Boost paths & speed pads (deterministic offset racing-line strips)
  boostPads: {
    maxCount: 3,              // 2-3 carefully placed boost strips per track
    length: 16.0,             // Boost strip length along track spline (world units)
    widthFraction: 0.28,      // Sleek racing-line strip (~9.24u wide on 33u road)
    edgeMargin: 2.2,          // Minimum clearance between pad edge and curb boundary
    offsetScale: 0.80,        // Off-center lateral placement for meaningful racing-line choice
    exitClearance: 36.0,      // Required clean stretch ahead of boost pad (no immediate hairpin)
    minStartClearT: 0.10,     // Clear of t=0 start/finish grid & arch
    minRampClearDist: 38.0,   // Minimum separation from ramp approach/body/landing zones
    minSpacingT: 0.22,        // Minimum spline separation between boost pads
  },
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
    // Stage 3: Weight transfer, critically-damped suspension & subtle body dynamics (visual-only)
    weightLongScale: 36.0,    // Longitudinal accel/decel (units/s^2) producing full weight shift
    weightLatScale: 52.0,     // Lateral centripetal accel (units/s^2) producing full lateral shift
    weightTransferRate: 8.5,  // Smooth weight transfer build/settle rate
    suspensionStiffness: 11.5, // Critically-damped suspension natural frequency (rad/s, zero bounce)
    bodyMaxPitch: 0.055,      // Max subtle forward/rearward body pitch (~3.15 deg)
    bodyMaxRoll: 0.085,       // Max subtle cornering body roll (~4.9 deg)
    bodyMaxHeave: 0.035,      // Max subtle vertical suspension compression (units, prevents clipping)
    // Stage 4: Surface interaction & smooth transitions (1.0 on asphalt; Stages 1-3 preserved)
    surfaceTransitionRate: 14.0, // Smooth grip/drag blend rate across road/curb/grass boundaries
    offRoadAccelFactor: 0.72,    // Reduced forward drive traction on low-grip grass
    offRoadSlideRecoverFactor: 0.75, // Slightly slower slide recovery on grass (still countersteerable)
    // Track-relative off-road outer boundary & controlled recovery (prevents grass escape)
    offRoadMaxMargin: 24.0,      // Max permitted grass excursion past outer curb edge (total 42.8u from center)
    offRoadRecoveryHysteresis: 3.0, // Inner margin preventing boundary jitter/flickering
    offRoadRecoveryDelay: 0.35,  // Brief grace time (s) beyond outer boundary before recovery triggers
    offRoadRecoveryCooldown: 1.0,// Cooldown (s) preventing repeated recovery triggers
    offRoadRecoveryMaxSpeed: 14.0, // Controlled forward rolling speed cap after recovery onto asphalt
    // Stage 6: Ramps, airborne physics & landing (strictly isolated from flat grounded physics)
    gravity: 30.0,               // Downward vertical acceleration while airborne (units/s^2)
    jumpLaunchScale: 1.45,       // Launch multiplier applied to speed * rampSlope at takeoff (~23% higher arc)
    jumpMinSpeed: 6.0,           // Minimum forward speed on ramp to launch cleanly
    jumpMinVy: 2.2,              // Minimum upward velocity to trigger airborne takeoff at lip
    jumpMaxVy: 15.5,             // Cap on launch vertical velocity (prevents absurd moon launches)
    rampReTriggerCooldown: 0.55, // Cooldown (s) preventing repeated takeoff from the same ramp
    airControlRate: 0.28,        // Fraction of ground yaw authority available mid-air (limited)
    airDrag: 0.04,               // Very gentle horizontal air drag while airborne
    airPitchScale: 0.85,         // Scale for airborne velocity-angle pitch response
    airMaxPitch: 0.30,           // Max visual airborne pitch (~17.2 deg)
    landingSoftThreshold: 4.5,   // Downward speed below which landing impact is ~0
    landingHardThreshold: 17.0,  // Downward speed producing full (1.0) landing impact
    landingMaxSpeedLoss: 0.06,   // Small controlled speed scrub on very hard landings only
    landingMaxCompression: 0.14, // Max downward suspension compression on heavy landing (visual)
    landingPitchKick: 0.75,      // Nose-dip suspension impulse on landing (visual)
    landingShakeThreshold: 0.20, // Minimum normalized landing impact before camera shake triggers
    landingShakeAmpMin: 0.08,    // Subtle shake amplitude on moderate landings
    landingShakeAmpMax: 0.28,    // Crisp physical shake amplitude on hard landings (< heavy collision shake)
    landingShakeDuration: 0.22,  // Brief, smooth landing shake duration (seconds)
    // Stage 7: Boost pad physics (temporary bounded speed ceiling; normal maxSpeed unchanged)
    boostDuration: 1.35,         // Active boost duration per pad crossing (seconds)
    boostAccel: 44.0,            // Smooth punchy boost forward acceleration (units/s^2)
    boostSpeedBonus: 15.0,       // Temporary top-speed bonus above CONFIG.maxSpeed (59.0u/s cap)
    boostReturnDecel: 18.0,      // Smooth wind-down rate back to normal maxSpeed after boost ends
    boostCooldown: 0.75,         // Per-pad re-trigger cooldown (seconds)
    boostMinSpeed: 4.0,          // Minimum forward speed to trigger a boost pad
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

  // Stage 4: Refined momentum-aware collision response & tiered impact feedback
  collision: {
    radius: 2.45,             // World-space center-to-center contact radius (~car width/length blend)
    pillarRadius: 1.45,       // Contact radius against start/finish arch pillars (outside curbs)
    minSpeedLoss: 0.03,       // Minor glancing contact loses minimal forward speed (~3%)
    maxSpeedLoss: 0.34,       // Heavy head-on impact causes meaningful speed loss (~34%)
    restitution: 0.28,        // Controlled normal deflection (no pinball bounce)
    maxDeflectSpeed: 10.5,    // Cap on deflection velocity so car stays controllable
    lightThreshold: 0.06,     // Minimum severity for light contact feedback (no camera shake)
    mediumThreshold: 0.24,    // Severity threshold for medium impact (brief shake + spark burst)
    heavyThreshold: 0.55,     // Severity threshold for heavy impact (strong short shake + full sparks)
    mediumShakeAmp: 0.16,     // Controlled camera shake amplitude for medium impacts
    mediumShakeDuration: 0.18,// Short duration for medium shake (seconds)
    heavyShakeAmp: 0.42,      // Punchy camera shake amplitude for heavy impacts
    heavyShakeDuration: 0.28, // Short duration for heavy shake (seconds)
    feedbackCooldown: 0.28,   // Anti-spam cooldown between feedback bursts (depenetration always active)
  },

  // Camera rig (follows CAR position & heading; offsets in car-local space where car faces -Z)
  camera: {
    chase: {
      offset: { x: 0, y: 2.48, z: 5.55 }, // Slightly closer, connected chase framing (was y:2.7, z:6.4)
      lookAhead: 12,                      // Distance ahead along car heading to aim at
      posLerp: 11.5,                      // Crisp, smooth chase follow rate (tighter corner transitions)
      lookLerp: 15.0,                     // Responsive look-target follow rate
      turnLookLead: 0.17,                 // Subtle apex look-lead from yawRate (rad/rad·s^-1, clamped)
      maxRoll: 0.045,                     // Subtle roll from yaw rate in chase mode (radians)
      reverseEnterSpeed: 2.2,             // Sustained reverse speed (u/s) required to engage reverse orbit
      reverseEnterDelay: 0.32,            // Seconds of established reverse before camera orbits to front
      reverseExitSpeed: 0.6,              // Forward speed (u/s) that smoothly returns camera behind car
      reverseOrbitEnterRate: 2.6,         // Critically-damped orbit frequency into reverse view (rad/s; was 4.2)
      reverseOrbitExitRate: 3.4,          // Critically-damped return frequency back behind car (rad/s; was 5.8)
      reverseLookAhead: 8.0,              // Look distance past rear of car while reversing (units)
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
    boostFovBonus: 8.0,      // Smooth +8 deg FOV surge while boost pad is active (degrees)
    fovLerp: 6,              // Smooth FOV transition rate
    rollLerp: 9,             // Smooth roll transition rate
    offRoadRumbleAmp: 0.08,  // Subtle vertical/lateral rumble amplitude on grass
    offRoadRumbleFreq: 42,   // Rumble oscillation frequency (rad/sec)
    curbRumbleAmp: 0.045,    // Crisp high-frequency tactile rumble on red/white curbs
    curbRumbleFreq: 68,      // Curb strip rumble frequency (rad/sec)
    slipRumbleAmp: 0.022,    // Subtle physics-driven micro-vibration during genuine tire slip
    slipRumbleFreq: 56,      // Tire scrub vibration frequency (rad/sec)
    finishOrbitRadius: 10.0, // Gentle orbit distance around player car on FINISH
    finishOrbitHeight: 3.6,  // Orbit camera height on FINISH
    finishOrbitSpeed: 0.45,  // Orbit angular speed (rad/sec)
    // Stage 7.5: Subtle dynamic camera motion (strictly bounded, chase + subtle hood scaling)
    dynamic: {
      accelPullback: 0.42,      // Subtle backward camera pull during acceleration (units)
      brakePushIn: 0.32,        // Subtle forward camera shift during braking (units)
      highSpeedPullback: 0.48,  // Progressive extra chase distance near top speed (units)
      lateralShift: 0.48,       // Smooth lateral shift from actual cornering force (units)
      driftShift: 0.55,         // Smooth extra lateral shift during genuine drift slip (units)
      cornerLean: 0.018,        // Subtle extra roll lean from lateral G / drift (radians)
      responseLerp: 6.5,        // Smooth frame-rate-independent dynamic offset settling rate
      hoodScale: 0.14,          // Restrained scaling factor for hood-cam dynamic motion
      maxLongForward: 0.45,     // Hard bound on forward longitudinal offset (prevents car clipping)
      maxLongBack: 0.95,        // Hard bound on backward longitudinal offset (keeps car readable)
      maxLateral: 0.95,         // Hard bound on combined cornering + drift lateral offset
    },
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
