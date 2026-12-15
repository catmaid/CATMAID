(function(CATMAID) {

  "use strict";

  var SVG_NS = 'http://www.w3.org/2000/svg';

  /**
   * Get the screen positions of all grid lines in a view along one axis. Grid
   * lines are at multiples of the cell size in project space. Each line is
   * rounded independently of the view position, so that all lines move
   * together when the view is panned.
   *
   * @param {number} min      View start in project space, relative to the grid
   * @param {number} max      View end in project space, relative to the grid
   * @param {number} cellSize Cell size in project space
   * @param {number} pxScale  Screen pixels per project space unit
   * @return {number[]} Line positions in screen pixels, relative to the view start
   */
  var gridLinePositions = function(min, max, cellSize, pxScale) {
    var origin = Math.round(min * pxScale);
    var positions = [];
    for (var i = Math.ceil(min / cellSize), last = Math.floor(max / cellSize); i <= last; ++i) {
      positions.push(Math.round(i * cellSize * pxScale) - origin);
    }
    return positions;
  };

  /**
   * A GridLayer object can render a SVG grid to a view. Its offset is relative to
   * the project's origin.
   */
  var GridLayer = function(stackViewer, options) {
    this.stackViewer = stackViewer;
    // Make sure there is an options object
    options = options || {};
    this.opacity = 1;
    this.isHideable = true;
    this.lineColor = options.lineColor || '#FFFFFF';
    this.lineWidth = options.lineWidth || 2;
    // Cell width and cell height in nanometers
    this.cellWidth = options.cellWidth || 1000;
    this.cellHeight = options.cellHeight || 1000;
    this.xOffset = options.xOffset || 0;
    this.yOffset = options.yOffset || 0;

    // Create grid view, aligned to the upper left
    this.view = document.createElement("div");
    this.view.style.position = "absolute";
    this.view.style.left = 0;
    this.view.style.top = 0;

    // Append it to DOM
    stackViewer.getView().appendChild(this.view);

    // Create SVG with a single path for all grid lines
    this.svg = document.createElementNS(SVG_NS, 'svg');
    this.svg.style.overflow = 'hidden';
    this.svg.style.position = 'relative';
    this.view.appendChild(this.svg);
    this.path = document.createElementNS(SVG_NS, 'path');
    this.path.setAttribute('fill', 'none');
    this.svg.appendChild(this.path);
    this.setSize(stackViewer.viewWidth, stackViewer.viewHeight);
  };

  GridLayer.prototype = {};

  GridLayer.prototype.getLayerName = function()
  {
    return "Grid";
  };

  GridLayer.prototype.setOpacity = function( val )
  {
      this.view.style.opacity = val;
      this.opacity = val;
  };

  GridLayer.prototype.getOpacity = function()
  {
      return this.opacity;
  };

  /**
   * Allows to set all grid options at once. Options that aren't valid numbers
   * are ignored. Offsets can be zero, sizes have to be positive.
   */
  GridLayer.prototype.setOptions = function(cellWidth, cellHeight, xOffset, yOffset, lineWidth)
  {
    var isPositive = function(v) { return Number.isFinite(v) && v > 0; };
    if (isPositive(cellWidth)) this.cellWidth = cellWidth;
    if (isPositive(cellHeight)) this.cellHeight = cellHeight;
    if (Number.isFinite(xOffset)) this.xOffset = xOffset;
    if (Number.isFinite(yOffset)) this.yOffset = yOffset;
    if (isPositive(lineWidth)) this.lineWidth = lineWidth;
  };

  GridLayer.prototype.setSize = function(width, height)
  {
    this.svg.setAttribute('width', width);
    this.svg.setAttribute('height', height);
  };

  GridLayer.prototype.resize = function(width, height)
  {
    this.setSize(width, height);
    this.redraw();
  };

  GridLayer.prototype.redraw = function(completionCallback)
  {
    // Get view box in local/stack and world/project coordinates
    var localViewBox = this.stackViewer.createStackViewBox();
    var worldViewBox = this.stackViewer.primaryStack.createStackToProjectBox(localViewBox);

    // TODO: Make this work with different orientations
    var resolution = this.stackViewer.primaryStack.resolution;
    var width = (localViewBox.max.x - localViewBox.min.x) * this.stackViewer.scale;
    var height = (localViewBox.max.y - localViewBox.min.y) * this.stackViewer.scale;

    var segments = [];
    // Horizontal lines
    gridLinePositions(worldViewBox.min.y - this.yOffset, worldViewBox.max.y - this.yOffset,
        this.cellHeight, this.stackViewer.scale / resolution.y).forEach(function(y) {
      segments.push("M0," + y + "H" + width);
    });
    // Vertical lines
    gridLinePositions(worldViewBox.min.x - this.xOffset, worldViewBox.max.x - this.xOffset,
        this.cellWidth, this.stackViewer.scale / resolution.x).forEach(function(x) {
      segments.push("M" + x + ",0V" + height);
    });
    this.path.setAttribute('d', segments.join(''));
    this.path.setAttribute('stroke', this.lineColor);
    this.path.setAttribute('stroke-width', this.lineWidth);

    if (completionCallback) {
        completionCallback();
    }

    return;
  };

  GridLayer.prototype.unregister = function()
  {
    this.stackViewer.getView().removeChild(this.view);
  };

  // Export the grid layer into the CATMAID namespace
  CATMAID.GridLayer = GridLayer;

})(CATMAID);
