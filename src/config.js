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
    driftYawAssistMax: 0.22,  // Phase 4.8.3: Modest, bounded (+22% max) yaw turn-in boost while holding Space drift
    driftYawMinSpeed: 8.0,    // Minimum forward speed (u/s) before handbrake turn-in assist ramps in
    driftYawFullSpeed: 22.0,  // Forward speed (u/s) at which handbrake turn-in assist reaches full cap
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
    // Stage 4.1.3C: Physically informed cornering resistance (induced tire scrub + traction-circle sharing)
    cornerDragDemandStart: 22.0, // Centripetal lateral demand below which gentle corners incur zero drag
    cornerDragRate: 9.5,         // Induced longitudinal tire-scrub decel at peak cornering load (units/s^2)
    cornerSlideDragRate: 6.5,    // Extra scrub decel from active lateral slip (slideFactor)
    cornerAccelShare: 0.42,      // Traction-circle longitudinal accel reduction under peak cornering load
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
    // Stage 8.1: AI Racing Intelligence (cornering, traffic awareness, overtaking, boost/ramp/recovery)
    brakeDecel: 28.0,           // Controlled AI corner/traffic braking deceleration (units/sec^2)
    cornerLatAccel: 21.5,       // Stage 4.1.4: Calibrated to post-4.1.3C player cornering resistance (was 28.0)
    cornerMinSpeedFactor: 0.46, // Floor fraction of bot.maxSpeed in tight hairpins (stays competitive)
    cornerApexBiasFraction: 0.20, // Subtle inside-apex racing line bias on significant bends
    cornerCurvatureThreshold: 0.008, // Curvature below which track is treated as straight
    sharpCornerCurvature: 0.022, // Curvature threshold considered a sharp corner (e.g. boost avoidance)
    trafficLookAhead: 36.0,     // Forward traffic scan distance (world units)
    trafficSideRange: 7.0,      // Longitudinal window for side-by-side car detection
    laneClearWidth: 4.3,        // Minimum lateral clearance needed to pass a car cleanly
    maxLateralSpeed: 7.2,       // Max smooth lateral lane-change speed (units/sec; prevents abrupt snaps)
    laneCommitDuration: 0.85,   // Minimum hold time after choosing a passing lane (prevents oscillation)
    overtakeClearDist: 6.5,     // Distance ahead of passed car before returning to racing line
    overtakeClearGrace: 0.55,   // Brief hold after clearing before gliding back to preferred lane
    overtakeMaxDuration: 4.5,   // Max time spent on a stalled pass attempt before re-evaluating
    boostCaptureExtra: 2.0,     // Extra lateral reach for a clear boost pad during an active overtake
    rampCommitDist: 12.0,       // Distance before ramp where lane changes freeze to ensure clean takeoff
    stuckSpeedThreshold: 4.5,   // Below this grounded speed counts toward stuck detection
    stuckTriggerTime: 1.6,      // Seconds stalled before triggering deliberate bot recovery
    offPathTriggerTime: 1.2,    // Seconds trapped outside safe asphalt before recovery
    recoveryDuration: 1.05,     // Deliberate recovery maneuver duration (seconds)
    recoveryCooldown: 3.0,      // Cooldown between bot recoveries (seconds)
    // Stage 8.2 - 8.5: Final Calibrated Race Difficulty & AI Personality Profiles (AI TUNING FROZEN)
    defaultDifficulty: 'medium',
    difficulties: {
      easy: {
        label: 'Easy',
        paceMin: 0.82,               // Bounded race-pace band (strictly <= 1.0 of CONFIG.maxSpeed)
        paceMax: 0.895,
        accelScale: 0.82,            // Fraction of player accelRate (21.3u/s^2; <= 26.0)
        cornerConfidence: 0.84,      // Slightly more competent cautious cornering
        cornerExitLerp: 4.5,         // Slightly less hesitation on clear corner exits
        brakeMarginScale: 1.32,      // Earlier braking before bends
        lookaheadScale: 0.86,        // Slightly shorter corner anticipation
        apexEfficiency: 0.50,        // Less efficient racing-line apex usage
        trafficReactionScale: 0.78,  // Slightly slower traffic scan & lane responsiveness
        overtakeReadiness: 0.82,     // Minor improvement to overtaking; still yields readily
        boostSkill: 0.72,            // Slightly better boost timing
        rampSkill: 0.78,             // More cautious ramp alignment
        recoverySpeed: 0.84,         // Slightly slower recovery settling
        mistakeRate: 0.18,           // Believable forgiving driving errors
        mistakeSeverity: 0.95,       // Moderate line drift / throttle hesitation during mistakes
      },
      medium: {
        label: 'Medium',
        paceMin: 0.94,               // Balanced competitive pace (41.4-43.5u/s; strictly < player 44.0)
        paceMax: 0.988,
        accelScale: 0.985,           // Strong corner exits (25.6u/s^2; <= player 26.0)
        cornerConfidence: 1.22,      // Confident cornering momentum (~34.2u/s^2 < player 38.0 grip)
        cornerExitLerp: 10.2,        // Crisp corner-exit acceleration
        brakeMarginScale: 0.70,      // Less unnecessary braking on clear track
        lookaheadScale: 1.16,        // Anticipates consecutive corners cleanly
        apexEfficiency: 1.40,        // Efficient inside-apex racing lines
        trafficReactionScale: 1.16,  // Crisp traffic awareness & lane selection
        overtakeReadiness: 1.30,     // Confident overtaking & strong follow-through
        boostSkill: 1.32,            // Effective strategic boost pad usage
        boostPowerScale: 1.09,       // ~92.6% of player's boost bonus (<= 1.0x player boost)
        rampSkill: 1.15,             // Clean ramp approach & utilization
        recoverySpeed: 1.15,         // Crisp recovery
        mistakeRate: 0.025,          // Occasional believable minor mistakes
        mistakeSeverity: 0.32,       // Mild mistake magnitude
      },
      hard: {
        label: 'Hard',
        paceMin: 1.010,              // Serious arcade challenge (44.4-46.4u/s; bounded +5.4% cap)
        paceMax: 1.054,
        accelScale: 1.06,            // Punchy corner exits (27.6u/s^2; bounded +6% cap)
        cornerConfidence: 1.44,      // Skilled drift-equivalent cornering (~40.3-41.5u/s^2 bounded)
        cornerExitLerp: 13.9,        // Consistent, immediate corner-exit power delivery
        brakeMarginScale: 0.50,      // Late, laser-precise braking without losing control
        lookaheadScale: 1.32,        // Early anticipation across consecutive bends
        apexEfficiency: 1.70,        // Tight inside-apex racing lines
        trafficReactionScale: 1.32,  // Fast traffic reactions & decisive gap exploitation
        overtakeReadiness: 1.54,     // Assertive overtaking follow-through & position pressure
        boostSkill: 1.60,            // High-value boost pad timing & utilization
        boostPowerScale: 1.176,      // Full 1.0x parity with player's +15.0 boost bonus (no cheat)
        rampSkill: 1.30,             // Optimal ramp lines & congestion bypass
        recoverySpeed: 1.35,         // Crisp recovery from minor disruptions
        mistakeRate: 0.0016,         // Strong consistency across all 3 laps
        mistakeSeverity: 0.08,       // Minimal disruption on rare errors
      },
      elite: {
        label: 'Elite',
        paceMin: 1.038,              // Top-tier skilled rival pace (45.7-47.5u/s; bounded +8.0% cap)
        paceMax: 1.080,
        accelScale: 1.08,            // Crisp corner-exit drive (28.1u/s^2; bounded +8% cap)
        cornerConfidence: 1.54,      // Skilled apex/sweeper mastery (bounded <= 43.2; still brakes hairpins)
        cornerExitLerp: 15.6,        // Immediate exit throttle once road opens
        brakeMarginScale: 0.44,      // Precise late braking without missing corners
        lookaheadScale: 1.36,        // Early multi-corner anticipation
        apexEfficiency: 1.86,        // Disciplined inside-apex line usage within track bounds
        trafficReactionScale: 1.40,  // Early blocked-lane detection & pileup avoidance
        overtakeReadiness: 1.66,     // Deliberate, assertive overtakes & sustained battles
        boostSkill: 1.74,            // Strategic boost utilization on clear straights & passes
        boostPowerScale: 1.176,      // Strict 1.0x parity with player boost bonus (zero boost cheat)
        rampSkill: 1.38,             // Disciplined ramp lineup & congestion avoidance
        recoverySpeed: 1.42,         // Efficient recovery (zero progress shortcuts)
        mistakeRate: 0.0008,         // Surgical consistency across all laps
        mistakeSeverity: 0.05,       // Minimal disruption on rare errors
        weaveDampen: 0.30,           // Eliminates unnecessary lateral wiggle for purposeful lines
        boostTrafficSafety: 1.35,    // Avoids boosting directly into traffic ahead of pad exit
        trailBrakeBlend: 0.16,       // Smooth trail-braked momentum through medium/sweeping bends
      },
    },
    personalities: {
      aggressive: {
        label: 'Aggressive',
        overtakeThreshold: 0.35,     // Actively challenges for position with small speed edge
        gapTightness: 0.88,          // Contests tight-but-safe passing gaps
        commitDurationScale: 1.35,   // Sustained wheel-to-wheel battle commitment
        returnGraceScale: 0.80,      // Tucks back onto racing line promptly after clearing
        yieldCaution: 0.78,          // Holds ground in battles instead of backing off early
        defendStrength: 0.90,        // Actively defends racing line against passes
        cornerRisk: 1.06,            // Confident corner entry
        brakeMarginScale: 0.88,      // Late braking into corners
        lateralAssertiveness: 1.18,  // Assertive (still bounded) lane changes
        boostOpportunism: 1.28,      // Uses boosts to pressure opponents & complete passes
        rampAffinity: 1.12,          // Eager to use clear ramps
        mistakeBias: 1.05,           // Slight extra risk of minor errors
        contactAggression: 1.20,     // Willing to contest door-to-door space within safety limits
        passSideBias: 'inside',      // Prefers inside / apex passing side when viable
      },
      balanced: {
        label: 'Balanced',
        overtakeThreshold: 0.85,     // Intelligent passing when favorable
        gapTightness: 0.98,          // Sensible clearance envelope
        commitDurationScale: 1.05,   // Steady lane commitment
        returnGraceScale: 1.00,      // Standard post-pass grace hold
        yieldCaution: 0.96,          // Balanced yielding
        defendStrength: 0.42,        // Reasonable position defense
        cornerRisk: 1.00,            // Baseline corner confidence
        brakeMarginScale: 1.00,      // Baseline braking margin
        lateralAssertiveness: 1.02,  // Smooth baseline lane transitions
        boostOpportunism: 1.04,      // Efficient boost usage
        rampAffinity: 1.00,          // Balanced ramp approach
        mistakeBias: 1.00,           // Baseline error rate
        contactAggression: 0.95,     // Avoids unnecessary contact while staying competitive
        passSideBias: 'nearest',     // Prefers minimal lateral travel when clear
      },
      defensive: {
        label: 'Defensive',
        overtakeThreshold: 1.65,     // Overtakes when opportunity is clearly favorable
        gapTightness: 1.16,          // Requires wider, safer passing clearance
        commitDurationScale: 0.88,   // Cautious commitment; avoids reckless duels
        returnGraceScale: 1.25,      // Extra clearance before returning after a pass
        yieldCaution: 1.18,          // Avoids reckless contact when boxed in
        defendStrength: 1.15,        // Strongly protects racing line & makes passing hard
        cornerRisk: 0.94,            // Smooth, safe cornering speed
        brakeMarginScale: 1.12,      // Earlier, steadier corner braking
        lateralAssertiveness: 0.84,  // Smooth, predictable defensive positioning
        boostOpportunism: 0.88,      // Uses boost mainly on clear straights / to hold position
        rampAffinity: 0.88,          // Skips marginal ramps
        mistakeBias: 0.70,           // Fewer unforced mistakes
        contactAggression: 0.72,     // Avoids initiating reckless contact
        passSideBias: 'widest',      // Prefers side with widest clearance from traffic/edges
      },
      reckless: {
        label: 'Reckless',
        overtakeThreshold: 0.20,     // Eagerly attempts high-risk overtakes & late lunges
        gapTightness: 0.82,          // Accepts narrow (still physically safe) gaps
        commitDurationScale: 1.24,   // Commits boldly to opportunistic passes
        returnGraceScale: 0.72,      // Cuts back promptly after clearing
        yieldCaution: 0.74,          // Reluctant to lift unless completely boxed in
        defendStrength: 0.50,        // Late defensive blocks & attack-first mindset
        cornerRisk: 1.10,            // Pushes corner entry & brakes very late
        brakeMarginScale: 0.80,      // Late braking
        lateralAssertiveness: 1.24,  // Quickest safe lateral maneuvers
        boostOpportunism: 1.35,      // Opportunistic boost chasing (tolerates moderate bends)
        rampAffinity: 1.20,          // Loves hitting ramps
        mistakeBias: 1.65,           // Occasionally misjudges corner entry or gaps & recovers
        contactAggression: 1.30,     // Higher risk of door-to-door bumps while contesting space
        passSideBias: 'opportunistic', // Takes first open gap aggressively
      },
    },
    // Stage 8.3 / 8.3.1: Lightweight deterministic vehicle-to-vehicle contact interaction constants
    botContact: {
      longHalf: 4.1,                 // Longitudinal car contact envelope (world units)
      latHalf: 2.35,                 // Lateral car contact envelope (world units)
      cooldown: 0.24,                // Anti-jitter cooldown between collision impulses (seconds)
      maxSepStep: 0.42,              // Max per-frame lateral depenetration step (no teleporting)
      maxLatImpulse: 9.6,            // Cap on lateral displacement velocity from bumps (units/sec)
      latDamping: 6.2,               // Smooth exponential decay rate for contact lateral velocity
      sideBumpBase: 4.2,             // Base lateral bump impulse on side-to-side contact
      sideSpeedLoss: 0.045,          // Controlled momentum scrub on side contact (~4.5%)
      rearSpeedLoss: 0.12,           // Trailing car speed scrub on rear-end contact (~12%)
      playerPushScale: 8.8,          // Bot lateral reaction scale when bumped by player
      contactRollMax: 0.14,          // Brief visual chassis roll jolt on bot impact (radians)
      contactRollDamping: 8.5,       // Quick visual roll settle rate
    },
  },

  // Stage 4 / 8.3.1: Refined momentum-aware collision response & tiered impact feedback
  collision: {
    radius: 2.45,             // World-space center-to-center contact radius (~car width/length blend)
    pillarRadius: 1.45,       // Contact radius against start/finish arch pillars (outside curbs)
    minSpeedLoss: 0.03,       // Minor glancing contact loses minimal forward speed (~3%)
    maxSpeedLoss: 0.34,       // Heavy head-on impact causes meaningful speed loss (~34%)
    restitution: 0.28,        // Controlled normal deflection (no pinball bounce)
    maxDeflectSpeed: 10.5,    // Cap on deflection velocity so car stays controllable
    lightThreshold: 0.06,     // Minimum severity for light contact feedback
    mediumThreshold: 0.24,    // Severity threshold for medium impact (shake + sparks + tire smoke)
    heavyThreshold: 0.55,     // Severity threshold for heavy impact (strong punch + full sparks/smoke)
    lightShakeAmp: 0.055,     // Subtle tactile bump shake on light contact
    lightShakeDuration: 0.11, // Brief duration for light bump shake (seconds)
    mediumShakeAmp: 0.20,     // Clear, brief camera shake amplitude for medium impacts
    mediumShakeDuration: 0.18,// Short duration for medium shake (seconds)
    heavyShakeAmp: 0.46,      // Punchy short camera shake amplitude for heavy impacts
    heavyShakeDuration: 0.26, // Quick-decay duration for heavy shake (seconds)
    feedbackCooldown: 0.28,   // Anti-spam cooldown between feedback bursts (depenetration always active)
    feedbackIntensity: 1.0,   // Global collision feedback intensity scale (dev F4 tunable)
    smokeThreshold: 0.22,     // Minimum impact severity to spawn collision tire-scrub smoke
    skidMaxAge: 8.0,          // Natural skid-mark fade/aging lifetime (seconds)
  },

  // Stage 8.6 / 4.3.1B: Visual race-feel FX tunables & pool limits (strictly visual, zero physics impact)
  fx: {
    maxSkidQuads: 360,         // Fixed ring buffer for player + bot rear tire marks (1 draw call)
    maxSparks: 96,             // Fixed pool for collision sparks & boost activation bursts (0/1 draw call)
    maxSmoke: 180,             // Fixed unified pool for textured drift/brake smoke & grass/landing dust (0/1 draw call)
    skidIntensity: 1.0,        // Overall skid mark opacity multiplier (dev F4 tunable)
    skidMaxAge: 11.5,          // Natural skid mark fade-out lifetime (seconds)
    skidFadeWindow: 3.2,       // Final fade-out window before quad recycling (seconds)
    skidMinSlide: 0.18,        // Minimum slideFactor to emit asphalt/curb tire marks
    skidMinSpeed: 7.5,         // Minimum forward speed (u/s) for tire marks
    skidBrakeHoldMin: 0.24,    // Sustained braking time (s) for heavy-braking scrub marks
    skidBrakeSpeedMin: 18.0,   // Minimum speed (u/s) for straight heavy-braking scrub marks
    driftSmokeRate: 1.0,       // Drift/tire smoke emission multiplier (dev F4 tunable)
    smokeLifetime: 1.00,       // Base drift tire smoke lifetime (seconds; 0.85..1.20s effective)
    grassDustRate: 9.0,        // Restrained grass/off-road dust puffs per second at speed
    botSkidCurvThreshold: 22.0,// Curvature * speed^2 threshold for genuine bot cornering scrub
    botSmokeDistMax: 95.0,     // Max distance from player to emit bot tire smoke (perf budget)
    boostTrailIntensity: 1.0,  // Active 3D boost trail & glow intensity multiplier (dev F4 tunable)
    highSpeedRumbleAmp: 0.0085,// Subtle camera micro-vibration near top speed / boost (dev F4 tunable)
    highSpeedRumbleFreq: 54,   // High-speed road-feel vibration frequency (rad/sec)
    highSpeedLinesMax: 0.08,   // Ultra-subtle peripheral speed lines at >88% top speed (without boost)
  },

  // Camera rig (follows CAR position & heading; offsets in car-local space where car faces -Z)
  camera: {
    chase: {
      offset: { x: 0, y: 2.25, z: 4.25 }, // Micro-tuned closer arcade chase framing (was 4.55)
      lookAhead: 13.5,                    // Aim smoothly down the road so car sits in lower-middle of screen
      posLerp: 12.8,                      // Crisp, connected chase follow without lag or snapping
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
    // Mobile-only chase framing: on small landscape viewports the player car
    // occupies less of the screen, so the chase camera sits slightly closer.
    // Desktop (1920x1080) and non-chase modes are unaffected.
    chaseMobileOffsetZ: 2.3,              // Closer chase distance on small mobile landscape (was 3.0)
    chaseMobileMaxHeight: 540,            // Viewport height at/below which mobile chase framing applies
    // Mobile-only camera profile (landscape, small viewports only).
    // Desktop (1920x1080) and non-chase modes are unaffected.
    chaseMobileFovMax: 66,                // Mobile max speed vertical FOV (desktop reaches 73)
    chaseMobileBoostFovBonus: 4,          // Mobile boost-pad FOV bonus (desktop 8)
    chaseMobileLookAhead: 14,             // Mobile look-ahead distance (desktop 13.5)
    chaseMobileOffsetY: 1.75,             // Mobile camera height, closer to trunk (desktop 2.38)
    hood: {
      offset: { x: 0, y: 1.15, z: -0.5 }, // Mounted at the hood looking forward
      lookAhead: 20,                      // Distance ahead along car heading
      posLerp: 32,                        // Tight follow in hood mode
      lookLerp: 26,                       // Tight look-target in hood mode
      maxRoll: 0.08,                      // Stronger roll from yaw rate in hood mode (radians)
    },
    baseFov: 59,             // Phase 4.4.2: Tighter base FOV for stronger car presence (was 62)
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
      accelPullback: 0.34,      // Subtle backward camera pull during acceleration (was 0.42)
      brakePushIn: 0.32,        // Subtle forward camera shift during braking (units)
      highSpeedPullback: 0.38,  // Progressive extra chase distance near top speed (was 0.48)
      lateralShift: 0.48,       // Smooth lateral shift from actual cornering force (units)
      driftShift: 0.55,         // Smooth extra lateral shift during genuine drift slip (units)
      cornerLean: 0.018,        // Subtle extra roll lean from lateral G / drift (radians)
      responseLerp: 6.5,        // Smooth frame-rate-independent dynamic offset settling rate
      hoodScale: 0.14,          // Restrained scaling factor for hood-cam dynamic motion
      maxLongForward: 0.45,     // Hard bound on forward longitudinal offset (prevents car clipping)
      maxLongBack: 0.78,        // Hard bound on backward longitudinal offset (was 0.95)
      maxLateral: 0.95,         // Hard bound on combined cornering + drift lateral offset
    },
  },

  // Finish confetti (capped 2D canvas effect for top 3 only)
  confetti: {
    maxParticles: 72,
    duration: 4.0,
    colors: ['#F8C808', '#0888F8', '#FFFFFF', '#FF4D6D', '#39FF9E', '#FF9F1C'],
  },

  // Renderer & daytime world palette (Stage 4.2.6: warm sun key + cool sky fill + rim + atmospheric fog)
  maxDpr: 1.5,
  world: {
    skyColor: 0x7ec0f5,
    fogNear: 155,
    fogFar: 560,
    asphalt: '#787c8a',
    curbRed: '#E53935',
    grassLit: '#76CC44',
    grassShade: '#56A632',
    playerCarColor: 0x0868f8,
    lighting: {
      toneMappingExposure: 1.135,
      keyColor: 0xfff3dc,
      keyIntensity: 2.22,
      keyPosition: [178, 132, 102],
      fillSkyColor: 0xaed8ff,
      fillGroundColor: 0x669652,
      fillIntensity: 0.84,
      rimColor: 0xa6d6ff,
      rimIntensity: 0.42,
      rimPosition: [-165, 72, -130],
    },
  },
};
