QUnit.test('Volume test', function( assert ) {

  // Test volume intersector on box
  (function() {
    var geometry = new THREE.BoxBufferGeometry(1, 1, 1);
    var mesh = new THREE.Mesh(geometry);
    var intersector = CATMAID.Volumes.makeIntersector(mesh);
    var point = new THREE.Vector3();

    point.set(0, 0, 0);
    assert.ok(intersector.contains(point), "Box mesh contains point within");
    point.set(0, 0.5, 0);
    assert.ok(!intersector.contains(point), "Box mesh does not contain point on surface");
    point.set(0, 0.5, 0.5);
    assert.ok(!intersector.contains(point), "Box mesh does not contains point on corner");
    point.set(1.5, 0.5, 0.5);
    assert.ok(!intersector.contains(point), "Box mesh does not contain point");
  })();

  // Test volume intersector on sphere
  (function() {
    var geometry = new THREE.SphereBufferGeometry(0.5, 16, 16);
    var mesh = new THREE.Mesh(geometry);
    var intersector = CATMAID.Volumes.makeIntersector(mesh);
    var point = new THREE.Vector3();

    point.set(0, 0, 0);
    assert.ok(intersector.contains(point), "Sphere mesh contains point within");
//    point.set(0, 0.5, 0);
//    assert.ok(!intersector.contains(point), "Sphere mesh does not contain point on surface");
//    point.set(0, 0.5, 0.5);
//    assert.ok(!intersector.contains(point), "Sphere mesh does not contains point on corner");
//    point.set(1.5, 0.5, 0.5);
//    assert.ok(!intersector.contains(point), "Sphere mesh does not contain point");
  })();

  // Test volume intersector on torus
  (function() {
    var geometry = new THREE.TorusBufferGeometry(100, 40, 32, 32);
    var mesh = new THREE.Mesh(geometry);
    var intersector = CATMAID.Volumes.makeIntersector(mesh);
    var point = new THREE.Vector3();

    point.set(100, 0, 0);
    assert.ok(intersector.contains(point), "Torus mesh contains point within");
    point.set(0, 0, 0);
    assert.ok(!intersector.contains(point), "Torus mesh does not contain point");
  })();

});

QUnit.test('Volumes: closed mesh check', function(assert) {
  var points = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 1], [-1, 1, 1]];
  var tetrahedron = [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]];

  var check = CATMAID.checkTriangleMesh([points, tetrahedron]);
  assert.ok(check.closed, "A tetrahedron surface is closed");
  assert.strictEqual(check.nEdges, 6, "A tetrahedron surface has six edges");

  check = CATMAID.checkTriangleMesh([points, tetrahedron.slice(1)]);
  assert.notOk(check.closed, "A surface with a missing triangle isn't closed");
  assert.strictEqual(check.nOpenEdges, 3, "The missing triangle's edges are open");

  // A second tetrahedron that shares only the edge 1-2 with the first one
  var touching = tetrahedron.concat([[1, 2, 4], [1, 4, 5], [1, 5, 2], [2, 5, 4]]);
  check = CATMAID.checkTriangleMesh([points, touching]);
  assert.notOk(check.closed, "Two tetrahedra touching at an edge aren't closed");
  assert.strictEqual(check.nNonManifoldEdges, 1, "The shared edge is non-manifold");
  assert.strictEqual(check.nOpenEdges, 0, "Two tetrahedra touching at an edge have no open edges");

  check = CATMAID.checkTriangleMesh([points, [[0, 1, 1]]]);
  assert.strictEqual(check.nDegenerateFaces, 1, "Faces with repeated points are found");
});

QUnit.test('Volumes: closing non-manifold edges', function(assert) {
  // Four tetrahedra around the edge 0-1
  var points = [[0, 0, -1], [0, 0, 1], [1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0]];
  var tetrahedra = [[0, 1, 2, 3], [0, 1, 3, 4], [0, 1, 4, 5], [0, 1, 5, 2]];
  var radii = [1, 1, 1, 2];
  // Opposite tetrahedra only share the edge 0-1
  var inShape = [true, false, true, false];

  var faces = CATMAID.getTetrahedraBoundary(points, tetrahedra, inShape);
  var check = CATMAID.checkTriangleMesh([points, faces]);
  assert.strictEqual(check.nNonManifoldEdges, 1, "Opposite tetrahedra share a non-manifold edge");

  var nAdded = CATMAID.closeNonManifoldEdges(tetrahedra, radii, inShape);
  assert.strictEqual(nAdded, 1, "One tetrahedron is added");
  assert.deepEqual(inShape, [true, true, true, false],
      "The gap that needs the smaller alpha is filled");

  faces = CATMAID.getTetrahedraBoundary(points, tetrahedra, inShape);
  assert.ok(CATMAID.checkTriangleMesh([points, faces]).closed, "The boundary is closed");
  assert.ok(signedVolume(points, faces) > 0, "Faces point outwards");
});

QUnit.test('Volumes: alpha shapes are closed', function(assert) {
  // A small point set with an alpha shape that has a non-manifold edge for
  // an alpha of 30.
  var points = [[51, 18, 16], [15, 28, 93], [1, 89, 14], [23, 28, 79],
      [41, 54, 90], [45, 18, 43], [84, 33, 25], [60, 11, 96], [56, 82, 58],
      [2, 73, 93], [62, 43, 67], [92, 72, 97]];

  [false, true].forEach(function(filterTriangles) {
    var mode = filterTriangles ? "Triangle filter" : "Tetrahedra filter";
    var volume = new CATMAID.AlphaShapeVolume({alpha: 30, closeHoles: false});
    volume.filterTriangles = filterTriangles;
    var faces = volume.createMesh(points);
    assert.notOk(volume.meshCheck.closed, mode + ": the mesh isn't closed without repair");
    assert.ok(volume.meshCheck.nNonManifoldEdges > 0,
        mode + ": non-manifold edges are found");

    volume.closeHoles = true;
    faces = volume.filterMesh();
    assert.ok(volume.meshCheck.closed, mode + ": the mesh is closed after repair");
    assert.ok(CATMAID.checkTriangleMesh([points, faces]).closed,
        mode + ": the returned faces are closed");
    assert.ok(volume.meshCheck.repair, mode + ": the repair is reported");
    assert.ok(signedVolume(points, faces) > 0, mode + ": faces point outwards");
  });

  // Without non-manifold edges, nothing is changed
  var volume = new CATMAID.AlphaShapeVolume({alpha: 1000});
  volume.filterTriangles = true;
  volume.createMesh(points);
  assert.ok(volume.meshCheck.closed, "A large alpha creates a closed mesh");
  assert.notOk(volume.meshCheck.repair, "A closed mesh isn't repaired");
});

QUnit.test('Volumes: convex hull and alpha shape options', function(assert) {
  [CATMAID.ConvexHullVolume, CATMAID.AlphaShapeVolume].forEach(function(Volume) {
    assert.strictEqual(new Volume({}).respectRadius, true,
        "Node radii are respected by default");
    assert.strictEqual(new Volume({respectRadius: false}).respectRadius, false,
        "Node radii can be ignored");
  });

  var sandbox = sinon.sandbox.create();
  var createTriangleMeshes = sandbox.stub(CATMAID.ConvexHullVolume, 'createTriangleMeshes');
  var createMesh = function() {};
  CATMAID.ConvexHullVolume.showCompartments({}, {}, false, '#FFFFFF', 0.5, createMesh);
  assert.strictEqual(createTriangleMeshes.firstCall.args[2], false,
      "showCompartments() passes on respectRadius");
  assert.strictEqual(createTriangleMeshes.firstCall.args[3], createMesh,
      "showCompartments() passes on createMesh");
  sandbox.restore();
});

QUnit.test('Volumes: circumspheres', function(assert) {
  var sphere = CATMAID.getCircumsphere([[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]]);
  assert.ok(Math.abs(sphere.radius - Math.sqrt(3)) < 1e-12, "Tetrahedron radius is correct");
  assert.ok(sphere.center.every(function(c) { return Math.abs(c) < 1e-12; }),
      "Tetrahedron center is correct");

  // Far from the origin, like CATMAID coordinates
  sphere = CATMAID.getCircumsphere([[500001, 300001, 100001], [500001, 299999, 99999],
      [499999, 300001, 99999], [499999, 299999, 100001]]);
  assert.ok(Math.abs(sphere.radius - Math.sqrt(3)) < 1e-9,
      "Tetrahedron radius is correct far from the origin");

  sphere = CATMAID.getCircumsphere([[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0]]);
  assert.strictEqual(sphere.radius, Number.POSITIVE_INFINITY,
      "A flat tetrahedron has an infinite radius");

  sphere = CATMAID.getCircumsphere([[0, 0, 5], [2, 0, 5], [0, 2, 5]]);
  assert.ok(Math.abs(sphere.radius - Math.sqrt(2)) < 1e-12, "Triangle radius is correct");
  assert.deepEqual(sphere.center, [1, 1, 5], "Triangle center is correct");

  sphere = CATMAID.getCircumsphere([[0, 0, 0], [1, 1, 1], [2, 2, 2]]);
  assert.strictEqual(sphere.radius, Number.POSITIVE_INFINITY,
      "A flat triangle has an infinite radius");
});

QUnit.test('Volumes: Delaunay triangulation', function(assert) {
  // A random point set and a grid, in which many points are cospherical and
  // coplanar, which needs exact orientation tests.
  var seed = 1;
  var random = function() {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  var randomPoints = [];
  for (var i=0; i<60; ++i) {
    randomPoints.push([random() * 1000, random() * 1000, random() * 1000]);
  }
  var gridPoints = [];
  for (var x=0; x<4; ++x) {
    for (var y=0; y<4; ++y) {
      for (var z=0; z<3; ++z) {
        gridPoints.push([50000 + x * 40, 20000 + y * 40, 10000 + z * 45]);
      }
    }
  }

  [['Random points', randomPoints], ['Grid points', gridPoints]].forEach(function(test) {
    var name = test[0], points = test[1];
    var tetrahedra = GeometryTools.delaunayTriangulate(points);
    var inShape = tetrahedra.map(function() { return true; });
    var hull = CATMAID.getTetrahedraBoundary(points, tetrahedra, inShape);
    assert.ok(CATMAID.checkTriangleMesh([points, hull]).closed,
        name + ": the boundary of all tetrahedra is closed");

    // No tetrahedron is inverted and together they fill the convex hull
    // exactly once. With cospherical points, some tetrahedra can be flat.
    var orientations = new Set(tetrahedra.map(function(t) {
      return Math.sign(signedVolume(points, [[t[0], t[1], t[2]], [t[0], t[2], t[3]],
          [t[0], t[3], t[1]], [t[1], t[3], t[2]]]));
    }));
    orientations.delete(0);
    assert.strictEqual(orientations.size, 1,
        name + ": all tetrahedra that aren't flat have the same orientation");
    var tetrahedraVolume = tetrahedra.reduce(function(sum, t) {
      return sum + Math.abs(signedVolume(points, [[t[0], t[1], t[2]], [t[0], t[2], t[3]],
          [t[0], t[3], t[1]], [t[1], t[3], t[2]]]));
    }, 0);
    var hullVolume = signedVolume(points, hull);
    assert.ok(Math.abs(tetrahedraVolume - hullVolume) < 1e-6 * hullVolume,
        name + ": the tetrahedra fill the convex hull");
  });
});

function signedVolume(points, faces) {
  // Relative to a point of the mesh to keep rounding errors small
  var o = points[faces[0][0]];
  var relative = function(p) {
    return [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
  };
  return faces.reduce(function(sum, f) {
    var a = relative(points[f[0]]), b = relative(points[f[1]]), c = relative(points[f[2]]);
    return sum + (a[0] * (b[1] * c[2] - b[2] * c[1]) -
        a[1] * (b[0] * c[2] - b[2] * c[0]) +
        a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }, 0);
}

