(function(CATMAID) {

  "use strict";

  /**
   * Interpolates the shape of a label between two painted sections, like
   * TrakEM2 does: each shape is turned into a signed distance transform
   * (negative inside, positive outside). For sections in between, both are
   * averaged, weighted by the distance to the painted sections. Voxels that
   * aren't positive are part of the interpolated shape.
   *
   * All coordinates are voxel coordinates in view orientation (see
   * CATMAID.PaintingLayer). Shapes are regions of a section with a mask, row
   * by row: {x0, y0, width, height, mask}.
   */
  const PaintingInterpolation = {};

  // Sections further apart than this aren't interpolated.
  PaintingInterpolation.MAX_SECTION_DISTANCE = 100;
  // The largest region (in voxels) of a section that is interpolated.
  PaintingInterpolation.MAX_REGION_SIZE = Math.pow(2, 24);
  // How far around painted voxels their label is read, if it continues there.
  // It is extended until the whole area is read.
  PaintingInterpolation.REGION_PADDING = 32;
  // How many sections are loaded and painted at the same time.
  PaintingInterpolation.PARALLEL_SECTIONS = 4;

  /**
   * Whether a voxel is part of a shape.
   */
  PaintingInterpolation.contains = function(shape, x, y) {
    let sx = x - shape.x0, sy = y - shape.y0;
    return sx >= 0 && sy >= 0 && sx < shape.width && sy < shape.height &&
        shape.mask[sx + shape.width * sy] === 1;
  };

  /**
   * The region that contains all passed in regions, with an empty mask.
   */
  PaintingInterpolation.unionRegion = function(...shapes) {
    let x0 = Math.min(...shapes.map(s => s.x0));
    let y0 = Math.min(...shapes.map(s => s.y0));
    let width = Math.max(...shapes.map(s => s.x0 + s.width)) - x0;
    let height = Math.max(...shapes.map(s => s.y0 + s.height)) - y0;
    return {x0, y0, width, height};
  };

  /**
   * The mask of a shape in another region.
   */
  PaintingInterpolation.maskInRegion = function(shape, region) {
    let mask = new Uint8Array(region.width * region.height);
    let fromX = Math.max(shape.x0, region.x0);
    let toX = Math.min(shape.x0 + shape.width, region.x0 + region.width);
    let fromY = Math.max(shape.y0, region.y0);
    let toY = Math.min(shape.y0 + shape.height, region.y0 + region.height);
    if (fromX >= toX) return mask;
    for (let y = fromY; y < toY; ++y) {
      let o = shape.width * (y - shape.y0) - shape.x0;
      mask.set(shape.mask.subarray(o + fromX, o + toX),
          fromX - region.x0 + region.width * (y - region.y0));
    }
    return mask;
  };

  /**
   * Reduce the region of a shape to its bounding box, null if it is empty.
   */
  PaintingInterpolation.crop = function({x0, y0, width, height, mask}) {
    let minX = width, minY = height, maxX = -1, maxY = -1;
    for (let y = 0, i = 0; y < height; ++y) {
      for (let x = 0; x < width; ++x, ++i) {
        if (!mask[i]) continue;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    if (maxX < 0) return null;
    let region = {x0: x0 + minX, y0: y0 + minY, width: maxX - minX + 1, height: maxY - minY + 1};
    region.mask = PaintingInterpolation.maskInRegion({x0, y0, width, height, mask}, region);
    return region;
  };

  /**
   * The signed distance transform of a mask: distances to the shape outside
   * of it, negative distances to the outside within it.
   *
   * @param {Array} spacing (optional) Voxel size [x, y], default: [1, 1]
   */
  PaintingInterpolation.signedDistance = function(mask, width, height, spacing = [1, 1]) {
    let result = CATMAID.PaintingCopyMatch.distance(mask, width, height, 0, spacing);
    let inside = CATMAID.PaintingCopyMatch.distance(mask, width, height, 1, spacing);
    for (let i = 0; i < result.length; ++i) {
      result[i] -= inside[i];
    }
    return result;
  };

  /**
   * Prepare interpolating between two shapes. Returns null if they don't
   * overlap: then there is no meaningful shape in between. Otherwise, a
   * function is returned that computes the shape for a position t between
   * the first (0) and the second one (1). Interpolated shapes contain the
   * overlap of both shapes and are part of their union, so the common
   * region of both is large enough.
   */
  PaintingInterpolation.interpolator = function(a, b, spacing = [1, 1]) {
    let region = PaintingInterpolation.unionRegion(a, b);
    let {width, height} = region;
    let maskA = PaintingInterpolation.maskInRegion(a, region);
    let maskB = PaintingInterpolation.maskInRegion(b, region);
    if (!maskA.some((v, i) => v && maskB[i])) return null;
    let distanceA = PaintingInterpolation.signedDistance(maskA, width, height, spacing);
    let distanceB = PaintingInterpolation.signedDistance(maskB, width, height, spacing);
    return t => {
      let mask = new Uint8Array(width * height);
      for (let i = 0; i < mask.length; ++i) {
        mask[i] = (1 - t) * distanceA[i] + t * distanceB[i] <= 0 ? 1 : 0;
      }
      return Object.assign({mask}, region);
    };
  };

  /**
   * Convert a shape to another scale level: voxels are set if their center
   * is part of the shape. Shapes that are too thin for this set all voxels
   * they touch.
   *
   * @param {Object} from, to Downsampling factors ({x, y}) of both levels
   */
  PaintingInterpolation.resample = function(shape, from, to) {
    let rx = from.x / to.x, ry = from.y / to.y;
    if (rx === 1 && ry === 1) return shape;
    let x0 = Math.floor(shape.x0 * rx), y0 = Math.floor(shape.y0 * ry);
    let width = Math.ceil((shape.x0 + shape.width) * rx) - x0;
    let height = Math.ceil((shape.y0 + shape.height) * ry) - y0;
    let result = {x0, y0, width, height, mask: new Uint8Array(width * height)};
    let found = false;
    for (let y = 0; y < height; ++y) {
      let sy = Math.floor((y0 + y + 0.5) / ry);
      for (let x = 0; x < width; ++x) {
        if (PaintingInterpolation.contains(shape, Math.floor((x0 + x + 0.5) / rx), sy)) {
          result.mask[x + width * y] = 1;
          found = true;
        }
      }
    }
    if (!found) {
      for (let y = 0; y < shape.height; ++y) {
        for (let x = 0; x < shape.width; ++x) {
          if (shape.mask[x + shape.width * y]) {
            result.mask[Math.floor((shape.x0 + x) * rx) - x0 +
                width * (Math.floor((shape.y0 + y) * ry) - y0)] = 1;
          }
        }
      }
    }
    return result;
  };

  /**
   * The sections painted with each label, in the order they were painted
   * last. An entry has a scale level, a section (z) of this level, the
   * bounds of the painted voxels and a mask of them, and a version that
   * changes with each change of the section.
   */
  class PaintedSections {
    /**
     * @param {Array} factors Downsampling factors ({x, y, z}) of each scale
     *                        level, in view orientation
     */
    constructor(factors) {
      this.factors = factors;
      // Lists of entries by label, the section painted last comes first.
      this.labels = new Map();
    }

    clear() {
      this.labels.clear();
    }

    get(label) {
      return this.labels.get(label) || [];
    }

    /**
     * Whether an entry is in a section of a scale level.
     */
    isSection(entry, level, z) {
      let a = this.factors[entry.level].z, b = this.factors[level].z;
      return a >= b ? Math.floor(z * b / a) === entry.z : Math.floor(entry.z * a / b) === z;
    }

    /**
     * The section painted last with a label, other than the passed in one.
     */
    lastOther(label, level, z) {
      return this.get(label).find(e => !this.isSection(e, level, z)) || null;
    }

    remove(label, entry) {
      this.labels.set(label, this.get(label).filter(e => e !== entry));
    }

    /**
     * Remember voxels ([x, y], view coordinates) painted with a label.
     */
    add(label, level, z, voxels) {
      if (voxels.length === 0) return;
      let entries = this.get(label);
      let entry = entries.find(e => this.isSection(e, level, z));
      if (entry) {
        if (entry.level !== level) {
          // Continue on the finer one of both levels. Its data has to be
          // up to date before it is used.
          let fine = Math.min(level, entry.level);
          if (entry.level !== fine) {
            Object.assign(entry, PaintingInterpolation.resample(entry,
                this.factors[entry.level], this.factors[fine]), {level: fine, z});
          } else {
            let from = this.factors[level], to = this.factors[fine];
            voxels = voxels.map(([x, y]) => [Math.floor((x + 0.5) * from.x / to.x),
                Math.floor((y + 0.5) * from.y / to.y)]);
          }
          entry.mixedLevels = true;
        }
      } else {
        entry = {level, z, x0: 0, y0: 0, width: 0, height: 0, mask: new Uint8Array(0),
            mixedLevels: false, version: 0};
      }

      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let [x, y] of voxels) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      let region = {x0: minX, y0: minY, width: maxX - minX + 1, height: maxY - minY + 1};
      if (entry.width > 0) {
        region = PaintingInterpolation.unionRegion(entry, region);
      }
      let mask = PaintingInterpolation.maskInRegion(entry, region);
      for (let [x, y] of voxels) {
        mask[x - region.x0 + region.width * (y - region.y0)] = 1;
      }
      Object.assign(entry, region, {mask});
      ++entry.version;
      this.labels.set(label, [entry].concat(entries.filter(e => e !== entry)));
    }

    /**
     * Note that voxels of a section changed in another way, e.g. by erasing.
     */
    sectionChanged(level, z) {
      for (let entries of this.labels.values()) {
        for (let entry of entries) {
          if (this.isSection(entry, level, z)) ++entry.version;
        }
      }
    }
  }

  /**
   * Read the shape painted in a section (entry of PaintedSections): the
   * connected areas (4-neighborhood) of the label that contain painted
   * voxels. Resolves with the shape (with its level and z) or null, if there
   * is nothing left of it (or painting stopped). Rejects with a warning if it is too large.
   */
  PaintingInterpolation.paintedArea = function(layer, entry, label) {
    let {level, z, mixedLevels} = entry;
    let editor = layer.paintingTool.getEditor();
    let dims = layer.viewDims(level);
    let read = pad => {
      // Painting stopped in the meantime.
      if (layer.paintingTool.getEditor() !== editor) return Promise.resolve(null);
      let x0 = Math.max(0, entry.x0 - pad), y0 = Math.max(0, entry.y0 - pad);
      let width = Math.min(dims[0], entry.x0 + entry.width + pad) - x0;
      let height = Math.min(dims[1], entry.y0 + entry.height + pad) - y0;
      if (width <= 0 || height <= 0) return Promise.resolve(null);
      if (width * height > PaintingInterpolation.MAX_REGION_SIZE) {
        return Promise.reject(new CATMAID.Warning(`Interpolation: label ${label} is too ` +
            'large in this section, a coarser zoom level might work'));
      }
      return layer.readLabels(level, x0, y0, width, height, z).then(labels => {
        let painted = PaintingInterpolation.maskInRegion(entry, {x0, y0, width, height});
        let mask = new Uint8Array(width * height);
        let seeds = [];
        for (let i = 0; i < mask.length; ++i) {
          if (labels[i] !== label) continue;
          mask[i] = 1;
          if (painted[i]) seeds.push(i);
        }
        if (seeds.length === 0) return null;
        mask = CATMAID.PaintingCopyMatch.connected(mask, width, height, seeds);
        let shape = PaintingInterpolation.crop({x0, y0, width, height, mask});
        // The area can continue outside of the region that was read.
        let cut = (shape.x0 === x0 && x0 > 0) || (shape.y0 === y0 && y0 > 0) ||
            (shape.x0 + shape.width === x0 + width && x0 + width < dims[0]) ||
            (shape.y0 + shape.height === y0 + height && y0 + height < dims[1]);
        return cut ? read(Math.max(PaintingInterpolation.REGION_PADDING, pad * 4)) : Object.assign(shape, {level, z});
      });
    };
    // Voxels painted on a coarser level reach finer levels that aren't
    // loaded only when they are saved.
    let ready = mixedLevels ? editor.sync() : Promise.resolve();
    return ready.then(() => read(1));
  };

  /**
   * Interpolates the label between the two sections that were painted last
   * with it and paints the sections in between. Only background voxels are
   * painted. If the painted sections change, the result is updated: voxels
   * that were painted by the interpolation, but aren't part of it anymore,
   * are erased. Interpolated voxels that somebody erased aren't painted again.
   */
  class Interpolation {
    constructor(history) {
      this.history = history;
      // The last result: {label, level, a, b, sections}, a and b being the
      // painted sections. The interpolated sections, by z, have the masks
      // `own` (painted here) and `rejected` (painted here, but erased since).
      this.result = null;
    }

    clear() {
      this.history.clear();
      this.result = null;
    }

    /**
     * Update the interpolation of a label.
     *
     * @param {PaintingLayer} layer
     * @param {*}        label   The label (data type of the painting layer)
     * @param {Function} aborted (optional) Returns true if the update should
     *                           stop, e.g. because painting continues
     * @returns {Promise} Resolves with {state, from, to, changed}: `from` and
     *     `to` are the painted sections (of scale level 0), `changed` is the
     *     number of changed voxels. The state is one of
     *     PaintingInterpolation.STATES.
     */
    update(layer, label, aborted = () => false) {
      const STATES = PaintingInterpolation.STATES;
      let {history} = this;
      let current = history.get(label)[0];
      if (!current) return Promise.resolve({state: STATES.NOTHING_PAINTED, changed: 0});
      let {level, z} = current;
      let previous = history.lastOther(label, level, z);
      if (!previous) return Promise.resolve({state: STATES.ONE_SECTION, changed: 0});

      let factors = history.factors;
      let previousZ = Math.floor(previous.z * factors[previous.level].z / factors[level].z);
      let summary = {changed: 0, from: previous.z * factors[previous.level].z,
          to: z * factors[level].z};
      let distance = Math.abs(z - previousZ);
      if (distance > PaintingInterpolation.MAX_SECTION_DISTANCE) {
        return Promise.resolve(Object.assign(summary, {state: STATES.TOO_FAR}));
      }

      // Results between other sections are final.
      let [a, b] = [Math.min(z, previousZ), Math.max(z, previousZ)];
      let result = this.result;
      if (!result || result.label !== label || result.level !== level ||
          result.a !== a || result.b !== b) {
        result = this.result = {label, level, a, b, sections: new Map()};
      }
      if (distance < 2) {
        return Promise.resolve(Object.assign(summary, {state: STATES.ADJACENT}));
      }

      return Promise.all([
          PaintingInterpolation.paintedArea(layer, current, label),
          PaintingInterpolation.paintedArea(layer, previous, label),
        ])
        .then(([currentShape, previousShape]) => {
          if (aborted()) return Object.assign(summary, {state: STATES.ABORTED});
          let interpolator = null;
          if (currentShape && previousShape) {
            let {resolution} = layer.stack;
            let spacing = [resolution.x * factors[level].x, resolution.y * factors[level].y];
            let min = Math.min(...spacing);
            previousShape = PaintingInterpolation.resample(previousShape,
                factors[previous.level], factors[level]);
            let {width, height} = PaintingInterpolation.unionRegion(currentShape, previousShape);
            if (width * height > PaintingInterpolation.MAX_REGION_SIZE) {
              throw new CATMAID.Warning('Interpolation: the painted areas are too large ' +
                  'or too far from each other, a coarser zoom level might work');
            }
            interpolator = PaintingInterpolation.interpolator(previousShape, currentShape,
                spacing.map(s => s / min));
            summary.state = interpolator ? STATES.DONE : STATES.NO_OVERLAP;
          } else {
            // Everything painted there was erased.
            if (!currentShape) history.remove(label, current);
            if (!previousShape) history.remove(label, previous);
            summary.state = STATES.ERASED;
          }

          // A few sections at a time, so that painting can continue early.
          let nextSection = a + 1;
          let next = () => {
            if (nextSection >= b) return;
            if (aborted()) {
              summary.state = STATES.ABORTED;
              return;
            }
            let section = nextSection++;
            let shape = interpolator ?
                interpolator(Math.abs(section - previousZ) / distance) : null;
            return this._paintSection(layer, result, section, shape)
              .then(changed => {
                summary.changed += changed;
                return next();
              });
          };
          return Promise.all(Array.from({length: PaintingInterpolation.PARALLEL_SECTIONS}, next))
            .then(() => summary);
        });
    }

    /**
     * Paint an interpolated shape (or null) into a section, replacing the
     * last result there. Resolves with the number of changed voxels.
     */
    _paintSection(layer, {label, level, sections}, z, shape) {
      let last = sections.get(z);
      if (!shape && !last) return Promise.resolve(0);
      let region = PaintingInterpolation.unionRegion(...[shape, last].filter(s => s));
      let {x0, y0, width, height} = region;
      let empty = () => new Uint8Array(width * height);
      let wanted = shape ? PaintingInterpolation.maskInRegion(shape, region) : empty();
      let inRegion = mask => PaintingInterpolation.maskInRegion(
          Object.assign({}, last, {mask}), region);
      let own = last ? inRegion(last.own) : empty();
      let rejected = last ? inRegion(last.rejected) : empty();
      let editor = layer.paintingTool.getEditor();
      return layer.readLabels(level, x0, y0, width, height, z)
        .then(labels => {
          let paint = [], erase = [];
          for (let y = 0, i = 0; y < height; ++y) {
            for (let x = 0; x < width; ++x, ++i) {
              if (!wanted[i] && !own[i]) continue;
              let isLabel = labels[i] === label;
              if (own[i] && !isLabel) {
                own[i] = 0;
                rejected[i] = 1;
              }
              if (own[i] && !wanted[i]) {
                own[i] = 0;
                erase.push(layer.toData([x0 + x, y0 + y, z]));
              } else if (wanted[i] && !isLabel && !rejected[i] && labels[i] == 0) {
                own[i] = 1;
                paint.push(layer.toData([x0 + x, y0 + y, z]));
              }
            }
          }
          sections.set(z, Object.assign({own, rejected}, region));
          return Promise.all([
            paint.length > 0 ? editor.paint(level, paint, label, {overwrite: false}) : 0,
            erase.length > 0 ? editor.paint(level, erase, editor.zero(),
                {overwrite: true, onlyLabel: label}) : 0,
          ]);
        })
        .then(([painted, erased]) => painted + erased);
    }
  }

  PaintingInterpolation.STATES = Object.freeze({
    DONE: 'done',
    ABORTED: 'aborted',
    NOTHING_PAINTED: 'nothing-painted',
    ONE_SECTION: 'one-section',
    ADJACENT: 'adjacent',
    TOO_FAR: 'too-far',
    NO_OVERLAP: 'no-overlap',
    ERASED: 'erased',
  });

  /**
   * A faint image of a shape painted in another section, drawn on the
   * painting layer as orientation while interpolating.
   */
  class ShapeOverlay {
    constructor(shape, color) {
      this.shape = shape;
      this.color = color;
      this._image = null;
    }

    draw(ctx, layer) {
      let {level, x0, y0, width, height, mask} = this.shape;
      if (!this._image) {
        this._image = CATMAID.PaintingCopyMatch.renderShapes(width, height, [
          {mask, color: this.color, outline: ShapeOverlay.OUTLINE_ALPHA, fill: ShapeOverlay.FILL_ALPHA},
        ]);
      }
      CATMAID.PaintingCopyMatch.drawRegion(ctx, layer, this._image, level, x0, y0, width, height);
    }
  }

  // Opacity of the shape and its outline (0 - 255)
  ShapeOverlay.FILL_ALPHA = 38;
  ShapeOverlay.OUTLINE_ALPHA = 120;

  PaintingInterpolation.PaintedSections = PaintedSections;
  PaintingInterpolation.Interpolation = Interpolation;
  PaintingInterpolation.ShapeOverlay = ShapeOverlay;

  CATMAID.PaintingInterpolation = PaintingInterpolation;

})(CATMAID);
