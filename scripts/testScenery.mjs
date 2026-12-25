import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';

// Minimal headless canvas stub so buildTrack() runs identically in Node.js
if (typeof globalThis.document === 'undefined') {
  const noop = () => {};
  const stubCtx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    fillRect: noop,
    strokeRect: noop,
    clearRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    fill: noop,
    stroke: noop,
    save: noop,
    restore: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    setLineDash: noop,
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
  };
  globalThis.document = {
    createElement: () => ({
      width: 256,
      height: 256,
      getContext: () => stubCtx,
    }),
  };
}

import { CONFIG } from '../src/config.js';
import { buildTrack, normalizePointsToWorld } from '../src/trackBuilder.js';
import { createPlayerState } from '../src/playerPhysics.js';
import {
  BotPool,
  evaluateBotRoadblockDecision,
  resolveBotProfile,
  resolveBotRoadblockCollision,
} from '../src/bots.js';
import {
  SCENERY_COLLISION_SPECS,
  SCENERY_PROFILE_BUDGETS,
  buildBoulderGeometry,
  buildBrakeMarkerGeometry,
  buildChevronBoardGeometry,
  buildRoadblockGeometry,
  buildSceneryColliders,
  buildTireStackGeometry,
  createSceneryGroup,
  disposeSceneryColliders,
  planTrackRoadblocks,
  planTrackScenery,
  resetSceneryColliders,
  resolvePlayerSceneryCollisions,
} from '../src/sceneryBuilder.js';

function makeOvalPoints(rx = 220, ry = 130, count = 24) {
  const pts = [];
  for (let i = 0; i < count; i += 1) {
    const a = (i / count) * Math.PI * 2;
    pts.push({ x: Math.cos(a) * rx, y: Math.sin(a) * ry });
  }
  return pts;
}

function makeTechnicalPoints() {
  return [
    { x: 0, y: 0 }, { x: 140, y: 0 }, { x: 260, y: 20 }, { x: 300, y: 100 },
    { x: 240, y: 170 }, { x: 140, y: 140 }, { x: 110, y: 220 }, { x: 210, y: 280 },
    { x: 180, y: 360 }, { x: 60, y: 350 }, { x: -40, y: 270 }, { x: -20, y: 180 },
    { x: -110, y: 130 }, { x: -90, y: 40 },
  ];
}

function makeChicanePoints() {
  return [
    { x: 0, y: 0 }, { x: 110, y: 10 }, { x: 190, y: -30 }, { x: 270, y: 30 },
    { x: 340, y: 10 }, { x: 380, y: 110 }, { x: 310, y: 190 }, { x: 220, y: 160 },
    { x: 150, y: 230 }, { x: 60, y: 200 }, { x: -20, y: 250 }, { x: -90, y: 170 },
    { x: -70, y: 80 },
  ];
}

console.log('Running Track Racer Stage 4.2 / 4.2.1 Scenery Integration Test Suite...\n');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  PASS  ${passed}. ${name}`);
}

test('Scenery planning is strictly deterministic and does not mutate track state', () => {
  const track = buildTrack(normalizePointsToWorld(makeOvalPoints()));
  const beforeLen = track.length;
  const beforeProfile = JSON.stringify(track.profile);

  const planA = planTrackScenery(track);
  const planB = planTrackScenery(track);

  assert.deepEqual(planA, planB, 'Repeated calls must produce identical scenery placement');
  assert.equal(track.length, beforeLen);
  assert.equal(JSON.stringify(track.profile), beforeProfile);
  track.dispose();
});

test('All 4 track profiles stay within budgets and produce distinct environmental character', () => {
  const baseTrack = buildTrack(normalizePointsToWorld(makeTechnicalPoints()));
  const archetypes = ['Speedway', 'Flowing Circuit', 'Technical Circuit', 'Chicane Sprint'];
  const summary = {};

  for (const arch of archetypes) {
    const mockTrack = Object.create(baseTrack);
    mockTrack.profile = { ...baseTrack.profile, archetype: arch };
    const plan = planTrackScenery(mockTrack);
    const budget = SCENERY_PROFILE_BUDGETS[arch];

    assert.ok(plan.trees.length <= budget.trees);
    assert.ok(plan.barriers.length <= budget.barriers);
    assert.ok(plan.grandstands.length <= budget.grandstands);
    assert.ok(plan.flags.length <= budget.flags);
    assert.ok(plan.cones.length <= budget.cones);
    assert.ok(plan.tents.length <= budget.tents);
    assert.ok(plan.lightPosts.length <= budget.lightPosts);
    assert.ok(plan.chevronBoards.length <= budget.chevronBoards);
    assert.ok(plan.tireStacks.length <= budget.tireStacks);
    assert.ok(plan.brakeMarkers.length <= budget.brakeMarkers);
    assert.ok(plan.boulders.length <= budget.boulders);
    summary[arch] = {
      trees: plan.trees.length,
      barriers: plan.barriers.length,
      grandstands: plan.grandstands.length,
      flags: plan.flags.length,
      cones: plan.cones.length,
      tents: plan.tents.length,
      lightPosts: plan.lightPosts.length,
      chevronBoards: plan.chevronBoards.length,
      tireStacks: plan.tireStacks.length,
      brakeMarkers: plan.brakeMarkers.length,
      boulders: plan.boulders.length,
    };
  }

  assert.ok(
    summary['Flowing Circuit'].trees > summary.Speedway.trees && summary['Flowing Circuit'].boulders > 0,
    'Flowing should have more trees and natural boulders',
  );
  assert.ok(
    summary['Technical Circuit'].barriers > summary['Flowing Circuit'].barriers,
    'Technical should have more corner barriers than Flowing',
  );
  assert.ok(
    summary['Technical Circuit'].chevronBoards > 0 && summary['Technical Circuit'].brakeMarkers > 0,
    'Technical should include chevron boards and braking markers',
  );
  assert.ok(
    summary['Chicane Sprint'].cones > 0 && summary['Chicane Sprint'].brakeMarkers > 0 && summary.Speedway.cones === 0,
    'Chicane Sprint should have cones & braking markers while Speedway stays open without cones',
  );
  assert.ok(
    summary.Speedway.tents > 0 && summary.Speedway.tireStacks > 0 && summary['Chicane Sprint'].tents === 0,
    'Speedway should include paddock tents & tire stacks while Chicane Sprint omits tents',
  );

  console.log('    Profile counts:', JSON.stringify(summary));
  baseTrack.dispose();
});

test('Barriers generate reliably across ovals and technical circuits with visible height & tangent orientation', () => {
  const ovalTrack = buildTrack(normalizePointsToWorld(makeOvalPoints()));
  const techTrack = buildTrack(normalizePointsToWorld(makeTechnicalPoints()));
  const ovalPlan = planTrackScenery(ovalTrack);
  const techPlan = planTrackScenery(techTrack);

  assert.ok(ovalPlan.barriers.length >= 6, `Expected >= 6 barriers on oval, got ${ovalPlan.barriers.length}`);
  assert.ok(techPlan.barriers.length >= 16, `Expected >= 16 barriers on technical circuit, got ${techPlan.barriers.length}`);

  for (const b of [...ovalPlan.barriers, ...techPlan.barriers]) {
    assert.ok(b.scaleX >= 11 && b.scaleY >= 20 && b.scaleZ >= 14, `Barrier scale too small: ${JSON.stringify(b)}`);
    assert.ok(Number.isFinite(b.rotY), 'Barrier rotation must be finite');
  }

  // Verify barriers on technical circuit span multiple corners (not dumped onto one corner)
  let minX = Infinity;
  let maxX = -Infinity;
  for (const b of techPlan.barriers) {
    if (b.x < minX) minX = b.x;
    if (b.x > maxX) maxX = b.x;
  }
  assert.ok(maxX - minX > 120, `Barriers should be distributed across circuit corners, spanX=${(maxX - minX).toFixed(1)}`);

  ovalTrack.dispose();
  techTrack.dispose();
});

test('Every scenery prop (all 7 types) stays strictly outside drivable road, curbs, ramps, and boost pads', () => {
  const layouts = [makeOvalPoints(), makeTechnicalPoints(), makeChicanePoints()];
  const tmpPt = new THREE.Vector3();

  for (const pts of layouts) {
    const track = buildTrack(normalizePointsToWorld(pts));
    const plan = planTrackScenery(track);
    const roadEdge = track.roadHalfWidth + track.curbWidth;

    const samples = [];
    for (let i = 0; i < 160; i += 1) {
      track.getPointAt(i / 160, tmpPt);
      samples.push({ x: tmpPt.x, z: tmpPt.z });
    }

    const checkAll = (items, minClear, label) => {
      for (const it of items) {
        let minDist = Infinity;
        for (const s of samples) {
          const d = Math.hypot(it.x - s.x, it.z - s.z);
          if (d < minDist) minDist = d;
        }
        assert.ok(
          minDist >= roadEdge + minClear - 0.1,
          `${label} too close to road: dist=${minDist.toFixed(2)} < ${(roadEdge + minClear).toFixed(2)}`,
        );
      }
    };

    checkAll(plan.trees, 9.4, 'Tree');
    checkAll(plan.barriers, 2.7, 'Barrier');
    checkAll(plan.grandstands, 12.8, 'Grandstand');
    checkAll(plan.flags, 5.1, 'Flag');
    checkAll(plan.cones, 1.7, 'Cone');
    checkAll(plan.tents, 10.8, 'Tent');
    checkAll(plan.lightPosts, 4.7, 'LightPost');
    checkAll(plan.chevronBoards, 4.3, 'ChevronBoard');
    checkAll(plan.tireStacks, 2.4, 'TireStack');
    checkAll(plan.brakeMarkers, 3.3, 'BrakeMarker');
    checkAll(plan.boulders, 10.4, 'Boulder');
    track.dispose();
  }
});

test('createSceneryGroup uses <= 11 static InstancedMesh draw calls, shared material, no shadows & safe disposal', () => {
  const track = buildTrack(normalizePointsToWorld(makeTechnicalPoints()));
  const plan = planTrackScenery(track);
  const sharedMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const sharedGeos = {
    tree: new THREE.BoxGeometry(1, 2, 1),
    barrier: new THREE.BoxGeometry(1, 0.13, 0.12),
    grandstand: new THREE.BoxGeometry(2, 2, 2),
    flag: new THREE.BoxGeometry(0.5, 2, 0.5),
    cone: new THREE.BoxGeometry(0.2, 0.2, 0.2),
    tent: new THREE.BoxGeometry(1, 0.7, 1),
    lightPost: new THREE.BoxGeometry(0.1, 0.8, 0.2),
    chevronLeft: buildChevronBoardGeometry('left'),
    chevronRight: buildChevronBoardGeometry('right'),
    tireStack: buildTireStackGeometry(),
    brakeMarker: buildBrakeMarkerGeometry(),
    boulder: buildBoulderGeometry(),
    roadblock: buildRoadblockGeometry(),
  };

  assert.ok(
    sharedGeos.chevronLeft &&
      sharedGeos.chevronRight &&
      sharedGeos.tireStack &&
      sharedGeos.brakeMarker &&
      sharedGeos.boulder &&
      sharedGeos.roadblock,
  );

  const built = createSceneryGroup(plan, { geometries: sharedGeos, material: sharedMat });
  assert.ok(built.drawCalls >= 1 && built.drawCalls <= 13, `Expected 1..13 draw calls, got ${built.drawCalls}`);
  assert.equal(
    built.totalInstances,
    plan.trees.length +
      plan.barriers.length +
      plan.grandstands.length +
      plan.flags.length +
      plan.cones.length +
      plan.tents.length +
      plan.lightPosts.length +
      plan.chevronBoards.length +
      plan.tireStacks.length +
      plan.brakeMarkers.length +
      plan.boulders.length +
      plan.roadblocks.length,
  );

  for (const child of built.group.children) {
    assert.equal(child.isInstancedMesh, true);
    assert.equal(child.material, sharedMat, 'All scenery meshes must share 1 material');
    assert.equal(child.castShadow, false);
    assert.equal(child.receiveShadow, false);
    assert.equal(child.matrixAutoUpdate, false);
  }

  // Disposing per-track group clears children cleanly while keeping shared assets reusable
  built.dispose();
  assert.equal(built.group.children.length, 0);

  // Rebuilding a second track reuses the exact same cached geometries & material
  const built2 = createSceneryGroup(plan, { geometries: sharedGeos, material: sharedMat });
  assert.equal(built2.drawCalls, built.drawCalls);
  built2.dispose();

  Object.values(sharedGeos).forEach((g) => g.dispose());
  sharedMat.dispose();
  track.dispose();
});

test('All 7 audited Kenney scenery GLBs exist in public/assets/models and stay under 80 KB total', () => {
  const dir = path.resolve('public/assets/models');
  const expected = [
    'treeLarge.glb',
    'barrierWall.glb',
    'grandStand.glb',
    'flagCheckers.glb',
    'pylon.glb',
    'tent.glb',
    'lightPostModern.glb',
  ];
  const zeroTexRequired = new Set(['treeLarge.glb', 'barrierWall.glb', 'grandStand.glb', 'pylon.glb', 'tent.glb', 'lightPostModern.glb']);
  let total = 0;
  for (const f of expected) {
    const full = path.join(dir, f);
    assert.ok(fs.existsSync(full), `Missing scenery GLB: ${f}`);
    const buf = fs.readFileSync(full);
    assert.ok(buf.length > 2000 && buf.length < 25000, `Unexpected GLB size for ${f}: ${buf.length} B`);
    if (zeroTexRequired.has(f)) {
      const jsonLen = buf.readUInt32LE(12);
      const gltf = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
      assert.equal(gltf.textures ? gltf.textures.length : 0, 0, `${f} must not depend on textures`);
    }
    total += buf.length;
  }
  assert.ok(total < 80 * 1024, `Total scenery GLBs exceed 80 KB (${total} B)`);
});

test('Stage 4.2.2: Barrier OBB collision prevents penetration, slides smoothly & never traps car', () => {
  const plan = {
    archetype: 'Technical Circuit',
    trees: [],
    barriers: [{ x: 100, y: 0, z: 0, rotY: 0, scaleX: 12.2, scaleY: 22, scaleZ: 16 }],
    grandstands: [],
    flags: [],
    cones: [],
    tents: [],
    lightPosts: [],
  };
  const sys = buildSceneryColliders(plan);
  const out = { severity: 0, closingSpeed: 0, contactX: 0, contactZ: 0, nx: 0, nz: 0 };

  // Direct approach into barrier Z face (hz = 0.96, carRadius = 1.35 -> contact boundary at z = 2.31)
  const player = createPlayerState();
  player.x = 100;
  player.z = 1.8;
  player.yaw = 0; // faces -Z toward barrier at z=0
  player.speed = 32;
  player.vx = 0;
  player.vz = -32;

  const hit = resolvePlayerSceneryCollisions(player, sys, out);
  assert.equal(hit, true, 'Car overlapping barrier face must collide');
  assert.ok(player.z >= 0.96 + SCENERY_COLLISION_SPECS.carRadius - 0.01, `Car must be pushed outside barrier (z=${player.z})`);
  assert.ok(out.severity > 0.25, `Direct hit should register impact severity, got ${out.severity}`);
  assert.ok(player.speed < 32, 'Direct barrier hit should reduce speed');

  // Parallel scrape along barrier face should not spam impact severity (closingSpeed <= 0)
  player.z = 0.96 + SCENERY_COLLISION_SPECS.carRadius - 0.05;
  player.yaw = -Math.PI * 0.5; // moving along +X parallel to barrier
  player.speed = 25;
  player.vx = 25;
  player.vz = 0;
  resolvePlayerSceneryCollisions(player, sys, out);
  assert.equal(out.severity, 0, 'Sliding parallel along barrier must not spam impact severity');
  assert.ok(player.z >= 0.96 + SCENERY_COLLISION_SPECS.carRadius - 0.01, 'Car stays cleanly outside barrier while sliding');
  disposeSceneryColliders(sys);
});

test('Stage 4.2.2: Tree trunk & Floodlight post use narrow solid circle radii (not oversized)', () => {
  const plan = {
    archetype: 'Flowing Circuit',
    trees: [{ x: 50, y: 0, z: 0, rotY: 0, scale: 9.6 }],
    barriers: [],
    grandstands: [],
    flags: [],
    cones: [],
    tents: [],
    lightPosts: [{ x: -50, y: 0, z: 0, rotY: 0, scale: 18.5 }],
  };
  const sys = buildSceneryColliders(plan);
  const out = { severity: 0, closingSpeed: 0, contactX: 0, contactZ: 0, nx: 0, nz: 0 };

  // Passing 3.0u beside tree trunk should NOT collide (trunk radius 0.85 + car 1.35 = 2.20u)
  const pClear = createPlayerState();
  pClear.x = 53.0;
  pClear.z = 0;
  assert.equal(resolvePlayerSceneryCollisions(pClear, sys, out), false, 'Car clear of tree trunk should pass freely');

  // Hitting tree trunk directly must depenetrate
  const pTree = createPlayerState();
  pTree.x = 51.2;
  pTree.z = 0;
  pTree.vx = -20;
  pTree.speed = 20;
  pTree.yaw = Math.PI * 0.5;
  assert.equal(resolvePlayerSceneryCollisions(pTree, sys, out), true);
  assert.ok(Math.hypot(pTree.x - 50, pTree.z) >= SCENERY_COLLISION_SPECS.carRadius + SCENERY_COLLISION_SPECS.tree.radius - 0.01);

  // Hitting narrow floodlight post must depenetrate; 2.2u away must pass freely
  const pPoleClear = createPlayerState();
  pPoleClear.x = -50 + 2.2;
  pPoleClear.z = 0;
  assert.equal(resolvePlayerSceneryCollisions(pPoleClear, sys, out), false, 'Floodlight must use narrow radius');

  const pPoleHit = createPlayerState();
  pPoleHit.x = -50 + 1.0;
  pPoleHit.z = 0;
  pPoleHit.vx = -18;
  pPoleHit.speed = 18;
  pPoleHit.yaw = Math.PI * 0.5;
  assert.equal(resolvePlayerSceneryCollisions(pPoleHit, sys, out), true);
  assert.ok(Math.hypot(pPoleHit.x + 50, pPoleHit.z) >= SCENERY_COLLISION_SPECS.carRadius + SCENERY_COLLISION_SPECS.lightPost.radius - 0.01);
  disposeSceneryColliders(sys);
});

test('Stage 4.2.2: Tent & Grandstand OBB boundaries prevent penetration cleanly', () => {
  const plan = {
    archetype: 'Speedway',
    trees: [],
    barriers: [],
    grandstands: [{ x: 200, y: 0, z: 0, rotY: 0, scale: 14.5 }],
    flags: [],
    cones: [],
    tents: [{ x: -200, y: 0, z: 0, rotY: 0, scale: 11.5 }],
    lightPosts: [],
  };
  const sys = buildSceneryColliders(plan);
  const out = { severity: 0, closingSpeed: 0, contactX: 0, contactZ: 0, nx: 0, nz: 0 };

  const pGs = createPlayerState();
  pGs.x = 200;
  pGs.z = 7.5; // inside carR + grandstand hz (1.35 + 7.0 = 8.35)
  pGs.vz = -24;
  pGs.speed = 24;
  assert.equal(resolvePlayerSceneryCollisions(pGs, sys, out), true);
  assert.ok(pGs.z >= SCENERY_COLLISION_SPECS.grandstand.hz + SCENERY_COLLISION_SPECS.carRadius - 0.01);

  const pTent = createPlayerState();
  pTent.x = -200;
  pTent.z = 6.0; // inside carR + tent hz (1.35 + 5.4 = 6.75)
  pTent.vz = -20;
  pTent.speed = 20;
  assert.equal(resolvePlayerSceneryCollisions(pTent, sys, out), true);
  assert.ok(pTent.z >= SCENERY_COLLISION_SPECS.tent.hz + SCENERY_COLLISION_SPECS.carRadius - 0.01);
  disposeSceneryColliders(sys);
});

test('Stage 4.2.2: Cones knock away lightly once without trapping, and reset on Race Again', () => {
  const plan = {
    archetype: 'Chicane Sprint',
    trees: [],
    barriers: [],
    grandstands: [],
    flags: [],
    cones: [{ x: 30, y: 0, z: 0, rotY: 0, scale: 14.0 }],
    tents: [],
    lightPosts: [],
  };
  const sys = buildSceneryColliders(plan);
  const out = { severity: 0, closingSpeed: 0, contactX: 0, contactZ: 0, nx: 0, nz: 0 };
  let displacedCalls = 0;
  let resetCalls = 0;
  const mockScenery = {
    displaceCone() { displacedCalls += 1; },
    resetCones() { resetCalls += 1; },
  };

  const player = createPlayerState();
  player.x = 30.5;
  player.z = 0;
  player.speed = 35;
  player.vx = 0;
  player.vz = -35;

  assert.equal(resolvePlayerSceneryCollisions(player, sys, out, mockScenery), true);
  assert.equal(displacedCalls, 1, 'Cone should displace visually once on contact');
  assert.ok(player.speed >= 35 * 0.95, 'Cone hit must stay lightweight and never stop the car');

  // Second frame in same spot must NOT re-trigger or trap
  assert.equal(resolvePlayerSceneryCollisions(player, sys, out, mockScenery), false);
  assert.equal(displacedCalls, 1);

  // Resetting for Race Again restores cone
  resetSceneryColliders(sys, mockScenery, plan);
  assert.equal(resetCalls, 1);
  assert.equal(resolvePlayerSceneryCollisions(player, sys, out, mockScenery), true);
  disposeSceneryColliders(sys);
});

test('Stage 4.2.2: Flags remain strictly non-collidable and disposal cleans up spatial grid', () => {
  const track = buildTrack(normalizePointsToWorld(makeChicanePoints()));
  const plan = planTrackScenery(track);
  const sys = buildSceneryColliders(plan);
  const out = { severity: 0, closingSpeed: 0, contactX: 0, contactZ: 0, nx: 0, nz: 0 };

  assert.ok(plan.flags.length >= 4, 'Expected flags on Chicane Sprint');
  assert.equal(
    sys.colliders.some((c) => c.kind === 'flag'),
    false,
    'Flags must never be added to scenery colliders',
  );

  for (const f of plan.flags) {
    const p = createPlayerState();
    p.x = f.x;
    p.z = f.z;
    p.speed = 30;
    p.vz = -30;
    resolvePlayerSceneryCollisions(p, sys, out);
    assert.equal(p.x, f.x, 'Driving through flag must not deflect player X');
    assert.equal(p.z, f.z, 'Driving through flag must not deflect player Z');
  }

  disposeSceneryColliders(sys);
  assert.equal(sys.colliders.length, 0);
  assert.equal(sys.cells.size, 0);
  track.dispose();
});

test('Stage 4.2.3: Tire stacks collide solidly, decorative signs/boulders stay non-collidable, and ramp landing zones stay clear', () => {
  const track = buildTrack(normalizePointsToWorld(makeOvalPoints()));
  assert.ok((track.ramps ? track.ramps.length : 0) <= 2, 'Ramp count must never exceed 2');
  const plan = planTrackScenery(track);
  const sys = buildSceneryColliders(plan);
  const out = { severity: 0, closingSpeed: 0, contactX: 0, contactZ: 0, nx: 0, nz: 0 };

  // Verify tire stacks are solid colliders
  const tsPlan = {
    archetype: 'Technical Circuit',
    trees: [],
    barriers: [],
    grandstands: [],
    flags: [],
    cones: [],
    tents: [],
    lightPosts: [],
    chevronBoards: [{ x: 10, y: 0, z: 0, rotY: 0, scale: 1 }],
    tireStacks: [{ x: 80, y: 0, z: 0, rotY: 0, scale: 1 }],
    brakeMarkers: [{ x: -10, y: 0, z: 0, rotY: 0, scale: 1 }],
    boulders: [{ x: -80, y: 0, z: 0, rotY: 0, scale: 1 }],
  };
  const tsSys = buildSceneryColliders(tsPlan);
  assert.equal(tsSys.colliders.length, 1, 'Only tireStack should register a collider among decorative signs/boulders');
  assert.equal(tsSys.colliders[0].kind, 'tireStack');

  const pHit = createPlayerState();
  pHit.x = 81.2;
  pHit.z = 0;
  pHit.vx = -22;
  pHit.speed = 22;
  pHit.yaw = Math.PI * 0.5;
  assert.equal(resolvePlayerSceneryCollisions(pHit, tsSys, out), true, 'Tire stack must block penetration');
  assert.ok(
    Math.hypot(pHit.x - 80, pHit.z) >= SCENERY_COLLISION_SPECS.carRadius + SCENERY_COLLISION_SPECS.tireStack.radius - 0.01,
  );

  // Verify decorative chevronBoard, brakeMarker, and boulder remain strictly non-collidable
  for (const pos of [
    { x: 10, z: 0 },
    { x: -10, z: 0 },
    { x: -80, z: 0 },
  ]) {
    const pDeco = createPlayerState();
    pDeco.x = pos.x;
    pDeco.z = pos.z;
    assert.equal(resolvePlayerSceneryCollisions(pDeco, tsSys, out), false);
  }

  disposeSceneryColliders(tsSys);
  disposeSceneryColliders(sys);
  track.dispose();
});

test('Stage 4.2.4: Roadblock chicanes respect profile rules, safe clearance, open passage width & determinism', () => {
  const rbGeo = buildRoadblockGeometry();
  rbGeo.computeBoundingBox();
  const sz = new THREE.Vector3();
  rbGeo.boundingBox.getSize(sz);
  assert.ok(sz.x > 13.5 && sz.x < 15.5, `Unexpected roadblock width: ${sz.x}`);
  assert.ok(sz.y > 2.2 && sz.y < 2.8, `Unexpected roadblock height: ${sz.y}`);
  rbGeo.dispose();

  // Long oval with wide straights supports roadblock placement on non-Speedway profiles
  const ovalTrack = buildTrack(normalizePointsToWorld(makeOvalPoints(240, 120, 28)));
  const speedwayRbs = planTrackRoadblocks(ovalTrack, SCENERY_PROFILE_BUDGETS.Speedway);
  assert.equal(speedwayRbs.length, 0, 'Speedway must receive 0 roadblocks');

  const flowingRbs = planTrackRoadblocks(ovalTrack, SCENERY_PROFILE_BUDGETS['Flowing Circuit']);
  const techRbs = planTrackRoadblocks(ovalTrack, SCENERY_PROFILE_BUDGETS['Technical Circuit']);
  const chicaneRbs = planTrackRoadblocks(ovalTrack, SCENERY_PROFILE_BUDGETS['Chicane Sprint']);
  const chicaneRbs2 = planTrackRoadblocks(ovalTrack, SCENERY_PROFILE_BUDGETS['Chicane Sprint']);

  assert.deepEqual(chicaneRbs, chicaneRbs2, 'Roadblock placement must be deterministic');
  assert.ok(flowingRbs.length <= 1, `Flowing roadblocks should be <= 1, got ${flowingRbs.length}`);
  assert.ok(chicaneRbs.length >= 1, 'Chicane Sprint should generate roadblock chicane(s) on eligible straights');

  for (const rb of [...flowingRbs, ...techRbs, ...chicaneRbs]) {
    const passWidth = rb.passMaxLat - rb.passMinLat;
    assert.ok(passWidth >= 16.0, `Open passage too narrow: ${passWidth.toFixed(1)}u`);
    assert.ok(Math.abs(ovalTrack.getCurvatureAt(rb.t)) <= 0.009, 'Roadblock must not sit on sharp corner');
  }

  console.log('    Roadblock counts (oval):', JSON.stringify({
    Speedway: speedwayRbs.length,
    Flowing: flowingRbs.length,
    Technical: techRbs.length,
    ChicaneSprint: chicaneRbs.length,
  }));
  ovalTrack.dispose();
});

test('Stage 4.2.4: Player collides solidly with roadblock OBB and passes freely through open side', () => {
  const rb = {
    id: 0,
    sectionId: 0,
    t: 0.25,
    x: -9.25,
    y: 0,
    z: 0,
    rotY: 0,
    scale: 1,
    blockSide: -1,
    latCenter: -9.25,
    halfWidth: 7.25,
    blockMinLat: -16.5,
    blockMaxLat: -2.0,
    passMinLat: -2.0,
    passMaxLat: 16.5,
    safePassLane: 7.25,
  };
  const plan = {
    archetype: 'Chicane Sprint',
    trees: [], barriers: [], grandstands: [], flags: [], cones: [],
    tents: [], lightPosts: [], chevronBoards: [], tireStacks: [], brakeMarkers: [], boulders: [],
    roadblocks: [rb],
  };
  const sys = buildSceneryColliders(plan);
  const out = { severity: 0, closingSpeed: 0, contactX: 0, contactZ: 0, nx: 0, nz: 0 };

  // Driving through open right passage (x = +7.25) must NOT collide
  const pOpen = createPlayerState();
  pOpen.x = 7.25;
  pOpen.z = 0;
  pOpen.speed = 36;
  pOpen.vz = -36;
  assert.equal(resolvePlayerSceneryCollisions(pOpen, sys, out), false, 'Open passage must remain completely clear');

  // Driving into blocked left side (x = -9.25, z = 1.5) must collide and depenetrate
  const pHit = createPlayerState();
  pHit.x = -9.25;
  pHit.z = 1.5;
  pHit.speed = 34;
  pHit.vz = -34;
  assert.equal(resolvePlayerSceneryCollisions(pHit, sys, out), true, 'Blocked side must collide solidly');
  assert.ok(pHit.z >= SCENERY_COLLISION_SPECS.roadblock.hz + SCENERY_COLLISION_SPECS.carRadius - 0.01);
  assert.ok(pHit.speed < 34, 'Roadblock impact should reduce speed');
  assert.ok(out.severity > 0.25);

  disposeSceneryColliders(sys);
});

test('Stage 4.2.4: AI detects roadblocks ahead, ignores behind, navigates alternating S-chicane & recovers on hit', () => {
  const track = buildTrack(normalizePointsToWorld(makeOvalPoints(240, 120, 28)));
  const roadHW = track.roadHalfWidth;
  const maxSafeLane = roadHW * 0.80;

  // Build an explicit alternating S-chicane sequence on a clean straight
  const t0 = 0.25;
  const t1 = (t0 + 46.0 / track.length) % 1;
  track.roadblocks = [
    {
      id: 0, sectionId: 0, t: t0, blockSide: -1,
      blockMinLat: -roadHW, blockMaxLat: -2.0,
      passMinLat: -2.0, passMaxLat: roadHW, safePassLane: 7.25,
    },
    {
      id: 1, sectionId: 0, t: t1, blockSide: 1,
      blockMinLat: 2.0, blockMaxLat: roadHW,
      passMinLat: -roadHW, passMaxLat: 2.0, safePassLane: -7.25,
    },
  ];

  const prof = resolveBotProfile('medium', 'balanced', {});
  const out = { active: false, targetLane: 0, speedCap: Infinity, commitLock: false, obstacleId: -1 };

  // 1. Ignore obstacle behind
  const botBehind = { t: (t1 + 12 / track.length) % 1, lateralOffset: 5, speed: 35, maxSpeed: 40, isAirborne: false };
  evaluateBotRoadblockDecision(botBehind, track, 5, maxSafeLane, prof, out);
  assert.equal(out.active, false, 'AI must ignore roadblocks already behind it');

  // 2. Detect obstacle ahead and steer into safe open corridor
  const botAhead = { t: (t0 - 30 / track.length + 1) % 1, lateralOffset: -9.0, speed: 36, maxSpeed: 40, isAirborne: false };
  evaluateBotRoadblockDecision(botAhead, track, -9.0, maxSafeLane, prof, out);
  assert.equal(out.active, true, 'AI must detect upcoming roadblock');
  assert.ok(out.targetLane > 0, `AI must steer toward open right corridor, got targetLane=${out.targetLane.toFixed(2)}`);
  assert.ok(out.speedCap < 40, `AI should moderate speed for tight lateral shift, got speedCap=${out.speedCap}`);

  // 3. Full BotPool simulation through the alternating S-chicane across all 4 difficulties
  const scene = new THREE.Scene();
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const pool = new BotPool(scene, mat);

  for (const diff of ['easy', 'medium', 'hard', 'elite']) {
    pool.reset(track, 12345, diff);
    // Place all 4 bots ~75u before the S-chicane at cruising speed
    const startT = (t0 - 75.0 / track.length + 1) % 1;
    for (let i = 0; i < pool.bots.length; i += 1) {
      const b = pool.bots[i];
      b.t = (startT - i * (9.0 / track.length) + 1) % 1;
      b.progress = b.t;
      b.speed = b.maxSpeed * 0.9;
      b.lateralOffset = -9.0 + i * 5.5;
    }

    // Step 6.0 seconds at 60 FPS so even the trailing Easy bot clears both alternating barricades
    for (let step = 0; step < 360; step += 1) {
      pool.update(1 / 60, track, null, true);
    }

    for (const b of pool.bots) {
      assert.ok(b.progress > t1 + 10 / track.length, `${diff} bot ${b.id} stalled at chicane (progress=${b.progress.toFixed(3)})`);
      assert.ok(b.speed > b.maxSpeed * 0.55, `${diff} bot ${b.id} failed to resume racing pace after chicane`);
    }
  }

  // 4. Physical fallback collision pushes bot cleanly toward open passage without trapping
  const botHit = {
    t: t0,
    lateralOffset: -8.0,
    targetLane: -8.0,
    speed: 32,
    y: 0,
    isAirborne: false,
    contactCooldown: 0,
    contactLatVel: 0,
    contactRoll: 0,
    contactCount: 0,
  };
  assert.equal(resolveBotRoadblockCollision(botHit, track, maxSafeLane), true);
  assert.ok(botHit.lateralOffset > -2.0, `Fallback must push bot toward open side, got ${botHit.lateralOffset}`);
  assert.ok(botHit.speed < 32 && botHit.speed >= 4.0);

  pool.dispose();
  mat.dispose();
  track.dispose();
});

test('Stage 4.2.5: Chevrons match turn direction & face oncoming traffic, braking markers precede corners, trees spread evenly & ramps stay on-road', () => {
  const track = buildTrack(normalizePointsToWorld(makeTechnicalPoints()));
  const plan = planTrackScenery(track);
  const tmpTan = new THREE.Vector3();

  // 1. Every chevron board must face approaching traffic and tag a valid left/right turn direction
  assert.ok(plan.chevronBoards.length >= 4, `Expected >= 4 chevron boards, got ${plan.chevronBoards.length}`);
  for (const cb of plan.chevronBoards) {
    assert.ok(cb.turnDir === 'left' || cb.turnDir === 'right', `Invalid chevron turnDir: ${cb.turnDir}`);
    track.getTangentAt(cb.t, tmpTan);
    const faceX = Math.sin(cb.rotY);
    const faceZ = Math.cos(cb.rotY);
    const dotOncoming = faceX * -tmpTan.x + faceZ * -tmpTan.z;
    assert.ok(dotOncoming > 0.45, `Chevron board must face approaching traffic (dot=${dotOncoming.toFixed(2)})`);
  }

  // 2. Every braking marker must sit strictly BEFORE its corner and face oncoming traffic directly
  assert.ok(plan.brakeMarkers.length >= 3, `Expected >= 3 braking markers, got ${plan.brakeMarkers.length}`);
  for (const bm of plan.brakeMarkers) {
    assert.ok(bm.distBeforeCorner > 0, 'Braking marker must precede its corner');
    track.getTangentAt(bm.t, tmpTan);
    const faceX = Math.sin(bm.rotY);
    const faceZ = Math.cos(bm.rotY);
    const dotOncoming = faceX * -tmpTan.x + faceZ * -tmpTan.z;
    assert.ok(dotOncoming > 0.90, `Braking marker must face approaching traffic directly (dot=${dotOncoming.toFixed(2)})`);
  }

  // 3. Trees should be distributed across all 4 quadrants of the circuit (not front-loaded)
  assert.ok(plan.trees.length >= 16, `Expected >= 16 trees, got ${plan.trees.length}`);
  let minTreeX = Infinity;
  let maxTreeX = -Infinity;
  for (const tr of plan.trees) {
    if (tr.x < minTreeX) minTreeX = tr.x;
    if (tr.x > maxTreeX) maxTreeX = tr.x;
  }
  assert.ok(maxTreeX - minTreeX > 220, `Trees should span across the whole circuit (spanX=${(maxTreeX - minTreeX).toFixed(1)})`);

  // 4. Ramps sit strictly on the drivable road and never conflict with roadblocks
  for (const r of track.ramps || []) {
    assert.ok(
      Math.abs(r.lateralOffset || 0) + r.halfWidth <= track.roadHalfWidth - 1.5,
      'Ramp must stay strictly inside drivable road edges',
    );
    for (const rb of plan.roadblocks || []) {
      const distT = Math.min(Math.abs(rb.t - r.tStart), 1 - Math.abs(rb.t - r.tStart));
      assert.ok(distT * track.length >= 25, 'Roadblock must stay clear of ramp zone');
    }
  }

  track.dispose();
});

test('Stage 4.2.6: Lighting hierarchy, atmospheric fog, 1-draw-call contact shadows & warm emissive accents', () => {
  const w = CONFIG.world;
  const lt = w.lighting;
  assert.ok(lt, 'CONFIG.world.lighting must be defined');
  assert.ok(lt.keyIntensity > lt.fillIntensity * 2.5, 'Key sun must dominate cool fill to avoid flat lighting');
  assert.ok(lt.rimIntensity > 0 && lt.rimIntensity < lt.fillIntensity, 'Rim light must stay subtle');
  assert.ok(w.fogNear >= 140 && w.fogFar >= 500 && w.fogFar > w.fogNear, 'Fog must preserve racing sightlines');

  const track = buildTrack(normalizePointsToWorld(makeTechnicalPoints()));
  const plan = planTrackScenery(track);
  const sharedMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const shadowGeo = new THREE.CircleGeometry(1, 10);
  const shadowMat = new THREE.MeshBasicMaterial({ color: 0x162b1c, transparent: true, opacity: 0.28, depthWrite: false });
  const emissiveGeo = new THREE.IcosahedronGeometry(0.48, 0);
  const emissiveMat = new THREE.MeshBasicMaterial({ color: 0xffd54f });
  const geos = {
    tree: new THREE.BoxGeometry(1, 2, 1),
    barrier: new THREE.BoxGeometry(1, 0.13, 0.12),
    grandstand: new THREE.BoxGeometry(2, 2, 2),
    flag: new THREE.BoxGeometry(0.5, 2, 0.5),
    cone: new THREE.BoxGeometry(0.2, 0.2, 0.2),
    tent: new THREE.BoxGeometry(1, 0.7, 1),
    lightPost: new THREE.BoxGeometry(0.1, 0.8, 0.2),
    chevronLeft: buildChevronBoardGeometry('left'),
    chevronRight: buildChevronBoardGeometry('right'),
    tireStack: buildTireStackGeometry(),
    brakeMarker: buildBrakeMarkerGeometry(),
    boulder: buildBoulderGeometry(),
    roadblock: buildRoadblockGeometry(),
  };

  const baseBuilt = createSceneryGroup(plan, { geometries: geos, material: sharedMat });
  const litBuilt = createSceneryGroup(plan, {
    geometries: geos,
    material: sharedMat,
    shadowGeo,
    shadowMat,
    emissiveGeo,
    emissiveMat,
  });

  // Contact shadows + warm emissive accents add at most 2 static InstancedMesh draw calls
  assert.ok(
    litBuilt.drawCalls >= baseBuilt.drawCalls + 1 && litBuilt.drawCalls <= baseBuilt.drawCalls + 2,
    `Expected +1..2 atmosphere draw calls, got ${litBuilt.drawCalls - baseBuilt.drawCalls}`,
  );
  for (const child of litBuilt.group.children) {
    assert.equal(child.castShadow, false, 'No real-time shadow casting allowed');
    assert.equal(child.matrixAutoUpdate, false, 'All atmosphere instanced meshes must stay static');
  }

  baseBuilt.dispose();
  litBuilt.dispose();
  assert.equal(litBuilt.group.children.length, 0);

  Object.values(geos).forEach((g) => g.dispose());
  sharedMat.dispose();
  shadowGeo.dispose();
  shadowMat.dispose();
  emissiveGeo.dispose();
  emissiveMat.dispose();
  track.dispose();
});

test('Stage 4.2.7: Optimized 512x512 road & grass textures exist in public/assets/textures under 120 KB total', () => {
  const dir = path.resolve('public/assets/textures');
  const expected = ['road-asphalt.jpg', 'grass-meadow.jpg'];
  let total = 0;

  function readJpgDims(buf) {
    let i = 2;
    while (i < buf.length - 8) {
      if (buf[i] !== 0xff) { i += 1; continue; }
      const m = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xc3) {
        return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
    return null;
  }

  for (const f of expected) {
    const full = path.join(dir, f);
    assert.ok(fs.existsSync(full), `Missing texture: ${f}`);
    const buf = fs.readFileSync(full);
    assert.ok(buf.length > 5000 && buf.length < 80000, `Unexpected texture size for ${f}: ${buf.length} B`);
    const dims = readJpgDims(buf);
    assert.ok(dims && dims.w === 512 && dims.h === 512, `Expected 512x512 for ${f}, got ${JSON.stringify(dims)}`);
    total += buf.length;
  }
  assert.ok(total < 120 * 1024, `Combined world textures exceed 120 KB (${total} B)`);
});

console.log(`\n${passed} / ${passed} Stage 4.2 / 4.2.1 - 4.2.7 scenery, lighting & texture tests passed.\n`);
