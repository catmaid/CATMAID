/* global
  CATMAID
*/

(function(CATMAID) {

  "use strict";

  CATMAID.Volume = function(options) {
    options = options || {};
    this.id = options.id || null;
    this.project_id = options.project_id || null;
    this.user_id = options.user_id || null;
    this.editor_id = options.editor_id || null;
    this.title = options.name || '';
    this.comment = options.comment || '';
    this.edition_time = options.edition_time || null;
    this.creation_time = options.creation_time || null;
    this.selected = options.selected || false;
    this.annotations = options.annotations || [];
    this.area = options.area || null;
    this.volume = options.volume || null;
    this.watertight = options.watertight || null;
    this.meta_computed = options.meta_computed || false;
  };

  CATMAID.Volume.prototype = {};
  CATMAID.asEventSource(CATMAID.Volume.prototype);

  CATMAID.Volume.prototype.EVENT_PROPERTY_CHANGED = "volume_property_changed";

  /**
   * Set a particular field to a given value. If this changes an existing value
   * or forceOverride is truthy, the "property changed" event is triggered.
   */
  CATMAID.Volume.prototype.set = function(field, value, forceOverride) {
    var oldValue = this[field];
    if (oldValue !== value || forceOverride) {
      this[field] = value;
      this.trigger(this.EVENT_PROPERTY_CHANGED, field, value, oldValue);
    }
  };

  /**
   * Store a client-side volume to the server. If the ID field is null, a new
   * volume wil be created.
   */
  CATMAID.Volume.prototype.save = function() {
    if (null === this.id) {
      return CATMAID.Volumes.add(project.id, this.serialize())
        .then(function(result) {
          if (result.success) {
            CATMAID.msg("Success", "A new volume was created");
          } else {
            CATMAID.warn("Unknown status");
          }
        });
    } else {
      return CATMAID.Volumes.update(project.id, this.id, this.serialize())
        .then(function(result) {
          if (result.success) {
            CATMAID.msg("Changes saved", "The volume has been updated");
          } else {
            CATMAID.warn("Unknown status");
          }
        });
    }
  };

  /**
   * A box volume is a simple axis aligned box in project space.
   */
  CATMAID.BoxVolume = function(options) {
    options = options || {};
    CATMAID.Volume.call(this, options);
    this.set("minX", options.minX || 0);
    this.set("minY", options.minY || 0);
    this.set("minZ", options.minZ || 0);
    this.set("maxX", options.maxX || 1);
    this.set("maxY", options.maxY || 1);
    this.set("maxZ", options.maxZ || 1);
    this.set("title", options.title || "Box volume");
    this.set("comment", options.comment || undefined);
    this.set("id", options.id || null);
    this.set("preview", CATMAID.tools.getDefined(options.preview, true));
    this.set("previewColor", CATMAID.tools.getDefined(options.previewColor, '#FFFFFF'));
    this.set("previewOpacity", CATMAID.tools.getDefined(options.previewOpacity, 0.7));
    this.meshNeedsSync = true;
    this._previewMeshManager = null;
  };

  CATMAID.BoxVolume.prototype = Object.create(CATMAID.Volume.prototype);
  CATMAID.BoxVolume.prototype.constructor = CATMAID.BoxVolume;

  CATMAID.BoxVolume.prototype.init = function() {
    this.updateTriangleMesh();
    return this;
  };

  CATMAID.BoxVolume.prototype.clearPreviewData = function() {
    // If there is an existing removal function, call it.
    if (this._previewMeshManager) {
      CATMAID.tools.callIfFn(this._previewMeshManager.remove());
    }
  };

  CATMAID.BoxVolume.prototype.updateTriangleMesh = function(onSuccess, onError) {
    // Remove existing preview data, if there is any
    this.clearPreviewData();

    let work = this.createMesh();

    if (this.preview) {
      work = work
        .then(mesh =>
          CATMAID.BoxVolume.showCompartment(mesh, this.previewColor,
          this.previewOpacity))
        .then(meshInfo => {
          this._previewMeshManager = meshInfo.meshManager;
          return meshInfo.mesh;
        });
    }

    return work
      .then(mesh => {
        // Mesh is now up to date
        this.meshNeedsSync = false;
        this.set("mesh", mesh);
        if (CATMAID.tools.isFn(onSuccess)) {
          onSuccess(this, mesh);
        }
        return mesh;
      })
      .catch(onError);
  };

  CATMAID.BoxVolume.prototype.createMesh = function() {
    let points = [
      [this.minX, this.minY, this.minZ],
      [this.minX, this.minY, this.maxZ],
      [this.minX, this.maxY, this.minZ],
      [this.minX, this.maxY, this.maxZ],
      [this.maxX, this.minY, this.minZ],
      [this.maxX, this.minY, this.maxZ],
      [this.maxX, this.maxY, this.minZ],
      [this.maxX, this.maxY, this.maxZ],
    ];
    let faces = [
      [1, 0, 2], [1, 2, 3],
      [0, 4, 6], [0, 6, 2],
      [4, 5, 7], [4, 7, 6],
      [5, 1, 3], [5, 3, 7],
      [3, 2, 6], [3, 6, 7],
      [0, 1, 5], [0, 5, 4],
    ];
    return Promise.resolve([points, faces]);
  };

  /**
   * Create a convex hull and display it in the first available 3D viewer.
   */
  CATMAID.BoxVolume.showCompartment = function(mesh, color, opacity) {
    var list = mesh ? [mesh] : [];
    var meshManager = CATMAID.BoxVolume.showMeshesIn3DViewer(
        list, color, opacity);
    return Promise.resolve({
      mesh: mesh,
      meshManager: meshManager
    });
  };

  /**
   * Display meshes in the passed in object in the first opened 3D viewer. Mesh
   * IDs should be mapped to an array following this format:
   * [[points], [[faces]].
   *
   * @returns an object with a setColor() and remove() function function that
   * operate on the addeded meshes.
   */
  CATMAID.BoxVolume.showMeshesIn3DViewer = function(meshes, color, opacity) {
    var w = CATMAID.WebGLApplication.prototype.getFirstInstance();
    if (!w || !w.space) {
      // Silently fail if no 3D viewer is open
      return;
    }

    return w.showTriangleMeshes(meshes, color, opacity);
  };

  CATMAID.BoxVolume.prototype.set = function(field, value, forceOverride, noSyncCheck) {
    // Check parameter for influence on mesh *before* the prototype is called,
    // this makes sure all property change event handlers can already know that
    // the mesh needs to be updated. In case a mesh set directly no sync is
    // needed anymore.
    if (!noSyncCheck) {
      if (field == 'mesh') {
        this.meshNeedsSync = false;
      } else if (field !== "id" && field !== "title" && field !== 'comment' &&
          field !== 'previewColor' && field !== 'previewOpacity') {
        this.meshNeedsSync = true;
      }
    }

    CATMAID.Volume.prototype.set.call(this, field, value, forceOverride);

    if (this.preview && this._previewMeshManager) {
      if (field === 'previewColor' || field === 'previewOpacity') {
        this._previewMeshManager.setColor(this.previewColor, this.previewOpacity);
      }
    }
  };

  /**
   * Get a JSON representation of this object.
   */
  CATMAID.BoxVolume.prototype.serialize = function() {
    return {
      min_x: this.minX,
      min_y: this.minY,
      min_z: this.minZ,
      max_x: this.maxX,
      max_y: this.maxY,
      max_z: this.maxZ,
      title: this.title,
      comment: this.comment,
      type: "box"
    };
  };

  /**
   * A convex hull volume is a mesh generated around a set of points. These
   * points are not explicitly defined, but generated from a rule set. Such a
   * rule can for instance by a collection of synapse locations based on a tag.
   * could be for instance synapses. Different strategies are possible and
   * therefore they are defined separately. After such a volume has been added,
   * it is stored on the back-end as triangle mesh. Currently the generating
   * rules are not not stored along with them.
   */
  CATMAID.ConvexHullVolume = function(options) {
    options = options || {};
    CATMAID.Volume.call(this, options);
    this.set("id", CATMAID.tools.getDefined(options.id, null));
    this.set("title", options.title || "Convex hull volume");
    this.set("comment", options.comment || undefined);
    this.set("neuronSourceName", options.neuronSourceName || undefined);
    this.set("rules", options.rules || []);
    this.set("preview", CATMAID.tools.getDefined(options.preview, true));
    this.set("previewColor", CATMAID.tools.getDefined(options.previewColor, '#FFFFFF'));
    this.set("previewOpacity", CATMAID.tools.getDefined(options.previewOpacity, 0.7));
    this.set("respectRadius", CATMAID.tools.getDefined(options.respectRadius, true));
    // Indicates if the mesh representation needs to be recomputed
    this.meshNeedsSync = true;
  };

  CATMAID.ConvexHullVolume.prototype = Object.create(CATMAID.Volume.prototype);
  CATMAID.ConvexHullVolume.prototype.constructor = CATMAID.ConvexHullVolume;

  CATMAID.ConvexHullVolume.prototype.init = function() {
    this.updateTriangleMesh();
    return this;
  };

  /**
   * Override property set method to know when the mesh representation needs to
   * be updated.
   */
  CATMAID.ConvexHullVolume.prototype.set = function(field, value, forceOverride, noSyncCheck) {
    // Check parameter for influence on mesh *before* the prototype is called,
    // this makes sure all property change event handlers can already know that
    // the mesh needs to be updated. In case a mesh set directly no sync is
    // needed anymore.
    if (!noSyncCheck) {
      if (field == 'mesh') {
        this.meshNeedsSync = false;
      } else if (field !== "id" && field !== "title" && field !== 'comment' &&
          field !== 'previewColor' && field !== 'previewOpacity') {
        this.meshNeedsSync = true;
      }
    }

    CATMAID.Volume.prototype.set.call(this, field, value, forceOverride);

    if (this.preview && this._previewMeshManager) {
      if (field === 'previewColor' || field === 'previewOpacity') {
        this._previewMeshManager.setColor(this.previewColor, this.previewOpacity);
      }
    }
  };

  /**
   * Create a triangle mesh from the filtered nodes of the currently selected
   * neuron source. The current filter rules are taken into account.
   */
  CATMAID.ConvexHullVolume.prototype.updateTriangleMesh = function(onSuccess, onError) {
    // If there is no neuron source, there is no point. Return an empty mesh
    // representation (no vertices, no faces).
    var source = this.neuronSourceName ?
      CATMAID.skeletonListSources.getSource(this.neuronSourceName) : undefined;

    if (!source) {
      CATMAID.tools.callIfFn(onError, "No skeleton source defined");
      return [[], []];
    }

    // Collect points based on current source list and current rule set
    var skeletons = source.getSelectedSkeletonModels();
    var rules = this.rules;
    // On successful mesh generation, the mesh will be stored in the volume.
    var update = (function(mesh, meshManager) {
      // Mesh is now up to date
      this.meshNeedsSync = false;
      this.set("mesh", mesh);
      this._previewMeshManager = meshManager;

      if (CATMAID.tools.isFn(onSuccess)) {
        onSuccess(this, mesh);
      }
    }).bind(this);

    // Remove existing preview data, if there is any
    this.clearPreviewData();

    var createMesh = this.createMesh.bind(this);
    if (this.preview) {
      CATMAID.ConvexHullVolume.showCompartment(skeletons, rules, this.respectRadius,
          this.previewColor, this.previewOpacity, createMesh, update);
    } else {
      CATMAID.ConvexHullVolume.createTriangleMesh(skeletons, rules, this.respectRadius,
          createMesh, update);
    }
  };

  /**
   * Since convex hull volumes can be displayed in the 3D viewer, this method
   * allows to remove added meshes from the 3D viewer.
   */
  CATMAID.ConvexHullVolume.prototype.clearPreviewData = function() {
    // If there is an existing removal function, call it.
    if (this._previewMeshManager) {
      CATMAID.tools.callIfFn(this._previewMeshManager.remove());
    }
  };

  /**
   * For every compartment, find the synapses from KC onto MBONs of the
   * compartment and generate the convex hull of such synapses, constructed as
   * a mesh.  Returns a map of compartment name vs mesh.
   */
  var createCompartments = function(skeletons, compartments, skeleton_arbors,
      respectRadius, createMesh) {
    // Map location and radius to result node IDs
    var mapResultNode = function(skeletonId, nodeId) {
      var arborInfo = skeleton_arbors[skeletonId];
      var v = arborInfo.positions[nodeId];
      var r = arborInfo.radii[nodeId];
      return [[v.x, v.y, v.z], r];
    };
    var result = {};
    return Promise.all(Object.keys(compartments).map(function(name) {
        var rules = compartments[name];
        var filter = new CATMAID.SkeletonFilter(rules, skeletons);
        return filter.execute(mapResultNode)
          .then(function(filteredNodes) {
            var points = filter.getNodeLocations(filteredNodes.nodes, respectRadius, filteredNodes.nNodes);
            if (points.length < 3) {
              console.log(`Found only ${points.length}  points for compartment ${name}. Need at least 3.`);
              return;
            }

            // Compute mesh
            var mesh = createMesh(points);

            result[name] = [points, mesh];
          });
      }))
      .then(function() {
        return result;
      });
  };

  /**
   * Create the actual mesh from point cloud. This is a separate method to make
   * it easier for sub-types to override.
   */
  CATMAID.ConvexHullVolume.prototype.createMesh = function(points) {
    // Compute the convex hull
    var faces = GeometryTools.convexHull(points);
    this.meshCheck = CATMAID.checkTriangleMesh([points, faces]);
    return faces;
  };

  /**
   * Create a triangle mesh from the filtered nodes of the currently selected
   * neuron source. The current filter rules are taken into account.
   */
  CATMAID.ConvexHullVolume.createTriangleMeshes = function(skeletons, compartments,
      respectRadius, createMesh, onSuccess) {
    // Stop if there are no skeletons
    if (skeletons.length === 0) {
      if (CATMAID.tools.isFn(onSuccess)) {
        onSuccess([[], []]);
      }
    }

    // Create mesh by creating the convex hull around a set of points. These
    // points are collected through a set of rules for an input set of neurons.
    CATMAID.SkeletonFilter.fetchArbors(Object.keys(skeletons), true, true, true)
        .then(function(arbors) {
          return createCompartments(skeletons, compartments, arbors,
              respectRadius, createMesh);
        })
        .then(function(meshes) {
          onSuccess(meshes);
        })
        .catch(CATMAID.handleError);
  };

  /**
   * Create a triangle mesh from the filtered nodes of the passed in list of
   * skeletons. This process can be parameterized with a set of rules.
   */
  CATMAID.ConvexHullVolume.createTriangleMesh = function(skeletons, rules,
      respectRadius, createMesh, onSuccess) {
    var name = 'compartment';
    var compartments = {};
    compartments[name] = rules;
    CATMAID.ConvexHullVolume.createTriangleMeshes(skeletons, compartments,
        respectRadius, createMesh, function(meshes) {
          if (CATMAID.tools.isFn(onSuccess)) {
            onSuccess(meshes[name]);
          }
        });
  };

  /**
   * Display meshes in the passed in object in the first opened 3D viewer. Mesh
   * IDs should be mapped to an array following this format:
   * [[points], [[faces]].
   *
   * @returns an object with a setColor() and remove() function function that
   * operate on the addeded meshes.
   */
  CATMAID.ConvexHullVolume.showMeshesIn3DViewer = function(meshes, color, opacity) {
    var w = CATMAID.WebGLApplication.prototype.getFirstInstance();
    if (!w || !w.space) {
      // Silently fail if no 3D viewer is open
      return;
    }

    return w.showTriangleMeshes(meshes, color, opacity);
  };

  /**
   * Create and display meshes in the first available 3D viewer.
   */
  CATMAID.ConvexHullVolume.showCompartments = function(skeletons, compartments,
      respectRadius, color, opacity, createMesh, onSuccess) {
    CATMAID.ConvexHullVolume.createTriangleMeshes(skeletons, compartments,
        respectRadius, createMesh,
        function(meshes) {
          var meshManager = CATMAID.ConvexHullVolume.showMeshesIn3DViewer(
              meshes, color, opacity);
          if (CATMAID.tools.isFn(onSuccess)) {
            onSuccess(meshes, meshManager);
          }
        });
  };

  /**
   * Create a convex hull and display it in the first available 3D viewer.
   */
  CATMAID.ConvexHullVolume.showCompartment = function(skeletons, rules, respectRadius,
      color, opacity, createMesh, onSuccess) {
    CATMAID.ConvexHullVolume.createTriangleMesh(skeletons, rules,
        respectRadius, createMesh, function(mesh) {
      var list = mesh ? [mesh] : [];
      var meshManager = CATMAID.ConvexHullVolume.showMeshesIn3DViewer(
          list, color, opacity);
      if (CATMAID.tools.isFn(onSuccess)) {
        onSuccess(mesh, meshManager);
      }
    });
  };

  /**
   * Get a JSON representation of this object.
   */
  CATMAID.ConvexHullVolume.prototype.serialize = function() {
    // Currently, serialization expects the mesh to be generated already.
    return {
      type: "trimesh",
      title: this.title,
      comment: this.comment,
      mesh: JSON.stringify(this.mesh)
    };
  };

  /** An alpha-shape volume. See:
   *  https://github.com/mikolalysenko/alpha-shape
   *  https://en.wikipedia.org/wiki/Alpha_shape
   */
  CATMAID.AlphaShapeVolume = function(options) {
    // Preview is by default disabled for alpha shapes, they can take longer to
    // compute.
    options = options || {};
    options.preview = false;
    options.title = options.title || "Alpha shape volume";

    CATMAID.ConvexHullVolume.call(this, options);
    this.set("alpha", options.alpha || 5000);
    this.set("filterTriangles", false);
    // Whether holes and edges shared by more than two triangles should be
    // removed from the mesh, so that it encloses a volume.
    this.set("closeHoles", CATMAID.tools.getDefined(options.closeHoles, true));
    // This field will hold an interval based mesh representation
    this.intervalMesh = null;
  };

  CATMAID.AlphaShapeVolume.prototype = Object.create(CATMAID.ConvexHullVolume.prototype);
  CATMAID.AlphaShapeVolume.prototype.constructor = CATMAID.AlphaShapeVolume;

  CATMAID.AlphaShapeVolume.prototype.init = function() {
    this.updateTriangleMesh();
    return this;
  };

  /**
   * Override property set method to know when the mesh representation needs to
   * be updated.
   */
  CATMAID.AlphaShapeVolume.prototype.set = function(field, value, forceOverride) {
    // If the alpha field was changed and a mesh is already available, there is
    // no update required, because alpha ranges are stored for individual
    // triangles. The same is true for closing holes, which works on the
    // existing tetrahedra.
    var refreshMesh = this.mesh && (field === 'alpha' || field === 'closeHoles') &&
        value !== this[field];

    // If the triangle field was selected and the interval mesh has already
    // 2-simplices available, no mesh update is required. If it is deselected
    // and 3-simplices are available, no mesh update is required either.
    if (this.intervalMesh && this.intervalMesh.cells && field === 'filterTriangles') {
      refreshMesh = this.intervalMesh.cells[2] && true === value ||
                    this.intervalMesh.cells[3] && false === value;

    }

    if (refreshMesh) {
      this.meshNeedsSync = false;
    }
    CATMAID.ConvexHullVolume.prototype.set.call(this, field, value, forceOverride,
        refreshMesh);

    // After the field has been set, refresh display if only alpha changed
    if (refreshMesh) {
      var faces = this.filterMesh();
      var mesh = [this.mesh[0], faces];
      this.set("mesh", mesh, true);
      this.meshNeedsSync = false;
      // Refresh preview
      if (this.preview) {
        this.clearPreviewData();
        var list = this.mesh ? [this.mesh] : [];
        this._previewMeshManager = CATMAID.ConvexHullVolume.showMeshesIn3DViewer(
            list, this.previewColor, this.previewOpacity);
      }
    }
  };

  /**
   * Update internal mesh representation with current alpha.
   */
  CATMAID.AlphaShapeVolume.prototype.filterMesh = function() {
    if (!this.intervalMesh) {
      return;
    }

    var points = this.intervalMesh.points;
    var tetrahedra = this.intervalMesh.cells ? this.intervalMesh.cells[3] : null;
    if (!tetrahedra) {
      this.meshCheck = null;
      return [];
    }

    // Our alpha is already the inverse (1/a)
    var faces, alpha = this.alpha;
    // Allow only tetraheda that have a circumradius < alpha. We can't use the
    // interval based filtering here, because tetrahedrea are (in 3D) by
    // interior to the alpha shape by definition. Therefore all tetraheda are
    // filtered by their radius and the resulting boundary set is computed.
    var radii = this.intervalMesh.meta[3].r;
    var inShape = radii.map(function(r) {
      return r < alpha;
    });
    // The boundary faces of the selected tetrahedra, oriented outwards
    var boundary = CATMAID.getTetrahedraBoundary(points, tetrahedra, inShape);

    if (this.filterTriangles) {
      // Allow only faces on the boundary. Next to the faces of the selected
      // tetrahedra, these are faces of the alpha complex that don't belong to
      // any selected tetrahedron.
      var orientedFaces = new Map(boundary.map(function(f) {
        return [faceKey(f), f];
      }));
      faces = this.intervalMesh.cells[2].filter(function(c, i) {
        return this.b[i] < alpha && this.i[i] > alpha;
      }, this.intervalMesh.meta[2]).map(function(f) {
        return orientedFaces.get(faceKey(f)) || f;
      });
    } else {
      faces = boundary;
    }

    // Holes and edges shared by more than two triangles make it impossible to
    // tell what is inside the mesh. If wanted, they are removed by only using
    // faces of tetrahedra and by adding the tetrahedra around such edges that
    // are needed to make the surface manifold.
    var meshCheck = CATMAID.checkTriangleMesh([points, faces]);
    if (!meshCheck.closed && this.closeHoles) {
      var nAddedTetrahedra = CATMAID.closeNonManifoldEdges(tetrahedra, radii, inShape);
      faces = CATMAID.getTetrahedraBoundary(points, tetrahedra, inShape);
      var repairedMeshCheck = CATMAID.checkTriangleMesh([points, faces]);
      repairedMeshCheck.repair = {
        before: meshCheck,
        nAddedTetrahedra: nAddedTetrahedra,
      };
      meshCheck = repairedMeshCheck;
    }
    this.meshCheck = meshCheck;

    return faces;
  };

  /**
   * Create the actual mesh from point cloud. This is a separate method to make
   * it easier for sub-types to override.
   */
  CATMAID.AlphaShapeVolume.prototype.createMesh = function(points) {
    // Don't compute 2-simplices if no triangles are needed (i.e. tetrahedra
    // will be looked at.
    var lowestSimplexK = this.filterTriangles ? 2 : 3;
    this.intervalMesh = CATMAID.alphaIntervalComplex(points, lowestSimplexK);
    var mesh = this.filterMesh();
    return mesh;
  };

  /**
   * Get a key for an undirected edge, unique for a given number of points.
   */
  function edgeKey(a, b, nPoints) {
    return a < b ? a * nPoints + b : b * nPoints + a;
  }

  /**
   * Get a key for a triangle, independent of its orientation.
   */
  function faceKey(face) {
    return face.slice().sort(function(a, b) { return a - b; }).join(',');
  }

  /**
   * Check if a triangle mesh is closed: every edge has to be shared by exactly
   * two triangles. Edges with only one triangle are the rim of a hole, edges
   * with more than two triangles are non-manifold. In both cases it isn't
   * possible to tell reliably whether a point is inside the mesh.
   *
   * @param {Array} mesh A two-element list of points and faces. Each face is a
   *                     list of three point indices.
   * @returns {Object} Number of faces, edges, open edges, non-manifold edges and
   *                   degenerate faces, as well as a "closed" field.
   */
  CATMAID.checkTriangleMesh = function(mesh) {
    var nPoints = mesh[0].length, faces = mesh[1];
    var edgeUse = new Map();
    var nDegenerateFaces = 0;
    for (var i=0; i<faces.length; ++i) {
      var f = faces[i];
      if (f[0] === f[1] || f[1] === f[2] || f[0] === f[2]) {
        ++nDegenerateFaces;
        continue;
      }
      for (var j=0; j<3; ++j) {
        var key = edgeKey(f[j], f[(j + 1) % 3], nPoints);
        edgeUse.set(key, (edgeUse.get(key) || 0) + 1);
      }
    }
    var nOpenEdges = 0, nNonManifoldEdges = 0;
    for (var n of edgeUse.values()) {
      if (n === 1) {
        ++nOpenEdges;
      } else if (n > 2) {
        ++nNonManifoldEdges;
      }
    }
    return {
      nFaces: faces.length,
      nEdges: edgeUse.size,
      nOpenEdges: nOpenEdges,
      nNonManifoldEdges: nNonManifoldEdges,
      nDegenerateFaces: nDegenerateFaces,
      closed: faces.length > 0 && nOpenEdges === 0 && nNonManifoldEdges === 0 &&
          nDegenerateFaces === 0,
    };
  };

  /**
   * Get the orientation of a list of tetrahedra from a triangulation, which
   * all have the same orientation. To avoid rounding problems with flat
   * tetrahedra, the sign of the largest one is used.
   */
  function getTetrahedraOrientation(points, tetrahedra) {
    var orientation = 0;
    for (var t=0; t<tetrahedra.length; ++t) {
      var c = tetrahedra[t];
      var a = points[c[0]], b = points[c[1]], d = points[c[2]], e = points[c[3]];
      var ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      var vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
      var wx = e[0] - a[0], wy = e[1] - a[1], wz = e[2] - a[2];
      var det = ux * (vy * wz - vz * wy) - uy * (vx * wz - vz * wx) +
          uz * (vx * wy - vy * wx);
      if (Math.abs(det) > Math.abs(orientation)) {
        orientation = det;
      }
    }
    return orientation;
  }

  /**
   * Get the boundary faces of the selected tetrahedra of a triangulation. Faces
   * are oriented to point outwards.
   *
   * @param {Array} points     List of points
   * @param {Array} tetrahedra List of tetrahedra, each a list of four point indices
   * @param {Array} inShape    For each tetrahedron, whether it is selected
   */
  CATMAID.getTetrahedraBoundary = function(points, tetrahedra, inShape) {
    // With a positive orientation, these faces of a tetrahedron point outwards.
    var flip = getTetrahedraOrientation(points, tetrahedra) < 0;
    var faces = new Map();
    for (var t=0; t<tetrahedra.length; ++t) {
      if (!inShape[t]) {
        continue;
      }
      var c = tetrahedra[t];
      var tetrahedronFaces = [[c[1], c[2], c[3]], [c[0], c[3], c[2]],
          [c[0], c[1], c[3]], [c[0], c[2], c[1]]];
      for (var i=0; i<4; ++i) {
        var f = tetrahedronFaces[i];
        var key = faceKey(f);
        // A face shared by two selected tetrahedra is inside the shape.
        if (faces.has(key)) {
          faces.delete(key);
        } else {
          faces.set(key, flip ? [f[0], f[2], f[1]] : f);
        }
      }
    }
    return Array.from(faces.values());
  };

  /**
   * Order the tetrahedra around an edge, so that neighbors share a face. If the
   * edge is on the convex hull, the ring is open and starts and ends with a
   * tetrahedron that has a face on the hull.
   *
   * @returns {Object} The ordered tetrahedron indices and whether the ring is
   *                   closed, or null if the tetrahedra don't form a ring.
   */
  function getEdgeRing(a, b, tetrahedronIndices, tetrahedra) {
    var others = tetrahedronIndices.map(function(t) {
      return tetrahedra[t].filter(function(v) { return v !== a && v !== b; });
    });
    // Two tetrahedra around the edge share a face if they share one of their
    // other vertices.
    var byVertex = new Map();
    for (var i=0; i<others.length; ++i) {
      for (var j=0; j<others[i].length; ++j) {
        var v = others[i][j];
        var list = byVertex.get(v);
        if (!list) {
          byVertex.set(v, list = []);
        }
        list.push(i);
      }
    }
    var start = 0, entry = others[0][0], closed = true;
    for (var i=0; i<others.length && closed; ++i) {
      for (var j=0; j<others[i].length; ++j) {
        if (byVertex.get(others[i][j]).length === 1) {
          start = i;
          entry = others[i][j];
          closed = false;
          break;
        }
      }
    }
    var ring = [];
    var current = start;
    while (ring.length < others.length) {
      ring.push(tetrahedronIndices[current]);
      var exit = others[current][0] === entry ? others[current][1] : others[current][0];
      var neighbors = byVertex.get(exit);
      var next = neighbors.length === 2 ?
          (neighbors[0] === current ? neighbors[1] : neighbors[0]) : -1;
      if (next === -1 || next === start) {
        break;
      }
      current = next;
      entry = exit;
    }
    return ring.length === others.length ? { ring: ring, closed: closed } : null;
  }

  /**
   * Get the gaps between the selected tetrahedra around an edge. If there is
   * more than one gap, the edge is shared by more than two boundary faces. For
   * edges on the convex hull, the outside is a gap that can't be filled. The
   * cost of a gap is the largest radius of its tetrahedra, i.e. the alpha
   * needed to fill it.
   */
  function getEdgeGaps(ring, closed, inShape, radii) {
    var n = ring.length;
    var first = -1, last = -1;
    for (var i=0; i<n; ++i) {
      if (inShape[ring[i]]) {
        if (first === -1) {
          first = i;
        }
        last = i;
      }
    }
    if (first === -1) {
      return [];
    }
    var gaps = [];
    var gap = null;
    // Start after a selected tetrahedron so that no gap wraps around. In an
    // open ring, the tetrahedra before the first and after the last selected
    // one belong to the outside.
    var end = closed ? first + n : last;
    for (var i=first+1; i<=end; ++i) {
      var t = ring[i % n];
      if (inShape[t]) {
        if (gap) {
          gaps.push(gap);
          gap = null;
        }
      } else {
        if (!gap) {
          gap = { tetrahedra: [], cost: 0, outside: false };
        }
        gap.tetrahedra.push(t);
        var r = radii[t];
        gap.cost = Math.max(gap.cost, Number.isNaN(r) ? Number.POSITIVE_INFINITY : r);
      }
    }
    if (!closed) {
      gaps.push({ tetrahedra: [], cost: Number.POSITIVE_INFINITY, outside: true });
    }
    return gaps;
  }

  /**
   * Add tetrahedra to a selection of tetrahedra from a triangulation so that
   * no edge of its boundary is shared by more than two faces. Around such an
   * edge, all gaps between the selected tetrahedra are filled, except for the
   * gap that would need the largest alpha to be filled. Because tetrahedra are
   * only added, this ends at the latest with the convex hull.
   *
   * @param {Array} tetrahedra List of tetrahedra, each a list of four point indices
   * @param {Array} radii      Circumradius of each tetrahedron
   * @param {Array} inShape    For each tetrahedron, whether it is selected.
   *                           Will be updated.
   * @returns {Number} The number of added tetrahedra
   */
  CATMAID.closeNonManifoldEdges = function(tetrahedra, radii, inShape) {
    var nPoints = 0;
    for (var t=0; t<tetrahedra.length; ++t) {
      nPoints = Math.max(nPoints, tetrahedra[t][0], tetrahedra[t][1],
          tetrahedra[t][2], tetrahedra[t][3]);
    }
    ++nPoints;

    // Map each edge to the tetrahedra it belongs to
    var edgeTetrahedra = new Map();
    for (var t=0; t<tetrahedra.length; ++t) {
      var c = tetrahedra[t];
      for (var j=0; j<3; ++j) {
        for (var k=j+1; k<4; ++k) {
          var key = edgeKey(c[j], c[k], nPoints);
          var list = edgeTetrahedra.get(key);
          if (!list) {
            edgeTetrahedra.set(key, list = []);
          }
          list.push(t);
        }
      }
    }

    // Check all edges of selected tetrahedra. Edges of added tetrahedra are
    // checked again.
    var queue = [], queued = new Set();
    var enqueue = function(t) {
      var c = tetrahedra[t];
      for (var j=0; j<3; ++j) {
        for (var k=j+1; k<4; ++k) {
          var key = edgeKey(c[j], c[k], nPoints);
          if (!queued.has(key)) {
            queued.add(key);
            queue.push(key);
          }
        }
      }
    };
    for (var t=0; t<tetrahedra.length; ++t) {
      if (inShape[t]) {
        enqueue(t);
      }
    }

    var nAdded = 0;
    while (queue.length > 0) {
      var key = queue.pop();
      queued.delete(key);
      var a = Math.floor(key / nPoints), b = key - a * nPoints;
      var edgeRing = getEdgeRing(a, b, edgeTetrahedra.get(key), tetrahedra);
      if (!edgeRing) {
        continue;
      }
      var gaps = getEdgeGaps(edgeRing.ring, edgeRing.closed, inShape, radii);
      if (gaps.length < 2) {
        continue;
      }
      // Keep the gap open that needs the largest alpha to be filled. The
      // outside of the convex hull is never filled.
      var keep = 0;
      for (var i=1; i<gaps.length; ++i) {
        if (gaps[i].outside || (!gaps[keep].outside && gaps[i].cost > gaps[keep].cost)) {
          keep = i;
        }
      }
      for (var i=0; i<gaps.length; ++i) {
        if (i === keep) {
          continue;
        }
        for (var j=0; j<gaps[i].tetrahedra.length; ++j) {
          var t = gaps[i].tetrahedra[j];
          inShape[t] = true;
          ++nAdded;
          enqueue(t);
        }
      }
    }

    return nAdded;
  };

  /**
   * Test if the sphere defined by its center and radius is empty with respect to
   * the passed in points. Test checks squared distance between each point and the
   * sphere center, if it is equal/smaller radius, true is returned. False otherwise.
   */
  CATMAID.sphereIsEmpty = function(center, radiusSq, points) {
    radiusSq -= 0.0001; // Allow points on surface
    var d = center.length;
    for (var i=0, max=points.length; i<max; ++i) {
      var dSq = 0;
      var p = points[i];
      for (var j=0; j < d; ++j) {
        var c = p[j] - center[j];
        dSq += c * c;
      }
      if (dSq < radiusSq) {
        return false;
      }
    }
    return true;
  };

  /**
   * Simply return the value of "this" for the passed in index.
   */
  function indexToContent(i) {
    /* jshint validthis: true */
    return this[i];
  }

  /**
   * Get the center and radius of the smallest circumsphere of a triangle or
   * tetrahedron in 3D. Coordinates relative to the first point keep rounding
   * errors small. Flat simplices have an infinite radius. Other simplices are
   * handled by GeometryTools.
   *
   * @returns {Object} Center (a list of coordinates) and radius
   */
  CATMAID.getCircumsphere = function(points) {
    var a = points[0];
    if (points.length === 4 && a.length === 3) {
      var b = points[1], c = points[2], d = points[3];
      var ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      var vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      var wx = d[0] - a[0], wy = d[1] - a[1], wz = d[2] - a[2];
      // Cross products v x w, w x u and u x v
      var vwx = vy * wz - vz * wy, vwy = vz * wx - vx * wz, vwz = vx * wy - vy * wx;
      var wux = wy * uz - wz * uy, wuy = wz * ux - wx * uz, wuz = wx * uy - wy * ux;
      var uvx = uy * vz - uz * vy, uvy = uz * vx - ux * vz, uvz = ux * vy - uy * vx;
      var det = 2 * (ux * vwx + uy * vwy + uz * vwz);
      if (det === 0) {
        return { center: [NaN, NaN, NaN], radius: Number.POSITIVE_INFINITY };
      }
      var uu = ux * ux + uy * uy + uz * uz;
      var vv = vx * vx + vy * vy + vz * vz;
      var ww = wx * wx + wy * wy + wz * wz;
      var ox = (uu * vwx + vv * wux + ww * uvx) / det;
      var oy = (uu * vwy + vv * wuy + ww * uvy) / det;
      var oz = (uu * vwz + vv * wuz + ww * uvz) / det;
      return {
        center: [a[0] + ox, a[1] + oy, a[2] + oz],
        radius: Math.sqrt(ox * ox + oy * oy + oz * oz),
      };
    } else if (points.length === 3 && a.length === 3) {
      var b = points[1], c = points[2];
      var ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      var vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      // Normal n = u x v
      var nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      var nn = nx * nx + ny * ny + nz * nz;
      if (nn === 0) {
        return { center: [NaN, NaN, NaN], radius: Number.POSITIVE_INFINITY };
      }
      var uu = ux * ux + uy * uy + uz * uz;
      var vv = vx * vx + vy * vy + vz * vz;
      // o = (|u|^2 (v x n) + |v|^2 (n x u)) / (2 |n|^2)
      var ox = (uu * (vy * nz - vz * ny) + vv * (ny * uz - nz * uy)) / (2 * nn);
      var oy = (uu * (vz * nx - vx * nz) + vv * (nz * ux - nx * uz)) / (2 * nn);
      var oz = (uu * (vx * ny - vy * nx) + vv * (nx * uy - ny * ux)) / (2 * nn);
      return {
        center: [a[0] + ox, a[1] + oy, a[2] + oz],
        radius: Math.sqrt(ox * ox + oy * oy + oz * oz),
      };
    }
    return {
      center: GeometryTools.circumcenter(points),
      radius: GeometryTools.circumradius(points),
    };
  };

  /**
   * Calculate alpha complex.
   *
   * @param {integer} minD Minimum simplex order for which to provide intervals
   */
  CATMAID.alphaIntervalComplex = function(points, minD) {
    var util = GeometryTools.simplicialComplex;
    var getCircumsphere = CATMAID.getCircumsphere;
    var sphereIsEmpty = CATMAID.sphereIsEmpty;

    // Get all Delaunay tetrahedrons
    var r = GeometryTools.delaunayTriangulate(points);

    if (0 === r.length) {
      return {
        'points': points,
        'cells': null,
        'meta': null,
      };
    }

    // The boundary is the delaunay triangulation (i.e. the convex hull)
    var boundary = GeometryTools.simplicialComplexBoundary(r);

    // Order of start simplex, e.g. if there are four points we start with a
    // 3-simplex.
    var d = r[0].length - 1;

    // Simplices will have one entry for each d >= k >= minD, each one being an
    // array of simplices for each dimension.
    var simplices = {};
    // Meta will have one entry for each d >= k >= minD. This entry is an
    // object with two fields, "b" and "i", each one containing a list with
    // intervals, one for each simplex, matching the entries in the simplices
    // object for this dimension. The two field have the following meaning:
    //
    // b: A list of alpha values, one for each simplex, from which on a simplex is
    // part of the alpha complex. If alpha is smaller than the corresponding "i"
    // value, the simplex is part of the boundary.
    //
    // i: A list of alpha, one for each simplex, from which on a simplex is not
    // only part of the alpha complex, but specifically part of its interior.
    // Alpha values lower than this "i" value and at least a value of the
    // corresponding boundary value, indicate that the simplex in question is part
    // of the boundary.
    var meta = {};

    // d-simplices are the trivial case, they are inside the alpha complex by
    // definition.
    simplices[d] = r;
    var bD = [];
    var iD = new Array(r.length);
    var radiiD = new Array(r.length);
    meta[d] = {
      b: bD,
      i: iD,
      r: radiiD
    };
    var tmpDSimplex = new Array(r[0].length);
    for (var t=0, max=r.length; t<max; ++t) {
      var cell = r[t];
      for(var i=0; i<cell.length; ++i) {
        tmpDSimplex[i] = points[cell[i]];
      }
      // Radius of smallest circumsphere
      var sigmaI = getCircumsphere(tmpDSimplex).radius;
      // Boundary intervals are set to undefined by default, because by definition
      // all d-simplices are inside the complex, hence the interior is set to the
      // radius of the current simplex' circumsphere radius.
      iD[t] = sigmaI;
      // Store radius separately, because the i array is constructed differently
      // for lower rang simplices.
      radiiD[t] = sigmaI;
    }

    // Iterate over all lower order simplices until minimum order is reached
    minD = minD || 0;
    for (var k=d-1; k>=minD; --k) {
      // Find all k-simplices
      var kSimplices = util.unique(util.skeleton(simplices[k+1], k));
      simplices[k] = kSimplices;

      // Prepare interval and radii arrays
      var bK = new Array(kSimplices.length);
      var iK = new Array(kSimplices.length);
      var rK = new Array(kSimplices.length);
      meta[k] = {
        b: bK,
        i: iK,
        r: rK
      };

      if (0 === kSimplices.length) {
        break;
      }

      // Map k simplices to d simplices (e.g. triangles to tetrehedra). Also map k
      // simplices to its k+1 simplices (super simplices), which re-uses the d
      // simplex mapping, if k+1 == d.(so there is no need to recompute).
      var dSimplices = simplices[d];
      var dSimplexMap =util.incidence(kSimplices, dSimplices);
      var dMeta = meta[d];
      var superSimplices = simplices[k+1];
      var superSimplexMap =  (k + 1 === d) ? dSimplexMap : util.incidence(kSimplices, superSimplices);
      var superMeta = meta[k+1];
      var convexHullMap = util.incidence(kSimplices, boundary);

      var tmpKSimplex = new Array(kSimplices[0].length);
      for (var t=0, max=kSimplices.length; t<max; ++t) {
        var cell = kSimplices[t];
        // Construct each k-simplex for further inspection
        for(var i=0; i<cell.length; ++i) {
          tmpKSimplex[i] = points[cell[i]];
        }
        // Radius and center of smallest circumsphere
        var sphereI = getCircumsphere(tmpKSimplex);
        var sigmaI = sphereI.radius;
        var centerI = sphereI.center;

        var a,b;
        // Find k+1-simplices and their indices
        var superSimplexIndicesT = superSimplexMap[t];
        var superSimplicesT = superSimplexIndicesT.map(indexToContent, superSimplices);
        // The cirumsphere of the k-simplex is empty if sigmaI is smaller than the
        // distance to the closest neighbor. The closest neighbor will be one of
        // the vertices of the current k-simplexes super-simplices (k+1). These in
        // turn are available through the index.
        var superSimplexTPoints = util.unique(util.skeleton(superSimplicesT, 0))
          .map(indexToContent, points);
        // FIXME: Remove k-simplex points from super set
        var circumsphereEmpty = sphereIsEmpty(centerI, sigmaI * sigmaI, superSimplexTPoints);
        if (circumsphereEmpty) {
          a = sigmaI;
        } else {
          // This simplex is only part of the alpha shape, if one of its
          // super-simplices is part of the alpha complex. This is if alpha is
          // bigger than the minimum of the (already computed) super-simplex
          // radii: a = min {aU | BU = (aU , bu), ∆U (k + 1)-Simplex, T ⊂ U}.
          // Find minimum super-simplex radii (already computed):
          var minSsa = superMeta.b[superSimplexIndicesT[0]];
          if (undefined === minSsa) {
            // TODO: Find better solution to have this work if k+1 == d? Currently
            // d-simplices have no boundary information assigned.
            var minSsa = superMeta.r[superSimplexIndicesT[0]];
          }
          for (var ss=1, ssmax=superSimplexIndicesT.length; ss<ssmax; ++ss) {
            var ssa = superMeta.b[superSimplexIndicesT[ss]];
            if (undefined === ssa) {
              // TODO: Find better solution to have this work if k+1 == d? Currently
              // d-simplices have no boundary information assigned.
              ssa = superMeta.r[superSimplexIndicesT[ss]];
            }
            if (ssa < minSsa) {
              minSsa = ssa;
            }
          }
          a = minSsa;
        }

        var isOnConvexHull = (0 !== convexHullMap[t].length);
        if (isOnConvexHull) {
          // If the current simplex is part of the convex hull of the point set,
          // then it is obviously on the boundary of the alpha complex.
          b = Number.POSITIVE_INFINITY;
        } else {
          // The simlex is not part of the convex hull and it lies in the interior
          // if and only if all its d-dimensional super-simplices are part of the
          // alpha-complex, i.e. alpha is larger than the largest of their radii.
          var dSimplexIndicesT = dSimplexMap[t];
          var maxDsa = dMeta.r[dSimplexIndicesT[0]];
          for (var ds=1, dsmax=dSimplexIndicesT.length; ds<dsmax; ++ds) {
            var dsa = dMeta.r[dSimplexIndicesT[ds]];
            if (dsa > maxDsa) {
              maxDsa = dsa;
            }
          }
          b = maxDsa;
        }

        // Set new intervals
        bK[t] = a;
        iK[t] = b;
        rK[t] = sigmaI;
      }
    }

    return {
      'points': points,
      'cells': simplices,
      'meta': meta,
      'maxD': d,
      'minD': minD
    };
  };

})(CATMAID);

