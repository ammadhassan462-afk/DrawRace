/**
 * Central tunable gameplay, track, and camera constants for Track Racer.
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

  // Driving physics & feel
  maxSpeed: 58,             // Top on-road speed in world units/sec (~180 KM/H arcade display)
  speedToKmh: 3.1,          // Display multiplier from world units/sec to KM/H
  acceleration: 24,         // Auto-acceleration rate (world units/sec^2)
  offRoadDecel: 36,         // Deceleration rate when coasting down onto off-road cap
  offRoadSpeedFactor: 0.6,  // Max speed multiplier when |lateralOffset| > roadHalfWidth
  steerRate: 13.5,          // Lateral steering speed (world units/sec)
  steerSmoothing: 12,       // Exponential smoothing factor for steering input
  carMaxYaw: 0.22,          // Max visual yaw angle (radians) of car mesh into steering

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
  },
};
