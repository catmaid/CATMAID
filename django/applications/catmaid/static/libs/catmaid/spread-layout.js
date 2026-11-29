(function(CATMAID) {

  "use strict";

  /**
   * Run the Spread layout like Cytoscape.js 2 did: a force-directed layout of
   * all nodes in a web worker, followed by the Voronoi based spreading of the
   * Spread extension. The Spread extension for Cytoscape.js 3 replaced the
   * first step with a cose pre-layout, which blocks the page, even for small
   * graphs. The worker is shared with Graph Widget 2. Locked nodes keep their
   * position.
   *
   * @param {Object} cy      The Cytoscape.js instance to lay out
   * @param {Object} options Options of the Spread layout. The number of
   *                         force-directed iterations is read from
   *                         maxFruchtermanReingoldIterations (default 50).
   * @return {Object} A handle with a stop() function, which cancels the layout
   *                  if it is still in its first step.
   */
  CATMAID.runSpreadLayout = function(cy, options) {
    var spreadOptions = Object.assign({}, options, {prelayout: false});
    var nodes = cy.nodes();
    var padding = options.padding === undefined ? 20 : options.padding;
    var width = cy.width() - 2 * padding;
    var height = cy.height() - 2 * padding;
    if (nodes.length < 2 || width <= 0 || height <= 0) {
      cy.layout(spreadOptions).run();
      return {stop: function() {}};
    }

    var workerUrl = URL.createObjectURL(new Blob(
        ['(' + CATMAID.GraphWidget2.forceDirectedLayoutWorker.toString() + ')();'],
        {type: 'application/javascript'}));
    var worker = new Worker(workerUrl);
    var stopped = false;
    var stop = function() {
      if (stopped) return;
      stopped = true;
      worker.terminate();
      URL.revokeObjectURL(workerUrl);
    };
    var finish = function(positions) {
      if (stopped) return;
      stop();
      if (cy.destroyed()) return;
      if (positions) {
        nodes.positions(function(node, i) { return positions[i]; });
      }
      cy.layout(spreadOptions).run();
    };
    worker.onmessage = function(event) { finish(event.data); };
    worker.onerror = function(event) {
      CATMAID.warn("Couldn't compute the force-directed layout: " + event.message);
      finish(null);
    };
    worker.postMessage({
      nodeIds: nodes.map(function(node) { return node.id(); }),
      edges: cy.edges().map(function(edge) { return [edge.source().id(), edge.target().id()]; }),
      width: width,
      height: height,
      iterations: options.maxFruchtermanReingoldIterations || 50,
      minDist: options.minDist === undefined ? 20 : options.minDist,
    });
    return {stop: stop};
  };

})(CATMAID);
