QUnit.test('Graph Widget 2: skeleton parts', function(assert) {
  // Arbor: 1 -> 2 -> 3 -> 4 and 2 -> 5, split at node 3
  let parents = new Map([[1, null], [2, 1], [3, 2], [4, 3], [5, 2]]);
  let skeleton = {
    rootLabel: 'proximal',
    nodes: new Map(Array.from(parents.keys(), id => [id, {id: id}])),
    splitNodes: new Map([[3, {label: 'distal'}]]),
  };
  CATMAID.GraphWidget2.assignParts(skeleton, id => parents.get(id));

  assert.deepEqual(Array.from(skeleton.nodes.values(), node => [node.id, node.part]),
      [[1, 'proximal'], [2, 'proximal'], [3, 'distal'], [4, 'distal'], [5, 'proximal']],
      "Nodes downstream of a split node belong to its part");
  assert.deepEqual(skeleton.partLabels, ['proximal', 'distal'],
      "Part labels start with the part of the root");
  assert.strictEqual(skeleton.splitNodes.get(3).parentPart, 'proximal',
      "Split nodes know the part of their parent");

  // Without split nodes, there is only the whole skeleton
  skeleton.splitNodes = new Map();
  CATMAID.GraphWidget2.assignParts(skeleton, id => parents.get(id));
  assert.deepEqual(skeleton.partLabels, [null], "An unsplit skeleton has a single part");
  assert.ok(Array.from(skeleton.nodes.values()).every(node => node.part === null),
      "All nodes of an unsplit skeleton belong to it as a whole");
});

QUnit.test('Graph Widget 2: edges from links', function(assert) {
  let done = assert.async();
  let originalProject = window.project;
  let sandbox = sinon.sandbox.create();
  window.project = {id: 1};
  sandbox.stub(CATMAID.Connectors, 'linkTypes').returns(Promise.resolve([
    {relation: 'presynaptic_to', isreciprocal: false},
    {relation: 'postsynaptic_to', isreciprocal: false},
    {relation: 'gapjunction_with', isreciprocal: true},
    {relation: 'attached_to', isreciprocal: false},
    {relation: 'close_to', isreciprocal: true},
  ]));
  sandbox.stub(CATMAID.Connectors, 'linkPairs').returns(Promise.resolve({
    'synaptic-connector': {source: 'presynaptic_to', target: 'postsynaptic_to'},
    'gapjunction-connector': {source: 'gapjunction_with', target: 'gapjunction_with'},
    'attachment-connector': {source: 'attached_to', target: 'close_to'},
  }));

  // Links are [treenode ID, connector ID, relation, confidence, partner counts]
  let makeSkeleton = (id, nodeParts, links, splitNodes = new Map()) => ({
    model: {id: id},
    nodes: new Map(Object.entries(nodeParts).map(([nodeId, part]) =>
        [Number(nodeId), {id: Number(nodeId), part: part}])),
    links: links,
    splitNodes: splitNodes,
    partLabels: splitNodes.size === 0 ? [null] : ['proximal', 'distal'],
  });
  let widget = Object.create(CATMAID.GraphWidget2.prototype);
  Object.assign(widget, {
    groups: new Map(),
    memberGroups: new Map(),
    allowedNodeIds: null,
    selectedLinkTypes: new Set(['synaptic-connector', 'gapjunction-connector',
        'attachment-connector']),
    skeletons: new Map([
      [1, makeSkeleton(1, {11: null, 12: null}, [
        [11, 100, 'presynaptic_to', 5],
        [11, 200, 'gapjunction_with', 5],
        [12, 300, 'close_to', 5],
        // Autapse
        [11, 400, 'presynaptic_to', 4],
        [12, 400, 'postsynaptic_to', 5],
      ])],
      [2, makeSkeleton(2, {21: null}, [
        [21, 100, 'postsynaptic_to', 3],
        [21, 200, 'gapjunction_with', 5],
        [21, 300, 'attached_to', 5],
      ])],
      [3, makeSkeleton(3, {31: 'proximal', 33: 'distal'}, [
        [33, 100, 'postsynaptic_to', 5],
      ], new Map([[33, {label: 'distal'}]]))],
    ]),
  });

  let summarize = edges => edges.map(edge => [edge.id, edge.directed, edge.links])
      .sort((a, b) => a[0].localeCompare(b[0]));

  widget.computeEdges()
    .then(edges => {
      assert.deepEqual(summarize(edges), [
        ['attachment-connector_2_1', true, [[21, 300, 12, 5]]],
        ['gapjunction-connector_1_2', false, [[11, 200, 21, 5]]],
        ['synaptic-connector_1_1', true, [[11, 400, 12, 4]]],
        ['synaptic-connector_1_2', true, [[11, 100, 21, 3]]],
        ['synaptic-connector_1_3_1', true, [[11, 100, 33, 5]]],
      ], "Each link type and node pair gets one edge, with the less confident link's confidence");

      widget.selectedLinkTypes = new Set(['gapjunction-connector']);
      return widget.computeEdges();
    })
    .then(edges => {
      assert.deepEqual(edges.map(edge => edge.id), ['gapjunction-connector_1_2'],
          "Only selected link types are used");
    })
    .catch(error => assert.ok(false, `Unexpected error: ${error}`))
    .finally(() => {
      sandbox.restore();
      window.project = originalProject;
      done();
    });
});

QUnit.test('Graph Widget 2: force-directed layout worker', function(assert) {
  let done = assert.async();
  let workerUrl = URL.createObjectURL(new Blob(
      [`(${CATMAID.GraphWidget2.forceDirectedLayoutWorker.toString()})();`],
      {type: 'application/javascript'}));
  let worker = new Worker(workerUrl);
  let width = 400, height = 300;
  // A triangle, a pair and a single node: three components
  let nodeIds = ['a', 'b', 'c', 'd', 'e', 'f'];
  worker.onmessage = event => {
    let positions = event.data;
    assert.strictEqual(positions.length, nodeIds.length, "There is a position for each node");
    assert.ok(positions.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)),
        "All positions are numbers");
    assert.ok(positions.every(p => p.x >= 0 && p.x <= width && p.y >= 0 && p.y <= height),
        "All positions are inside the layout area");
    worker.terminate();
    URL.revokeObjectURL(workerUrl);
    done();
  };
  worker.postMessage({
    nodeIds: nodeIds,
    edges: [['a', 'b'], ['b', 'c'], ['c', 'a'], ['d', 'e']],
    width: width,
    height: height,
    iterations: 50,
    minDist: 20,
  });
});

QUnit.test('Graph Widget 2: filter input on joins and close', function(assert) {
  let originalProject = window.project;
  window.project = {id: 1};
  let joined = CATMAID.Skeletons.EVENT_SKELETONS_JOINED;
  let widget = new CATMAID.GraphWidget2();
  try {
    widget.filterInput = {skeletons: {1: {}, 2: {}, 3: {}}};
    // Skeleton 2 is joined into skeleton 1
    CATMAID.Skeletons.trigger(joined, 2, 1);
    assert.deepEqual(Object.keys(widget.filterInput.skeletons), ['2', '3'],
        "The arbor of the remaining skeleton is dropped after a join");
  } finally {
    widget.destroy();
    window.project = originalProject;
  }
  assert.deepEqual(widget.filterInput, {}, "Closing the widget drops the filter input");
  widget.filterInput = {skeletons: {3: {}}};
  CATMAID.Skeletons.trigger(joined, 1, 3);
  assert.ok(widget.filterInput.skeletons[3], "A closed widget ignores joins");
});
