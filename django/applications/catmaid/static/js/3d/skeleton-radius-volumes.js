(function(CATMAID) {

  "use strict";

  // Places a vertex outside of the clip volume, used to not draw an instance.
  const HIDE_VERTEX = '{ gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }';

  /**
   * Make a built-in Three.js mesh material draw instances. The passed in GLSL
   * code is expected to define vec3 instancedNormal and vec3 instancedPosition.
   */
  let addInstancing = function(shader, declarations, main) {
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', `
        attribute vec4 instanceRGBA;
        varying vec4 vInstanceRGBA;
        ${declarations}
        void main() {
          vInstanceRGBA = instanceRGBA;
          ${main}`)
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = instancedNormal;')
      .replace('#include <begin_vertex>', 'vec3 transformed = instancedPosition;');
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', 'varying vec4 vInstanceRGBA;\nvoid main() {')
      .replace('#include <color_fragment>', 'diffuseColor *= vInstanceRGBA;');
  };

  // Draws a cylinder of radius one and height one (along Y) between two points
  let addCylinderInstancing = function(shader) {
    addInstancing(shader, `
      attribute vec3 instanceStart;
      attribute vec3 instanceEnd;
      attribute float instanceRadius;

      // Rotate v the same way that rotates the Y axis to the passed in direction
      vec3 rotateFromY(vec3 v, vec3 direction) {
        if (direction.y > 0.99999) return v;
        if (direction.y < -0.99999) return vec3(v.x, -v.y, -v.z);
        vec3 axis = normalize(vec3(direction.z, 0.0, -direction.x));
        float c = direction.y;
        return v * c + cross(axis, v) * sqrt(1.0 - c * c) + axis * dot(axis, v) * (1.0 - c);
      }`, `
      vec3 axis = instanceEnd - instanceStart;
      float height = length(axis);
      if (instanceRadius <= 0.0 || height == 0.0) ${HIDE_VERTEX}
      axis /= height;
      vec3 instancedNormal = rotateFromY(normal, axis);
      vec3 instancedPosition = 0.5 * (instanceStart + instanceEnd) +
          rotateFromY(position * vec3(instanceRadius, height, instanceRadius), axis);`);
  };

  // Draws a sphere of radius one at a point
  let addSphereInstancing = function(shader) {
    addInstancing(shader, `
      attribute vec3 instanceStart;
      attribute float instanceRadius;`, `
      if (instanceRadius <= 0.0) ${HIDE_VERTEX}
      vec3 instancedNormal = normal;
      vec3 instancedPosition = instanceStart + position * instanceRadius;`);
  };

  /**
   * One instanced mesh, where each instance has a color, a radius and an ID.
   */
  class InstancedVolumes {

    /**
     * @param {THREE.BufferGeometry} template   Shape of an instance.
     * @param {function}             instancing Adds instancing to a shader.
     * @param {Object}               attributes Position attributes by name.
     * @param {Float32Array}         radii      Radius of each instance. Instances
     *                                          without positive radius are hidden.
     */
    constructor(template, instancing, attributes, radii) {
      this.instancing = instancing;
      this.radii = radii;
      this.colors = new Uint8Array(radii.length * 4).fill(255);

      this.geometry = new THREE.InstancedBufferGeometry();
      this.geometry.instanceCount = radii.length;
      this.geometry.setAttribute('position', template.attributes.position);
      this.geometry.setAttribute('normal', template.attributes.normal);
      for (let name in attributes) {
        this.geometry.setAttribute(name, attributes[name]);
      }
      this.geometry.setAttribute('instanceRadius',
          new THREE.InstancedBufferAttribute(radii, 1));
      this.geometry.setAttribute('instanceRGBA',
          new THREE.InstancedBufferAttribute(this.colors, 4, true));

      this.mesh = new THREE.Mesh(this.geometry, this.createMaterial(THREE.MeshBasicMaterial));
      // The bounding sphere of the template doesn't include the instances
      this.mesh.frustumCulled = false;
    }

    createMaterial(Material, options) {
      let material = new Material(options);
      material.onBeforeCompile = this.instancing;
      return material;
    }

    setMaterial(Material, options) {
      this.mesh.material.dispose();
      this.mesh.material = this.createMaterial(Material, options);
    }

    setColor(i, r, g, b, a = 1) {
      // Values above one are possible, e.g. with a shading scale, and would wrap
      // around in a byte array.
      this.colors[4 * i] = Math.min(255, Math.round(r * 255));
      this.colors[4 * i + 1] = Math.min(255, Math.round(g * 255));
      this.colors[4 * i + 2] = Math.min(255, Math.round(b * 255));
      this.colors[4 * i + 3] = Math.min(255, Math.round(a * 255));
    }

    /**
     * Color each instance with an ID, starting from the passed in one.
     */
    startPicking(firstId) {
      this.originalColors = this.colors.slice();
      this.originalMaterial = this.mesh.material;
      this.mesh.material = this.createMaterial(THREE.MeshBasicMaterial,
          {side: THREE.DoubleSide});
      for (let i=0; i<this.radii.length; ++i) {
        let id = firstId + i;
        this.colors[4 * i] = id >> 16 & 255;
        this.colors[4 * i + 1] = id >> 8 & 255;
        this.colors[4 * i + 2] = id & 255;
      }
      this.updateColors();
    }

    stopPicking() {
      this.colors.set(this.originalColors);
      this.mesh.material.dispose();
      this.mesh.material = this.originalMaterial;
      this.originalColors = this.originalMaterial = null;
      this.updateColors();
    }

    /**
     * Create an object for each visible instance, e.g. for SVG export.
     */
    toObjects() {
      let {instanceStart, instanceEnd} = this.geometry.attributes;
      let objects = [];
      let end = new THREE.Vector3();
      for (let i=0; i<this.radii.length; ++i) {
        if (this.radii[i] <= 0) continue;
        let position = new THREE.Vector3().fromBufferAttribute(instanceStart, i);
        let radius = this.radii[i];
        if (instanceEnd) {
          position.lerp(end.fromBufferAttribute(instanceEnd, i), 0.5);
          // Bounding sphere radius of a cylinder with radius and height one
          radius *= Math.sqrt(1.25);
        }
        objects.push({
          position: position,
          radius: radius,
          material: {
            color: new THREE.Color(this.colors[4 * i] / 255,
                this.colors[4 * i + 1] / 255, this.colors[4 * i + 2] / 255),
            opacity: this.mesh.material.opacity * this.colors[4 * i + 3] / 255
          }
        });
      }
      return objects;
    }

    updateColors() {
      this.geometry.attributes.instanceRGBA.needsUpdate = true;
    }

    dispose() {
      // The template is shared
      this.geometry.deleteAttribute('position');
      this.geometry.deleteAttribute('normal');
      this.geometry.dispose();
      this.mesh.material.dispose();
    }
  }

  /**
   * Draws the radii of the nodes of a skeleton: cylinders from a node to its
   * parent if both have a radius and spheres otherwise. There are no objects for
   * individual nodes, all of them are drawn with at most two draw calls.
   */
  class SkeletonRadiusVolumes {

    /**
     * @param {Object} templates    Unit sized cylinder and sphere geometries.
     * @param {Object} edges        The attributes instanceStart and instanceEnd
     *                              for all skeleton edges.
     * @param {Float32Array} radii  The cylinder radius for each edge or zero.
     * @param {Object[]} spheres    A list of objects with the fields nodeId,
     *                              position, radius and vertex. The latter is the
     *                              index of an edge vertex at this node, if any.
     * @param {function} getNodeId  Maps an edge index to its child node ID.
     */
    constructor(templates, edges, radii, spheres, getNodeId) {
      this.getNodeId = getNodeId;
      // Whether the skeleton lines are drawn along the same edges
      this.usesSkeletonEdges = true;
      this.volumes = [];

      if (radii.some(r => r > 0)) {
        this.cylinders = new InstancedVolumes(templates.cylinder,
            addCylinderInstancing, edges, radii);
        this.volumes.push(this.cylinders);
      }

      if (spheres.length > 0) {
        let positions = new Float32Array(spheres.length * 3);
        spheres.forEach((s, i) => s.position.toArray(positions, 3 * i));
        this.sphereNodeIds = Float64Array.from(spheres, s => s.nodeId);
        this.sphereVertices = Int32Array.from(spheres, s => s.vertex === undefined ? -1 : s.vertex);
        this.spheres = new InstancedVolumes(templates.sphere, addSphereInstancing,
            {instanceStart: new THREE.InstancedBufferAttribute(positions, 3)},
            Float32Array.from(spheres, s => s.radius));
        this.volumes.push(this.spheres);
      }
    }

    get meshes() {
      return this.volumes.map(v => v.mesh);
    }

    get length() {
      return this.volumes.reduce((n, v) => n + v.radii.length, 0);
    }

    setVisible(visible) {
      this.volumes.forEach(v => v.mesh.visible = visible);
    }

    /**
     * Share the position buffer with the geometry that has the passed in attributes.
     */
    setEdges({instanceStart, instanceEnd}) {
      if (this.cylinders) {
        this.cylinders.geometry.setAttribute('instanceStart', instanceStart);
        this.cylinders.geometry.setAttribute('instanceEnd', instanceEnd);
      }
    }

    getNodeIdAt(volumes, i) {
      return volumes === this.cylinders ? this.getNodeId(i) : this.sphereNodeIds[i];
    }

    /**
     * Show all radii or only the ones for which the passed in function returns
     * true, called with a node ID.
     */
    setRadiiVisibility(visible, isAlwaysVisible) {
      this.volumes.forEach(v => {
        for (let i=0; i<v.radii.length; ++i) {
          // The radius of hidden volumes is negative
          let radius = Math.abs(v.radii[i]);
          if (radius === 0) continue;
          v.radii[i] = visible || isAlwaysVisible(this.getNodeIdAt(v, i)) ? radius : -radius;
        }
        v.geometry.attributes.instanceRadius.needsUpdate = true;
      });
    }

    setMaterial(Material, opacity) {
      let transparent = opacity !== 1;
      this.volumes.forEach(v => v.setMaterial(Material, {
        opacity: opacity,
        transparent: transparent,
        // Volumes of a skeleton aren't sorted by depth and must not hide each
        // other if they are transparent.
        depthWrite: !transparent
      }));
    }

    /**
     * Update colors with the help of a function that returns the color for the
     * vertex with the passed in index. Each edge has two vertices, child first.
     */
    setColors(getColor) {
      this.volumes.forEach(v => {
        for (let i=0; i<v.radii.length; ++i) {
          let color = getColor(v === this.cylinders ? 2 * i : this.sphereVertices[i]);
          v.setColor(i, color.r, color.g, color.b);
        }
        v.updateColors();
      });
    }

    startPicking(firstId) {
      this.firstPickingId = firstId;
      this.volumes.forEach(v => {
        v.startPicking(firstId);
        firstId += v.radii.length;
      });
    }

    stopPicking() {
      this.volumes.forEach(v => v.stopPicking());
    }

    /**
     * Get the node ID for an ID used for picking, if it is part of this object.
     */
    getPickedNodeId(id) {
      let i = id - this.firstPickingId;
      for (let v of this.volumes) {
        if (i >= 0 && i < v.radii.length) return this.getNodeIdAt(v, i);
        i -= v.radii.length;
      }
    }

    toObjects() {
      return this.volumes.reduce((l, v) => l.concat(v.toObjects()), []);
    }

    dispose() {
      this.volumes.forEach(v => v.dispose());
    }
  }

  CATMAID.InstancedVolumes = InstancedVolumes;
  CATMAID.addSphereInstancing = addSphereInstancing;
  CATMAID.SkeletonRadiusVolumes = SkeletonRadiusVolumes;

})(CATMAID);
