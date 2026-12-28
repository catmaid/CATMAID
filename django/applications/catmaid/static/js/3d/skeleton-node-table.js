(function(CATMAID) {

  "use strict";

  /**
   * Stores the nodes of a skeleton in typed arrays, which needs only a fraction
   * of the memory of an object per node.
   *
   * Nodes are accessed through the vertices of the skeleton edges, because this is
   * how a skeleton is drawn. Each edge has two vertices, child node first. Nodes
   * can therefore be part of multiple vertices.
   */
  class SkeletonNodeTable {

    /**
     * @param {Array[]} rows  For each vertex a node array as provided by the
     *                        compact-detail API: ID, parent ID, user ID, x, y, z
     *                        and radius. Locations are ignored.
     * @param {Float32Array} positions The location of each vertex. Not copied.
     */
    constructor(rows, positions) {
      let nEdges = rows.length / 2;
      this.length = rows.length;
      this.positions = positions;

      // The index of a node is the index of the edge it is the child of. Nodes
      // without such an edge (root nodes) follow after them.
      let nodes = [];
      let nodeIndex = new Map();
      for (let i=0; i<rows.length; i+=2) {
        nodeIndex.set(rows[i][0], nodes.length);
        nodes.push(rows[i]);
      }
      this.parents = new Uint32Array(nEdges);
      for (let i=0; i<nEdges; ++i) {
        let parent = rows[2 * i + 1];
        let index = nodeIndex.get(parent[0]);
        if (index === undefined) {
          index = nodes.length;
          nodeIndex.set(parent[0], index);
          nodes.push(parent);
        }
        this.parents[i] = index;
      }

      // Node IDs are 64 bit integers in the database, up to 2^53 can be used here
      this.ids = Float64Array.from(nodes, n => n[0]);
      this.userIds = Int32Array.from(nodes, n => n[2]);
      this.radii = Float32Array.from(nodes, n => n[6] > 0 ? n[6] : 0);
    }

    /**
     * Get the index of the node at the passed in vertex.
     */
    getNodeIndex(vertex) {
      let edge = vertex >> 1;
      return vertex % 2 === 0 ? edge : this.parents[edge];
    }

    getNodeId(vertex) {
      return this.ids[this.getNodeIndex(vertex)];
    }

    getRadius(vertex) {
      return this.radii[this.getNodeIndex(vertex)];
    }

    getPosition(vertex, target = new THREE.Vector3()) {
      return target.fromArray(this.positions, 3 * vertex);
    }

    /**
     * Create an object with all properties of the node at the passed in vertex.
     */
    getNode(vertex) {
      let index = this.getNodeIndex(vertex);
      // Only nodes with an edge to a different node have a known parent
      let hasParent = index < this.parents.length && this.parents[index] !== index;
      return {
        node_id: this.ids[index],
        parent_id: hasParent ? this.ids[this.parents[index]] : null,
        user_id: this.userIds[index],
        x: this.positions[3 * vertex],
        y: this.positions[3 * vertex + 1],
        z: this.positions[3 * vertex + 2],
        radius: this.radii[index],
      };
    }
  }

  CATMAID.SkeletonNodeTable = SkeletonNodeTable;

})(CATMAID);
