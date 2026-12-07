// At map scale a car is only a few dozen pixels long. Bake its top surfaces from
// the loaded CAD meshes once, keeping the front wheels independent for steering.
function bakePart(THREE, root, meshes, texel, wheel) {
  if (!meshes.length) return null;
  const inverse = root.matrixWorld.clone().invert(), matrix = new THREE.Matrix4();
  const p = new THREE.Vector3(), bounds = new THREE.Box3();
  const parts = meshes.map(mesh => {
    matrix.multiplyMatrices(inverse, mesh.matrixWorld);
    const attr = mesh.geometry.getAttribute('position');
    const xyz = new Float32Array(3 * attr.count);
    for (let i = 0; i < attr.count; i++) {
      p.fromBufferAttribute(attr, i).applyMatrix4(matrix);
      bounds.expandByPoint(p);
      p.toArray(xyz, 3 * i);
    }
    return {mesh, xyz};
  });
  if (bounds.isEmpty()) return null;
  const x0 = bounds.min.x - texel, z0 = bounds.min.z - texel;
  const width = Math.ceil((bounds.max.x - x0) / texel) + 1;
  const height = Math.ceil((bounds.max.z - z0) / texel) + 1;
  const depth = new Float32Array(width * height).fill(-Infinity);
  const rgba = new Uint8Array(width * height * 4);
  for (const {mesh, xyz} of parts) {
    for (let i = 0; i < xyz.length; i += 3) {
      xyz[i] = (xyz[i] - x0) / texel;
      xyz[i + 2] = (xyz[i + 2] - z0) / texel;
    }
    const index = mesh.geometry.index, count = index ? index.count : xyz.length / 3;
    const cl = mesh.material.color;
    const shades = Array.from({length: 32}, (_, i) => {
      const c = cl.clone().multiplyScalar(.45 + 1.25 * i / 31).convertLinearToSRGB();
      return [c.r, c.g, c.b].map(v => Math.round(255 * Math.min(1, v)));
    });
    for (let k = 0; k < count; k += 3) {
      const a = (index ? index.getX(k) : k) * 3;
      const b = (index ? index.getX(k + 1) : k + 1) * 3;
      const c = (index ? index.getX(k + 2) : k + 2) * 3;
      const x = xyz[a], y = xyz[a + 1], z = xyz[a + 2];
      const ux = xyz[b] - x, uy = xyz[b + 1] - y, uz = xyz[b + 2] - z;
      const vx = xyz[c] - x, vy = xyz[c + 1] - y, vz = xyz[c + 2] - z;
      const det = ux * vz - uz * vx;
      if (Math.abs(det) < 1e-7) continue;
      const l = Math.ceil(Math.min(x, x + ux, x + vx) - .5), r = Math.floor(Math.max(x, x + ux, x + vx) - .5);
      const t = Math.ceil(Math.min(z, z + uz, z + vz) - .5), d = Math.floor(Math.max(z, z + uz, z + vz) - .5);
      if (l > r || t > d) continue;
      const nx = uy * vz - uz * vy, ny = -det * texel, nz = ux * vy - uy * vx;
      const normal = Math.sign(ny) / Math.hypot(nx, ny, nz);
      const sunlight = Math.max(0, normal * (.25 * nx + .89 * ny + .38 * nz));
      const light = .48 + .33 * normal * ny + .86 * sunlight;
      const rgb = shades[Math.min(31, Math.max(0, Math.round((light - .45) * 31 / 1.25)))];
      for (let iz = t; iz <= d; iz++) {
        for (let ix = l; ix <= r; ix++) {
          const dx = ix + .5 - x, dz = iz + .5 - z;
          const u = (dx * vz - dz * vx) / det, v = (ux * dz - uz * dx) / det;
          if (u < -1e-6 || v < -1e-6 || u + v > 1.000001) continue;
          const py = y + u * uy + v * vy, j = iz * width + ix;
          if (py < depth[j]) continue;
          depth[j] = py;
          rgba[4*j] = rgb[0]; rgba[4*j + 1] = rgb[1]; rgba[4*j + 2] = rgb[2]; rgba[4*j + 3] = 255;
        }
      }
    }
  }
  // Fill the transparent one-pixel fringe with neighbour colors before
  // minification, so fine parts don't acquire a black outline on the white road.
  for (let j = 0; j < depth.length; j++) {
    if (depth[j] !== -Infinity) continue;
    const other = j % width > 0 && depth[j-1] > -Infinity ? j-1
      : j % width < width-1 && depth[j+1] > -Infinity ? j+1
      : depth[j-width] > -Infinity ? j-width : depth[j+width] > -Infinity ? j+width : -1;
    if (other >= 0) rgba.copyWithin(4*j, 4*other, 4*other + 3);
  }
  const texture = new THREE.DataTexture(rgba, width, height, THREE.RGBAFormat);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  const geometry = new THREE.PlaneGeometry(width * texel, height * texel);
  geometry.rotateX(-Math.PI / 2); // v=0 is +z on a rotated PlaneGeometry.
  const uv = geometry.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i));
  const material = new THREE.MeshBasicMaterial({map: texture, alphaTest: .22});
  const image = new THREE.Mesh(geometry, material);
  const y = wheel ? bounds.max.y - texel : bounds.min.y + .20 * (bounds.max.y - bounds.min.y);
  image.position.set(x0 + width * texel / 2, y, z0 + height * texel / 2);
  return image;
}

export function createVehicleDetail(THREE, detailedScene) {
  detailedScene.updateWorldMatrix(true, true);
  const distant = new THREE.Group(), body = [], wheels = [];
  distant.name = 'vehicle_map_detail';
  const glbToLocal = detailedScene.matrixWorld.clone().invert();
  const isPart = o => o.isMesh && o.geometry.getAttribute('position') && o.material?.color;
  const collect = node => {
    if (node.name === 'front_wheel_left' || node.name === 'front_wheel_right') {
      const meshes = [];
      node.traverse(o => { if (isPart(o)) meshes.push(o); });
      wheels.push({node, meshes, pivot: new THREE.Group()});
    } else {
      if (isPart(node)) body.push(node);
      node.children.forEach(collect);
    }
  };
  collect(detailedScene);
  if (!body.length) return {update() {}};
  // In this model +X points forward, its units are metres and Y is up.
  const localBounds = new THREE.Box3(), transform = new THREE.Matrix4(), box = new THREE.Box3();
  for (const mesh of body) {
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    localBounds.union(box.copy(mesh.geometry.boundingBox).applyMatrix4(transform.multiplyMatrices(glbToLocal, mesh.matrixWorld)));
  }
  const length = localBounds.max.x - localBounds.min.x;
  if (!(length > 0)) return {update() {}};
  const texel = Math.max(length, localBounds.max.z - localBounds.min.z) / 144;
  distant.add(bakePart(THREE, detailedScene, body, texel, false));
  for (const {node, meshes, pivot} of wheels) {
    const image = bakePart(THREE, node, meshes, texel, true);
    if (!image) continue;
    transform.multiplyMatrices(glbToLocal, node.matrixWorld).decompose(pivot.position, pivot.quaternion, pivot.scale);
    pivot.add(image);
    distant.add(pivot);
  }
  distant.position.copy(detailedScene.position);
  distant.quaternion.copy(detailedScene.quaternion);
  distant.scale.copy(detailedScene.scale);
  distant.visible = false;
  const offset = new THREE.Vector3(), forward = new THREE.Vector3();
  let showDistant = false;
  return {
    update(camera, car, cssHeight, steerRad) {
      if (distant.parent !== car) car.add(distant);
      camera.updateWorldMatrix(true, false);
      car.updateWorldMatrix(true, false);
      offset.setFromMatrixPosition(car.matrixWorld);
      forward.setFromMatrixPosition(camera.matrixWorld);
      offset.sub(forward);
      forward.setFromMatrixColumn(camera.matrixWorld, 2).negate();
      const alongView = offset.dot(forward);
      const size = length * cssHeight * camera.projectionMatrix.elements[5] / (2 * (camera.isPerspectiveCamera ? alongView : 1));
      const elevation = Math.min(-forward.y, -offset.y / (offset.length() || 1));
      // Two thresholds avoid flicker while orbiting or zooming across a boundary.
      showDistant = cssHeight > 0 && alongView > 0 && (showDistant ? size < 68 && elevation > .78 : size < 54 && elevation > .87);
      detailedScene.visible = !showDistant;
      distant.visible = showDistant;
      if (showDistant) {
        for (let i = 0; i < wheels.length; i++) wheels[i].pivot.rotation.y = steerRad;
      }
    },
  };
}
