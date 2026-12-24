(function(CATMAID) {

  "use strict";

  /**
   * Stores and draws the links of a skeleton to connectors: a line from the
   * connector to the skeleton node for each link and a sphere (handle) at each
   * linked node. All data is kept in typed arrays. There is one line geometry per
   * link type and all handles are drawn with a single instanced mesh.
   *
   * Links are sorted by type. Types are represented by their index.
   */
  class SkeletonSynapses {

    /**
     * @param {Object[]} links A list of objects with the fields type, nodeId,
     *                         connectorId, position (of the connector),
     *                         nodePosition, color (of the handle), opacity
     *                         and optionally isHandlePreferred.
     * @param {integer} nTypes Number of link types
     * @param {THREE.BufferGeometry} template A handle with a radius of one.
     * @param {Number} scale   The radius of all handles.
     */
    constructor(links, nTypes, template, scale) {
      // Only one link of a node has a handle: a preferred one or the first
      let handles = new Map();
      links.forEach(l => {
        if (l.isHandlePreferred || !handles.has(l.nodeId)) handles.set(l.nodeId, l);
      });

      // The links of type t start at typeOffsets[t] and end at typeOffsets[t + 1]
      this.typeOffsets = [0];
      let sorted = [];
      for (let type=0; type<nTypes; ++type) {
        links.forEach(l => { if (l.type === type) sorted.push(l); });
        this.typeOffsets.push(sorted.length);
      }

      this.length = sorted.length;
      this.template = template;
      this.scale = scale;
      this.nodeIds = Float64Array.from(sorted, l => l.nodeId);
      this.connectorIds = Float64Array.from(sorted, l => l.connectorId);
      this.positions = new Float32Array(sorted.length * 6);
      sorted.forEach((l, i) => {
        l.position.toArray(this.positions, 6 * i);
        l.nodePosition.toArray(this.positions, 6 * i + 3);
      });

      this.lineGeometries = [];
      for (let type=0; type<nTypes; ++type) {
        let geometry = new THREE.BufferGeometry();
        let [start, end] = this.getRange(type);
        if (end > start) {
          geometry.setAttribute('position', new THREE.BufferAttribute(
              this.positions.subarray(6 * start, 6 * end), 3));
        }
        this.lineGeometries.push(geometry);
      }

      if (this.length > 0) {
        let buffer = new THREE.InstancedInterleavedBuffer(this.positions, 6, 1);
        // Links without handle have no radius, the radius of hidden ones is negative
        this.handles = new CATMAID.InstancedVolumes(template, CATMAID.addSphereInstancing,
            {instanceStart: new THREE.InterleavedBufferAttribute(buffer, 3, 3)},
            Float32Array.from(sorted, l => handles.get(l.nodeId) === l ? scale : 0));
        sorted.forEach((l, i) => {
          this.handles.setColor(i, l.color.r, l.color.g, l.color.b, l.opacity);
        });
      }
    }

    get meshes() {
      return this.handles ? [this.handles.mesh] : [];
    }

    getRange(type) {
      return [this.typeOffsets[type], this.typeOffsets[type + 1]];
    }

    getCount(type) {
      return this.typeOffsets[type + 1] - this.typeOffsets[type];
    }

    /**
     * Call a function with node ID, connector ID and link index for all links of
     * the passed in type.
     */
    forEach(type, fn) {
      let [start, end] = this.getRange(type);
      for (let i=start; i<end; ++i) {
        fn(this.nodeIds[i], this.connectorIds[i], i);
      }
    }

    getConnectorPosition(i) {
      return new THREE.Vector3().fromArray(this.positions, 6 * i);
    }

    /**
     * Create a new object with all links for which the passed in function returns
     * true. It is called with a connector ID.
     */
    filter(fn) {
      let links = [];
      let indices = [];
      for (let type=0; type<this.lineGeometries.length; ++type) {
        this.forEach(type, (nodeId, connectorId, i) => {
          if (!fn(connectorId)) return;
          indices.push(i);
          links.push({
            type: type,
            nodeId: nodeId,
            connectorId: connectorId,
            position: this.getConnectorPosition(i),
            nodePosition: new THREE.Vector3().fromArray(this.positions, 6 * i + 3),
            color: new THREE.Color(),
            opacity: 1,
            isHandlePreferred: this.handles.radii[i] !== 0
          });
        });
      }
      let synapses = new SkeletonSynapses(links, this.lineGeometries.length,
          this.template, this.scale);
      synapses.sourceIndices = indices;
      synapses.copyColors(this);
      return synapses;
    }

    /**
     * Use the colors of the object this one was created from with filter().
     */
    copyColors(source) {
      this.lineGeometries.forEach((geometry, type) => {
        let colors = source.lineGeometries[type].attributes.color;
        if (!colors || this.getCount(type) === 0) {
          geometry.deleteAttribute('color');
          return;
        }
        let offset = source.typeOffsets[type];
        let color = new THREE.Color();
        this.setLineColors(type, i => color.fromBufferAttribute(colors,
            2 * (this.sourceIndices[i] - offset)));
      });
      if (this.handles) {
        this.sourceIndices.forEach((s, i) => this.handles.colors.set(
            source.handles.colors.subarray(4 * s, 4 * s + 4), 4 * i));
        this.handles.updateColors();
      }
    }

    /**
     * Color all lines of a type with a function that maps a link index to a color.
     */
    setLineColors(type, getColor) {
      let [start, end] = this.getRange(type);
      // The SVG renderer supports only float colors
      let colors = new Float32Array((end - start) * 6);
      for (let i=start; i<end; ++i) {
        let color = getColor(i);
        color.toArray(colors, 6 * (i - start));
        color.toArray(colors, 6 * (i - start) + 3);
      }
      this.lineGeometries[type].setAttribute('color', new THREE.BufferAttribute(colors, 3));
    }

    setHandleColors(type, getColor, opacity) {
      if (!this.handles) return;
      let [start, end] = this.getRange(type);
      for (let i=start; i<end; ++i) {
        let color = getColor(i);
        this.handles.setColor(i, color.r, color.g, color.b, opacity);
      }
      this.handles.updateColors();
    }

    setHandleMaterial(Material) {
      if (!this.handles) return;
      this.handles.setMaterial(Material, {transparent: true, side: THREE.DoubleSide});
    }

    updateRadii(type, fn) {
      if (!this.handles) return;
      let radii = this.handles.radii;
      let [start, end] = this.getRange(type);
      for (let i=start; i<end; ++i) {
        if (radii[i] !== 0) radii[i] = fn(radii[i]);
      }
      this.handles.geometry.attributes.instanceRadius.needsUpdate = true;
    }

    setHandleVisibility(type, visible) {
      this.updateRadii(type, r => visible ? this.scale : -this.scale);
    }

    setHandleScale(scale) {
      this.scale = scale;
      this.lineGeometries.forEach((g, type) => this.updateRadii(type,
          r => Math.sign(r) * scale));
    }

    startPicking(firstId) {
      this.firstPickingId = firstId;
      if (this.handles) this.handles.startPicking(firstId);
    }

    stopPicking() {
      if (this.handles) this.handles.stopPicking();
    }

    /**
     * Get the node ID for an ID used for picking, if it is part of this object.
     */
    getPickedNodeId(id) {
      return this.nodeIds[id - this.firstPickingId];
    }

    toObjects() {
      return this.handles ? this.handles.toObjects() : [];
    }

    dispose() {
      this.lineGeometries.forEach(g => g.dispose());
      if (this.handles) this.handles.dispose();
    }
  }

  CATMAID.SkeletonSynapses = SkeletonSynapses;

})(CATMAID);
