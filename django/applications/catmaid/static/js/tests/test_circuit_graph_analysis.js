/* global
  CircuitGraphAnalysis
*/

QUnit.test('Betweenness centrality', function(assert) {
  var bc = CircuitGraphAnalysis.betweennessCentrality;
  var asObject = function(map) {
    var o = {};
    map.forEach(function(value, id) { o[id] = value; });
    return o;
  };

  assert.deepEqual(asObject(bc(['a', 'b'], [])), {a: 0, b: 0},
      "Nodes without edges have a centrality of zero");

  assert.deepEqual(asObject(bc([], [['a', 'b', 1], ['b', 'c', 1]])),
      {a: 0, b: 1, c: 0},
      "Nodes are taken from edges too and edges are directed");

  assert.deepEqual(asObject(bc(['d'], [['a', 'b', 1], ['c', 'b', 1]])),
      {d: 0, a: 0, b: 0, c: 0},
      "Paths follow edge directions");

  assert.deepEqual(asObject(bc([], [['a', 'b', 1], ['b', 'c', 1],
      ['a', 'd', 1], ['d', 'c', 1]])), {a: 0, b: 0.5, c: 0, d: 0.5},
      "Equally short paths share the centrality");

  assert.deepEqual(asObject(bc([], [['a', 'b', 1], ['b', 'c', 1], ['a', 'c', 3]])),
      {a: 0, b: 1, c: 0},
      "Edge weights are used as edge lengths");

  assert.deepEqual(asObject(bc([], [['a', 'b', 1], ['b', 'c', 1], ['a', 'c', 0],
      ['b', 'b', 1]])), {a: 0, b: 1, c: 0},
      "Edges with a weight of zero and self-edges are ignored");

  // Expected values computed with jsnetworkx 0.1.1, which CATMAID used before
  var edges = [['1', '2', 3], ['1', '3', 1], ['3', '2', 1], ['2', '4', 2],
      ['3', '4', 4], ['4', '5', 1], ['5', '1', 2], ['3', '6', 5], ['6', '5', 1],
      ['5', '7', 1], ['7', '4', 1], ['2', '6', 2]];
  assert.deepEqual(asObject(bc([], edges)),
      {'1': 12, '2': 12, '3': 12, '4': 9.5, '5': 20, '6': 4.5, '7': 2},
      "A weighted graph has the same centralities as with jsnetworkx");
});
