import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const _tmpColor = new THREE.Color();

/**
 * Helper: convert a primitive geometry to non-indexed, apply translation, and stamp vertex colors.
 */
function makeColoredPart(sourceGeo, hexColor, tx, ty, tz) {
  const geo = sourceGeo.index ? sourceGeo.toNonIndexed() : sourceGeo.clone();
  sourceGeo.dispose();

  if (tx !== 0 || ty !== 0 || tz !== 0) {
    geo.translate(tx, ty, tz);
  }

  // Strip UVs if not all parts need them consistently — actually keep position + normal + color only
  if (geo.hasAttribute('uv')) {
    geo.deleteAttribute('uv');
  }

  const count = geo.attributes.position.count;
  const colors = new Float32Array(count * 3);
  _tmpColor.setHex(hexColor);
  for (let i = 0; i < count; i += 1) {
    colors[i * 3] = _tmpColor.r;
    colors[i * 3 + 1] = _tmpColor.g;
    colors[i * 3 + 2] = _tmpColor.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

/**
 * Build a merged single-draw-call low-poly placeholder car mesh (facing -Z).
 * All parts are merged into ONE BufferGeometry with vertex colors + ONE MeshLambertMaterial.
 * Pass a shared `material` to reuse one material across all cars.
 *
 * @param {number} colorHex
 * @param {THREE.MeshLambertMaterial} [sharedMaterial]
 * @param {number | null} [stripeHex=null]
 * @returns {THREE.Mesh}
 */
export function buildCarMesh(colorHex, sharedMaterial, stripeHex = null) {
  const parts = [];

  // Lower body chassis
  parts.push(makeColoredPart(new THREE.BoxGeometry(2.0, 0.55, 4.2), colorHex, 0, 0.55, 0));

  // Cabin / greenhouse (dark tinted glass)
  parts.push(makeColoredPart(new THREE.BoxGeometry(1.56, 0.52, 1.9), 0x162948, 0, 1.06, 0.2));

  // Cabin roof cap
  parts.push(makeColoredPart(new THREE.BoxGeometry(1.58, 0.08, 1.6), colorHex, 0, 1.33, 0.25));

  // Twin racing stripes (custom cosmetic stripeHex, or default dark navy on white / white on colored)
  const stripeColor = stripeHex !== null && stripeHex !== undefined
    ? stripeHex
    : colorHex === 0xf2f5fa
      ? 0x184898
      : 0xffffff;
  parts.push(makeColoredPart(new THREE.BoxGeometry(0.22, 0.03, 4.18), stripeColor, -0.24, 0.84, 0));
  parts.push(makeColoredPart(new THREE.BoxGeometry(0.22, 0.03, 4.18), stripeColor, 0.24, 0.84, 0));
  parts.push(makeColoredPart(new THREE.BoxGeometry(0.22, 0.03, 1.62), stripeColor, -0.24, 1.38, 0.25));
  parts.push(makeColoredPart(new THREE.BoxGeometry(0.22, 0.03, 1.62), stripeColor, 0.24, 1.38, 0.25));

  // Rear wing + struts (at +Z rear)
  parts.push(makeColoredPart(new THREE.BoxGeometry(1.9, 0.08, 0.36), colorHex, 0, 1.15, 1.85));
  parts.push(makeColoredPart(new THREE.BoxGeometry(0.1, 0.36, 0.16), 0x162948, -0.62, 0.96, 1.85));
  parts.push(makeColoredPart(new THREE.BoxGeometry(0.1, 0.36, 0.16), 0x162948, 0.62, 0.96, 1.85));

  // Red tail-lights (at +Z rear)
  parts.push(makeColoredPart(new THREE.BoxGeometry(0.46, 0.18, 0.06), 0xff2b3a, -0.65, 0.62, 2.11));
  parts.push(makeColoredPart(new THREE.BoxGeometry(0.46, 0.18, 0.06), 0xff2b3a, 0.65, 0.62, 2.11));

  // 4 Wheels
  const wheelCoords = [
    [-1.02, 0.38, -1.28],
    [1.02, 0.38, -1.28],
    [-1.02, 0.38, 1.28],
    [1.02, 0.38, 1.28],
  ];
  for (let i = 0; i < wheelCoords.length; i += 1) {
    const wheelGeo = new THREE.CylinderGeometry(0.38, 0.38, 0.32, 10);
    wheelGeo.rotateZ(Math.PI / 2);
    parts.push(
      makeColoredPart(wheelGeo, 0x1c2028, wheelCoords[i][0], wheelCoords[i][1], wheelCoords[i][2]),
    );
  }

  const mergedGeo = mergeGeometries(parts, false);
  for (let i = 0; i < parts.length; i += 1) {
    parts[i].dispose();
  }
  mergedGeo.computeBoundingSphere();

  const mat = sharedMaterial || new THREE.MeshLambertMaterial({ vertexColors: true });
  const mesh = new THREE.Mesh(mergedGeo, mat);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return mesh;
}
