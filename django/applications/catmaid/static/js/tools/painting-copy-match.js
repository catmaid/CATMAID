(function(CATMAID) {

  "use strict";

  /**
   * Copy-match copies the shape of a label from a nearby section (usually
   * the one painted last) into the current section and fits it to the image
   * data there: a model of the label's image intensities is learned from the
   * source section (where the shape is known to be right), and the copied
   * shape shrinks to the voxels that match it and grows into matching voxels
   * nearby.
   *
   * All coordinates here are voxel coordinates of one scale level in view
   * orientation (see CATMAID.PaintingLayer), shapes and images are arrays of
   * a rectangular region of a section, row by row. Voxels can be anisotropic,
   * e.g. in orthogonal views: their size (spacing [x, y]) is given relative
   * to their smaller side. Distances are in these units, and smoothing only
   * mixes voxels along axes that aren't much coarser than the other one (see
   * smoothedAxes()).
   */
  const PaintingCopyMatch = {};

  const NEIGHBORS4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];

  /**
   * Whether smoothing and morphological operations use the neighbors along
   * the x and y axis: not along axes whose voxels are more than twice as
   * large as along the other one.
   */
  PaintingCopyMatch.smoothedAxes = function(spacing = [1, 1]) {
    let min = Math.min(...spacing);
    return spacing.map(s => s <= 2 * min);
  };

  /**
   * Smooth an image with a 3x3 mean filter (along the axes given by
   * smoothedAxes()), against noise. At the border of the region, the mean of
   * the voxels inside it is used.
   */
  PaintingCopyMatch.blur = function(image, width, height, axes = [true, true]) {
    // Two passes: rows, then columns. The sums are divided once at the end.
    let [alongX, alongY] = axes;
    let rows = new Float32Array(width * height);
    for (let y = 0; y < height; ++y) {
      let o = width * y;
      for (let x = 0; x < width; ++x) {
        let sum = image[o + x];
        if (alongX && x > 0) sum += image[o + x - 1];
        if (alongX && x < width - 1) sum += image[o + x + 1];
        rows[o + x] = sum;
      }
    }
    let result = new Float32Array(width * height);
    for (let y = 0; y < height; ++y) {
      let o = width * y;
      let ny = alongY ? 1 + (y > 0 ? 1 : 0) + (y < height - 1 ? 1 : 0) : 1;
      for (let x = 0; x < width; ++x) {
        let sum = rows[o + x];
        if (alongY && y > 0) sum += rows[o + x - width];
        if (alongY && y < height - 1) sum += rows[o + x + width];
        let nx = alongX ? 1 + (x > 0 ? 1 : 0) + (x < width - 1 ? 1 : 0) : 1;
        result[o + x] = sum / (nx * ny);
      }
    }
    return result;
  };

  /**
   * The approximate Euclidean distance (8-neighborhood chamfer distance) of
   * each voxel with mask value `inside` to the nearest voxel with the other
   * value, 0 for voxels with the other value. Outside the region, voxels
   * count as unset. Steps along x and y have the length of the spacing.
   */
  PaintingCopyMatch.distance = function(mask, width, height, inside = 1, spacing = [1, 1]) {
    const INF = 1e9;
    const [sx, sy] = spacing, sd = Math.hypot(sx, sy);
    // A padded copy of the region: voxels outside it are unset, i.e. inside
    // voxels at the border have a distance of 1 to them, outside voxels
    // never get closer to the mask.
    let w = width + 2, h = height + 2;
    let d = new Float32Array(w * h).fill(inside ? 0 : INF);
    for (let y = 0; y < height; ++y) {
      for (let x = 0; x < width; ++x) {
        d[(x + 1) + w * (y + 1)] = (mask[x + width * y] ? 1 : 0) === inside ? INF : 0;
      }
    }
    for (let y = 1; y <= height; ++y) {
      for (let x = 1; x <= width; ++x) {
        let i = x + w * y;
        if (d[i] === 0) continue;
        let v = d[i], a = d[i - 1] + sx, b = d[i - w] + sy;
        let c = d[i - w - 1] + sd, e = d[i - w + 1] + sd;
        if (a < v) v = a;
        if (b < v) v = b;
        if (c < v) v = c;
        if (e < v) v = e;
        d[i] = v;
      }
    }
    for (let y = height; y >= 1; --y) {
      for (let x = width; x >= 1; --x) {
        let i = x + w * y;
        if (d[i] === 0) continue;
        let v = d[i], a = d[i + 1] + sx, b = d[i + w] + sy;
        let c = d[i + w + 1] + sd, e = d[i + w - 1] + sd;
        if (a < v) v = a;
        if (b < v) v = b;
        if (c < v) v = c;
        if (e < v) v = e;
        d[i] = v;
      }
    }
    let result = new Float32Array(width * height);
    for (let y = 0; y < height; ++y) {
      result.set(d.subarray(1 + w * (y + 1), 1 + w * (y + 1) + width), width * y);
    }
    return result;
  };

  /**
   * Morphological erosion (grow = false) or dilation (grow = true) of a mask
   * with a 3x3 square (along the axes given by smoothedAxes()). Outside the
   * region, voxels count as unset.
   */
  PaintingCopyMatch.morph = function(mask, width, height, grow, axes = [true, true]) {
    // Two passes: rows, then columns.
    let [alongX, alongY] = axes;
    let rows = new Uint8Array(width * height);
    for (let y = 0; y < height; ++y) {
      let o = width * y;
      for (let x = 0; x < width; ++x) {
        if (!alongX) {
          rows[o + x] = mask[o + x];
          continue;
        }
        let l = x > 0 ? mask[o + x - 1] : 0, r = x < width - 1 ? mask[o + x + 1] : 0;
        rows[o + x] = grow ? (mask[o + x] || l || r ? 1 : 0) : (mask[o + x] && l && r ? 1 : 0);
      }
    }
    let result = new Uint8Array(width * height);
    for (let y = 0; y < height; ++y) {
      let o = width * y;
      for (let x = 0; x < width; ++x) {
        if (!alongY) {
          result[o + x] = rows[o + x];
          continue;
        }
        let u = y > 0 ? rows[o + x - width] : 0, d = y < height - 1 ? rows[o + x + width] : 0;
        result[o + x] = grow ? (rows[o + x] || u || d ? 1 : 0) : (rows[o + x] && u && d ? 1 : 0);
      }
    }
    return result;
  };

  /**
   * The voxels of a mask that are connected (4-neighborhood) to the seed
   * voxels (indices).
   */
  PaintingCopyMatch.connected = function(mask, width, height, seeds) {
    let result = new Uint8Array(width * height);
    let stack = [];
    for (let i of seeds) {
      if (mask[i] && !result[i]) {
        result[i] = 1;
        stack.push(i);
      }
    }
    while (stack.length > 0) {
      let i = stack.pop();
      let x = i % width, y = (i - x) / width;
      for (let [dx, dy] of NEIGHBORS4) {
        let xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
        let j = xx + width * yy;
        if (mask[j] && !result[j]) {
          result[j] = 1;
          stack.push(j);
        }
      }
    }
    return result;
  };

  /**
   * The voxel indices of the connected area (4-neighborhood) of a mask with
   * the most voxels for which `count(index)` is true. Empty if there are
   * none.
   */
  PaintingCopyMatch.largestArea = function(mask, width, height, count) {
    let visited = new Uint8Array(width * height);
    let best = [], bestCount = 0;
    for (let start = 0; start < visited.length; ++start) {
      if (visited[start] || !mask[start] || !count(start)) continue;
      let area = [start], n = 0;
      visited[start] = 1;
      for (let k = 0; k < area.length; ++k) {
        let i = area[k];
        if (count(i)) ++n;
        let x = i % width, y = (i - x) / width;
        for (let [dx, dy] of NEIGHBORS4) {
          let xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
          let j = xx + width * yy;
          if (mask[j] && !visited[j]) {
            visited[j] = 1;
            area.push(j);
          }
        }
      }
      if (n > bestCount) {
        best = area;
        bestCount = n;
      }
    }
    return best;
  };

  /**
   * Fill the holes of a mask: unset areas that don't reach the border of the
   * region.
   */
  PaintingCopyMatch.fillHoles = function(mask, width, height) {
    let background = new Uint8Array(width * height);
    let seeds = [];
    for (let i = 0; i < background.length; ++i) {
      background[i] = mask[i] ? 0 : 1;
    }
    for (let x = 0; x < width; ++x) {
      seeds.push(x, x + width * (height - 1));
    }
    for (let y = 0; y < height; ++y) {
      seeds.push(width * y, width - 1 + width * y);
    }
    let outside = PaintingCopyMatch.connected(background, width, height, seeds);
    let result = new Uint8Array(width * height);
    for (let i = 0; i < result.length; ++i) {
      result[i] = outside[i] ? 0 : 1;
    }
    return result;
  };

  // Statistics use at most about this many samples.
  const MAX_SAMPLES = 100000;

  /**
   * Evenly spaced samples of the values for which the filter function returns
   * true, at most about MAX_SAMPLES.
   */
  function sample(values, filter = null) {
    let n = 0;
    for (let i = 0; i < values.length; ++i) {
      if (!filter || filter(i)) ++n;
    }
    let step = Math.max(1, Math.ceil(n / MAX_SAMPLES));
    let result = new Float32Array(Math.ceil(n / step));
    for (let i = 0, j = 0, k = 0; i < values.length; ++i) {
      if (filter && !filter(i)) continue;
      if (k++ % step === 0) result[j++] = values[i];
    }
    return result;
  }

  function median(values) {
    if (values.length === 0) return NaN;
    let sorted = Float32Array.from(values).sort();
    let n = sorted.length;
    return n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  }

  /**
   * The tolerance that best separates the intensity differences (to the
   * label's intensity) of voxels inside a shape from those just outside it:
   * the one with the largest difference between the fractions of matching
   * inside and outside voxels. Of almost equally good ones, the smallest is
   * used: a few differing voxels inside, e.g. of organelles, aren't worth a
   * larger tolerance, holes are filled anyway. Returns the tolerance and the
   * difference (0 to 1), or null without samples.
   */
  PaintingCopyMatch.separatingTolerance = function(inside, outside) {
    if (inside.length === 0 || outside.length === 0) return null;
    let a = Float32Array.from(inside).sort();
    let b = Float32Array.from(outside).sort();
    // The number of sorted values <= t
    let countUpTo = (values, t) => {
      let lo = 0, hi = values.length;
      while (lo < hi) {
        let mid = (lo + hi) >> 1;
        if (values[mid] <= t) lo = mid + 1; else hi = mid;
      }
      return lo;
    };
    // At most about 1000 candidates
    let step = Math.max(1, Math.floor(a.length / 1000));
    let candidates = [];
    for (let i = 0; i < a.length; i += step) {
      let t = a[i];
      candidates.push({tolerance: t,
          score: countUpTo(a, t) / a.length - countUpTo(b, t) / b.length});
    }
    let maxScore = Math.max(...candidates.map(c => c.score));
    return candidates.find(c => c.score >= maxScore - 0.02);
  };

  /**
   * Estimate the noise (standard deviation) of an image after smoothing (see
   * blur()), from the differences of neighboring voxels along x: their median
   * absolute value is robust to edges. Smoothing averages 3 or 9 voxels.
   */
  PaintingCopyMatch.noise = function(image, width, height, axes = [true, true]) {
    if (width < 2) return 0;
    let differences = new Float32Array((width - 1) * height);
    for (let y = 0, k = 0; y < height; ++y) {
      for (let x = 0; x < width - 1; ++x) {
        differences[k++] = Math.abs(image[x + 1 + width * y] - image[x + width * y]);
      }
    }
    let sigma = median(sample(differences)) * 1.4826 / Math.SQRT2;
    let averaged = (axes[0] ? 3 : 1) * (axes[1] ? 3 : 1);
    return sigma / Math.sqrt(averaged);
  };

  /**
   * Learn the intensity model of a copied shape and prepare matching it in
   * the image of the target section.
   *
   * @param {Object} options
   *   width, height: Size of the region
   *   mask:          Uint8Array, the copied shape (source section)
   *   image:         Image of the target section (array of numbers)
   *   reference:     (optional) Image of the source section. Without it, the
   *                  model is learned from the target section, assuming the
   *                  copied shape mostly fits there.
   *   spacing:       (optional) Voxel size [x, y], default: [1, 1]
   *   depth:         (optional) Distance between the source and target
   *                  section, in the same unit as the spacing
   * @returns {Object} The model, for PaintingCopyMatch.shape().
   */
  PaintingCopyMatch.model = function({width, height, mask, image, reference, spacing = [1, 1],
      depth}) {
    // Distances are in units of the smaller voxel side.
    let min = Math.min(...spacing);
    spacing = spacing.map(s => s / min);
    let axes = PaintingCopyMatch.smoothedAxes(spacing);
    let image2 = PaintingCopyMatch.blur(image, width, height, axes);
    let reference2 = reference ? PaintingCopyMatch.blur(reference, width, height, axes) : image2;
    let distIn = PaintingCopyMatch.distance(mask, width, height, 1, spacing);
    let distOut = PaintingCopyMatch.distance(mask, width, height, 0, spacing);

    let area = 0, maxDistIn = 0;
    for (let i = 0; i < mask.length; ++i) {
      if (mask[i]) {
        ++area;
        maxDistIn = Math.max(maxDistIn, distIn[i]);
      }
    }

    // The label's intensity: the median inside the shape, away from its
    // boundary if possible. The spread (sigma) is estimated from the median
    // absolute deviation, but it is at least the noise of the image: small
    // shapes have too few voxels for an estimate.
    let coreDistance = Math.min(2, maxDistIn);
    let inside = sample(reference2, i => mask[i] && distIn[i] >= coreDistance);
    let ring = sample(reference2, i => !mask[i] && distOut[i] <= 2.5);
    let center = median(inside);
    let noise = PaintingCopyMatch.noise(reference || image, width, height, axes);
    let sigma = Math.max(1, noise, 1.4826 * median(inside.map(v => Math.abs(v - center))));

    // Images of different sections can differ in brightness: the typical
    // difference of voxels, most of them don't change.
    let shift = 0;
    if (reference) {
      let differences = new Float32Array(image2.length);
      for (let i = 0; i < differences.length; ++i) {
        differences[i] = image2[i] - reference2[i];
      }
      shift = median(sample(differences));
      if (!Number.isFinite(shift)) shift = 0;
    }

    // The default tolerance separates the inside from the boundary of the
    // shape, e.g. membranes. It covers at least the noise inside, which is
    // also used without contrast.
    let separation = PaintingCopyMatch.separatingTolerance(
        inside.map(v => Math.abs(v - center)), ring.map(v => Math.abs(v - center)));
    let tolerance = separation && separation.score >= 0.25 ?
        Math.max(2.5 * sigma, separation.tolerance) : 2.5 * sigma;

    // By default, the shape can grow by about a third of its radius, but
    // boundaries of nearby sections (e.g. in orthogonal views of anisotropic
    // data) move less.
    let radius = Math.sqrt(area * spacing[0] * spacing[1] / Math.PI);
    let growth = Math.max(3, Math.min(32, Math.round(0.3 * radius) + 3));
    if (depth !== undefined) {
      growth = Math.min(growth, Math.max(2, Math.round(2.5 * depth / min)));
    }

    // The intensity just outside the shape, e.g. of membranes
    let outside = ring.length > 0 ? median(ring) + shift : null;

    return {
      width, height, mask, image: image2, distIn, distOut, area, axes, unit: min,
      center: center + shift, outside, sigma, shift, tolerance, growth,
      separation: separation ? separation.score : 0,
    };
  };

  /**
   * The shape of a copied label fitted to the target image: the voxels that
   * match the label's intensity (within the tolerance), at most `growth`
   * voxels away from the copied shape, that are connected to the seed voxel
   * (index, e.g. under the cursor). If the seed voxel doesn't match, the
   * matching area that overlaps most with the inner part of the copied
   * shape is used. Other areas, e.g. of neighbors that moved into the copied
   * shape, aren't part of it. Thin connections (one voxel wide) are cut,
   * small gaps closed and holes filled. Finally, voxels at the edge whose
   * intensity is closer to the label than to its surroundings are added:
   * smoothing mixes the intensities of edge voxels.
   */
  PaintingCopyMatch.shape = function(model, tolerance, growth, seed = null) {
    let {width, height, mask, image, distIn, distOut, center, outside, axes} = model;
    let n = width * height;
    let allowed = new Uint8Array(n);
    for (let i = 0; i < n; ++i) {
      allowed[i] = (mask[i] || distOut[i] <= growth) &&
          Math.abs(image[i] - center) <= tolerance ? 1 : 0;
    }
    // Seeds: the matching inner part of the copied shape.
    let maxDistIn = 0;
    for (let i = 0; i < n; ++i) {
      if (mask[i]) maxDistIn = Math.max(maxDistIn, distIn[i]);
    }
    let core = Math.min(3, maxDistIn / 2);
    let seeds;
    if (seed !== null && allowed[seed]) {
      seeds = [seed];
    } else {
      seeds = PaintingCopyMatch.largestArea(allowed, width, height,
          i => mask[i] && distIn[i] >= core);
      if (seeds.length === 0) {
        seeds = PaintingCopyMatch.largestArea(allowed, width, height, i => mask[i]);
      }
    }
    let shape = PaintingCopyMatch.connected(allowed, width, height, seeds);

    // Cut thin connections of added parts (opening). The copied shape
    // itself is kept, it can have thin parts.
    let eroded = PaintingCopyMatch.morph(shape, width, height, false, axes);
    let opened = PaintingCopyMatch.morph(eroded, width, height, true, axes);
    for (let i = 0; i < n; ++i) {
      opened[i] = shape[i] && (opened[i] || mask[i]) ? 1 : 0;
    }
    let reduced = PaintingCopyMatch.connected(opened, width, height, seeds);
    // E.g. if a seed is in a thin part that was cut
    if (reduced.some(v => v)) {
      shape = reduced;
    }

    // Close small gaps (closing) and fill holes, e.g. of organelles.
    let closed = PaintingCopyMatch.morph(
        PaintingCopyMatch.morph(shape, width, height, true, axes), width, height, false, axes);
    for (let i = 0; i < n; ++i) {
      closed[i] = closed[i] || shape[i] ? 1 : 0;
    }
    shape = PaintingCopyMatch.fillHoles(closed, width, height);

    if (outside !== null && Math.abs(outside - center) > tolerance) {
      let edge = PaintingCopyMatch.morph(shape, width, height, true, axes);
      for (let i = 0; i < n; ++i) {
        if (edge[i] && !shape[i] && (mask[i] || distOut[i] <= growth) &&
            Math.abs(image[i] - center) < Math.abs(image[i] - outside)) {
          shape[i] = 1;
        }
      }
    }
    return shape;
  };

  /**
   * The first visible image layer of the primary stack of a stack viewer:
   * the image data that copy-match fits shapes to.
   */
  PaintingCopyMatch.imageLayer = function(stackViewer) {
    let stack = stackViewer.primaryStack;
    return stackViewer.getOrderedLayersOfType(CATMAID.StackLayer).find(layer =>
        !(layer instanceof CATMAID.PaintingDataLayer) && layer.visible &&
        layer.stack && layer.stack.id === stack.id &&
        layer.stack.orientation === stack.orientation) || null;
  };

  /**
   * Read the image of a rectangle of a section from an image layer of the
   * primary stack: from its blocks (image block layers) or tiles. Colors are
   * converted into gray values. Resolves with {data, valid}: the gray values
   * and the number of voxels with data, or null if the layer's data can't
   * be read.
   *
   * @param {StackLayer} layer
   * @param {number} level  Scale level
   * @param {number} x0, y0, width, height  Rectangle of the scale level
   * @param {number} z      Section in the scale level
   * @param {number} stackZ The section in the stack (scale level 0)
   */
  PaintingCopyMatch.readImage = function(layer, level, x0, y0, width, height, z, stackZ) {
    let data = new Float32Array(width * height);
    let valid = 0;
    let x1 = x0 + width - 1, y1 = y0 + height - 1;
    // Copy a part of a tile or block (get(x, y)) at a position into the
    // result.
    let copy = (ox, oy, sx, sy, get) => {
      let fromX = Math.max(x0, ox), toX = Math.min(x1, ox + sx - 1);
      let fromY = Math.max(y0, oy), toY = Math.min(y1, oy + sy - 1);
      for (let y = fromY; y <= toY; ++y) {
        for (let x = fromX; x <= toX; ++x) {
          data[(x - x0) + width * (y - y0)] = get(x - ox, y - oy);
        }
      }
      valid += Math.max(0, toX - fromX + 1) * Math.max(0, toY - fromY + 1);
    };

    if (CATMAID.PixiImageBlockLayer && layer instanceof CATMAID.PixiImageBlockLayer) {
      let source = layer.tileSource;
      return Promise.resolve(source.promiseReady)
        .then(() => {
          if (level >= source.numScaleLevels()) return null;
          let [bw, bh, bd] = CATMAID.tools.permute(source.blockSize(level), layer.dimPerm);
          let bz = Math.floor(z / bd), lz = z - bz * bd;
          let reads = [];
          for (let by = Math.floor(y0 / bh); by * bh <= y1; ++by) {
            for (let bx = Math.floor(x0 / bw); bx * bw <= x1; ++bx) {
              reads.push(layer._readBlock(level, bx, by, bz).then(block => {
                if (!block || lz >= block.shape[2]) return;
                copy(bx * bw, by * bh, block.shape[0], block.shape[1],
                    (x, y) => Number(block.get(x, y, lz)));
              }));
            }
          }
          return Promise.all(reads).then(() => ({data, valid}));
        });
    }

    let source = layer.tileSource;
    if (!source || !CATMAID.tools.isFn(source.getTileURL)) {
      return Promise.resolve(null);
    }
    let tw = source.tileWidth, th = source.tileHeight;
    let translation = CATMAID.tools.isFn(layer.getTranslation) ? layer.getTranslation() : 0;
    let reads = [];
    for (let row = Math.floor(y0 / th); row * th <= y1; ++row) {
      for (let col = Math.floor(x0 / tw); col * tw <= x1; ++col) {
        let url = source.getTileURL(project, layer.stack, [stackZ + translation], col, row, level);
        // Tiles are loaded like the tile layers load them (CORS), so their
        // pixels can be read.
        reads.push(fetch(url, {mode: 'cors'})
          .then(response => response.ok ? response.blob() : null)
          .then(blob => blob ? createImageBitmap(blob) : null)
          .then(bitmap => {
            if (!bitmap) return;
            let canvas = document.createElement('canvas');
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            let context = canvas.getContext('2d');
            context.drawImage(bitmap, 0, 0);
            let pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
            copy(col * tw, row * th, bitmap.width, bitmap.height, (x, y) => {
              let i = 4 * (x + bitmap.width * y);
              return 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
            });
          })
          .catch(error => console.warn('Copy-match: could not read tile', url, error)));
      }
    }
    return Promise.all(reads).then(() => ({data, valid}));
  };

  /**
   * The connected area (4-neighborhood) of a label around a seed voxel in a
   * section (labels of a rectangle, see PaintingLayer.readLabels()). Returns
   * the mask of the rectangle and the bounding box of the area.
   */
  PaintingCopyMatch.labelArea = function(labels, width, height, seedX, seedY, label) {
    let mask = new Uint8Array(width * height);
    let min = [seedX, seedY], max = [seedX, seedY];
    let stack = [seedX + width * seedY];
    mask[stack[0]] = 1;
    let area = 0;
    while (stack.length > 0) {
      let i = stack.pop();
      ++area;
      let x = i % width, y = (i - x) / width;
      if (x < min[0]) min[0] = x;
      if (x > max[0]) max[0] = x;
      if (y < min[1]) min[1] = y;
      if (y > max[1]) max[1] = y;
      for (let [dx, dy] of NEIGHBORS4) {
        let xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
        let j = xx + width * yy;
        if (!mask[j] && labels[j] === label) {
          mask[j] = 1;
          stack.push(j);
        }
      }
    }
    return {mask, min, max, area};
  };

  /**
   * Render masks of a region into an image (canvas) with one pixel per voxel.
   * Outlines are drawn over filled areas, those of the first shapes on top.
   *
   * @param {Array} shapes List of {mask, color, outline, fill}, the last two
   *                       being opacities (0 - 255)
   */
  PaintingCopyMatch.renderShapes = function(width, height, shapes) {
    let canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    let context = canvas.getContext('2d');
    let imageData = context.createImageData(width, height);
    let pixels = new Uint32Array(imageData.data.buffer);
    let isEdge = (m, x, y) => m[x + width * y] && (x === 0 || y === 0 ||
        x === width - 1 || y === height - 1 || !m[x - 1 + width * y] ||
        !m[x + 1 + width * y] || !m[x + width * (y - 1)] || !m[x + width * (y + 1)]);
    let layers = shapes.map(({mask, color, outline, fill}) => {
      let c = new THREE.Color(color);
      let rgb = Math.round(c.r * 255) | (Math.round(c.g * 255) << 8) |
          (Math.round(c.b * 255) << 16);
      return {mask, outline: (rgb | (outline << 24)) >>> 0, fill: fill ? (rgb | (fill << 24)) >>> 0 : 0};
    });
    for (let y = 0, i = 0; y < height; ++y) {
      for (let x = 0; x < width; ++x, ++i) {
        let edge = layers.find(l => isEdge(l.mask, x, y));
        if (edge) {
          pixels[i] = edge.outline;
        } else {
          let area = layers.find(l => l.fill && l.mask[i]);
          if (area) pixels[i] = area.fill;
        }
      }
    }
    context.putImageData(imageData, 0, 0);
    return canvas;
  };

  /**
   * Draw the image of a region of a scale level (view coordinates) at its
   * current position on the canvas context of a painting layer.
   */
  PaintingCopyMatch.drawRegion = function(ctx, layer, image, level, x0, y0, width, height) {
    let {stackViewer, stack} = layer;
    let factors = stack.downsample_factors[level];
    let screenPosition = stackViewer.screenPosition();
    let sx = stackViewer.scale * stack.anisotropy(0).x;
    let sy = stackViewer.scale * stack.anisotropy(0).y;
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(image,
        (x0 * factors.x - screenPosition.left) * sx,
        (y0 * factors.y - screenPosition.top) * sy,
        width * factors.x * sx, height * factors.y * sy);
    ctx.restore();
  };

  // Shapes can grow by at most this many voxels.
  PaintingCopyMatch.MAX_GROWTH = 64;
  // Labels at most this many screen pixels away from the cursor are copied.
  PaintingCopyMatch.SEARCH_RADIUS = 10;
  // How far from the current section labels are copied from.
  PaintingCopyMatch.MAX_SECTION_DISTANCE = 10;
  // Mouse wheel steps change the tolerance by this factor.
  PaintingCopyMatch.TOLERANCE_STEP = 1.15;

  /**
   * A label copied from a source section into the current section of a
   * painting layer, fitted to the image there. It is shown on the painting
   * layer until it is applied (painted) or canceled.
   */
  class CopyMatch {
    /**
     * @param {Object} options
     *   layer:      PaintingLayer
     *   level:      Scale level
     *   z:          Target section (scale level, view orientation)
     *   stackZ:     Section of the stack viewer (to notice section changes)
     *   sourceZ:    Source section (scale level, view orientation)
     *   label:      The copied label (data type of the painting layer)
     *   x0, y0, width, height: The region, in view coordinates
     *   mask:       The copied shape in the region
     *   seed:       Index of the voxel in the region the shape has to
     *               contain, e.g. under the cursor
     *   model:      See PaintingCopyMatch.model(), null without image data
     *   location:   The painting location to store, see
     *               PaintingLayer.locationAt()
     */
    constructor(options) {
      Object.assign(this, options);
      this.editor = this.layer.paintingTool.getEditor();
      this.tolerance = this.model ? this.model.tolerance : null;
      this.growth = this.model ? this.model.growth : 0;
      // Whether nothing matched the image, the copy is shown unchanged then.
      this.unmatched = false;
      this.update();
      // If nothing matches, the tolerance is raised, up to about 16 times.
      for (let i = 0; i < 20 && this.model && this.area === 0; ++i) {
        this.changeTolerance(1);
      }
      if (this.model && this.area === 0) {
        this.tolerance = this.model.tolerance;
        this.unmatched = true;
        this.update();
      }
    }

    /**
     * Fit the shape with the current tolerance and growth.
     */
    update() {
      this.shape = this.model && !this.unmatched ?
          PaintingCopyMatch.shape(this.model, this.tolerance, this.growth, this.seed) : this.mask;
      this.area = this.shape.reduce((sum, v) => sum + v, 0);
      this._image = null;
    }

    /**
     * Change the tolerance by a number of steps (positive: larger).
     */
    changeTolerance(steps) {
      if (!this.model) return;
      this.unmatched = false;
      this.tolerance = Math.max(0.5, this.tolerance * Math.pow(PaintingCopyMatch.TOLERANCE_STEP, steps));
      this.update();
    }

    changeGrowth(steps) {
      if (!this.model) return;
      this.unmatched = false;
      this.growth = Math.max(0, Math.min(this.maxGrowth, this.growth + steps));
      this.update();
    }

    /**
     * A description of the copy-match for the status bar.
     */
    describe() {
      let sourceArea = this.mask.reduce((sum, v) => sum + v, 0);
      let text = `Copy-match: label ${this.label} from section ${this.sourceZ}, ` +
          `${sourceArea} → ${this.area} voxels`;
      if (this.unmatched) {
        text += ' (the image doesn\'t match, copied unchanged; the mouse wheel changes the tolerance)';
      } else if (this.model) {
        text += `, tolerance ±${this.tolerance.toFixed(1)} around ` +
            `${this.model.center.toFixed(1)} (mouse wheel), growth ${this.growth} ` +
            `(${Math.round(this.growth * this.model.unit)} nm, Shift + mouse wheel)`;
      } else {
        text += ' (no image data, copied unchanged)';
      }
      return text + '. Enter: paint, Esc: cancel';
    }

    /**
     * Render the shape (filled, with outline in the label color) and the
     * outline of the copied shape (white) into an image of the region.
     */
    _render() {
      return PaintingCopyMatch.renderShapes(this.width, this.height, [
        {mask: this.shape, color: this.color, outline: 255, fill: 90},
        {mask: this.mask, color: '#ffffff', outline: 200, fill: 0},
      ]);
    }

    /**
     * Draw the shape on the canvas context of the painting layer.
     */
    draw(ctx) {
      if (!this._image) {
        this._image = this._render();
      }
      PaintingCopyMatch.drawRegion(ctx, this.layer, this._image, this.level,
          this.x0, this.y0, this.width, this.height);
    }

    /**
     * Paint the shape with the copied label. Voxels of the label in the
     * region around the copied shape that aren't part of the fitted shape
     * are erased. Without `overwrite`, only background voxels are painted.
     * Resolves with the number of changed voxels.
     */
    apply(overwrite) {
      let editor = this.layer.paintingTool.getEditor();
      if (!editor || editor !== this.editor) {
        return Promise.reject(new CATMAID.Warning('The painting layer changed, copy-match canceled'));
      }
      let {level, x0, y0, width, height, z, label, shape, mask} = this;
      let distOut = this.model ? this.model.distOut : null;
      return this.layer.readLabels(level, x0, y0, width, height, z)
        .then(current => {
          let paint = [], erase = [];
          for (let y = 0; y < height; ++y) {
            for (let x = 0; x < width; ++x) {
              let i = x + width * y;
              let coords = this.layer.toData([x0 + x, y0 + y, z]);
              if (shape[i]) {
                paint.push(coords);
              } else if (current[i] === label && (mask[i] || (distOut && distOut[i] <= this.growth))) {
                erase.push(coords);
              }
            }
          }
          let zero = editor.zero();
          return Promise.all([
            editor.paint(level, paint, label, {overwrite, location: this.location}),
            editor.paint(level, erase, zero, {overwrite: true, onlyLabel: label}),
          ]);
        })
        .then(([painted, erased]) => painted + erased);
    }
  }

  /**
   * Find the label to copy for a voxel (view coordinates) of a painting
   * layer: the label at this position, or the closest one at most `radius`
   * voxels away, in the first of the passed in sections that has one.
   * Resolves with {label, sourceZ, seed}, seed being the voxel of the label
   * ([x, y]), or null.
   *
   * @param {Array} sections Section offsets to check, in this order.
   */
  PaintingCopyMatch.findSource = function(layer, level, x, y, z, sections, radius = 0) {
    let dims = layer.viewDims(level);
    let candidates = sections.filter(dz => dz !== 0 && z + dz >= 0 && z + dz < dims[2]);
    let x0 = Math.max(0, x - radius), y0 = Math.max(0, y - radius);
    let x1 = Math.min(dims[0] - 1, x + radius), y1 = Math.min(dims[1] - 1, y + radius);
    let width = x1 - x0 + 1, height = y1 - y0 + 1;
    let check = i => {
      if (i >= candidates.length) return Promise.resolve(null);
      let sourceZ = z + candidates[i];
      return layer.readLabels(level, x0, y0, width, height, sourceZ)
        .then(labels => {
          let best = null, bestDistance = Infinity;
          for (let yy = y0; yy <= y1; ++yy) {
            for (let xx = x0; xx <= x1; ++xx) {
              let label = labels[(xx - x0) + width * (yy - y0)];
              let distance = (xx - x) * (xx - x) + (yy - y) * (yy - y);
              if (label != 0 && distance <= radius * radius && distance < bestDistance) {
                best = {label, sourceZ, index: i, seed: [xx, yy]};
                bestDistance = distance;
              }
            }
          }
          return best || check(i + 1);
        });
    };
    return check(0);
  };

  /**
   * Prepare a copy-match at a view position of a painting layer.
   *
   * @param {PaintingLayer} layer
   * @param {number} viewX, viewY  Position on the view
   * @param {Object} options
   *   sections: Section offsets to copy from, in order of preference
   *   color:    Function returning the display color of a label
   *   radius:   (optional) Labels this many screen pixels away from the
   *             position are copied, too. Default: SEARCH_RADIUS.
   * @returns {Promise} Resolves with a CopyMatch, or null if there is no
   *                    label to copy.
   */
  PaintingCopyMatch.create = function(layer, viewX, viewY, {sections, color,
      radius = PaintingCopyMatch.SEARCH_RADIUS}) {
    let stackViewer = layer.stackViewer;
    let stackZ = stackViewer.z;
    let level = layer.getPaintLevel();
    let [px, py, z] = layer.viewToVoxel(viewX, viewY, level);
    let x = Math.floor(px), y = Math.floor(py);
    let dims = layer.viewDims(level);
    if (x < 0 || y < 0 || x >= dims[0] || y >= dims[1] || z < 0 || z >= dims[2]) {
      return Promise.resolve(null);
    }
    let location = layer.locationAt(viewX, viewY);
    let voxelRadius = Math.ceil(radius / Math.min(...layer.voxelScreenSize(level)));

    return PaintingCopyMatch.findSource(layer, level, x, y, z, sections, voxelRadius)
      .then(source => {
        if (!source) return null;
        // The area of the label is searched in the visible part of the view
        // and a margin around it.
        let [vx0, vy0] = layer.viewToVoxel(0, 0, level);
        let [vx1, vy1] = layer.viewToVoxel(layer.view.width, layer.view.height, level);
        let mx = (vx1 - vx0) / 4, my = (vy1 - vy0) / 4;
        let [sx, sy] = source.seed;
        let bx0 = Math.max(0, Math.floor(Math.min(vx0 - mx, sx)));
        let by0 = Math.max(0, Math.floor(Math.min(vy0 - my, sy)));
        let bx1 = Math.min(dims[0] - 1, Math.ceil(Math.max(vx1 + mx, sx)));
        let by1 = Math.min(dims[1] - 1, Math.ceil(Math.max(vy1 + my, sy)));
        let bw = bx1 - bx0 + 1, bh = by1 - by0 + 1;
        return layer.readLabels(level, bx0, by0, bw, bh, source.sourceZ)
          .then(labels => {
            let area = PaintingCopyMatch.labelArea(labels, bw, bh, sx - bx0, sy - by0, source.label);
            // The region: the area and the voxels it can grow into.
            let pad = PaintingCopyMatch.MAX_GROWTH + 2;
            let x0 = Math.max(0, bx0 + area.min[0] - pad);
            let y0 = Math.max(0, by0 + area.min[1] - pad);
            let x1 = Math.min(dims[0] - 1, bx0 + area.max[0] + pad);
            let y1 = Math.min(dims[1] - 1, by0 + area.max[1] + pad);
            let width = x1 - x0 + 1, height = y1 - y0 + 1;
            // The fitted shape contains the voxel under the cursor, if it
            // matches.
            let seed = (x >= x0 && x <= x1 && y >= y0 && y <= y1) ? (x - x0) + width * (y - y0) : null;
            let mask = new Uint8Array(width * height);
            for (let yy = area.min[1]; yy <= area.max[1]; ++yy) {
              for (let xx = area.min[0]; xx <= area.max[0]; ++xx) {
                if (area.mask[xx + bw * yy]) {
                  mask[(bx0 + xx - x0) + width * (by0 + yy - y0)] = 1;
                }
              }
            }

            let imageLayer = PaintingCopyMatch.imageLayer(stackViewer);
            let factorZ = layer.stack.downsample_factors[level].z;
            let images = imageLayer ? Promise.all([
                PaintingCopyMatch.readImage(imageLayer, level, x0, y0, width, height, z, stackZ),
                PaintingCopyMatch.readImage(imageLayer, level, x0, y0, width, height,
                    source.sourceZ, source.sourceZ * factorZ),
              ]) : Promise.resolve([null, null]);
            return images.then(([image, reference]) => {
              let model = null;
              if (image && image.valid > 0) {
                let resolution = layer.stack.resolution;
                let factors = layer.stack.downsample_factors[level];
                model = PaintingCopyMatch.model({width, height, mask, image: image.data,
                    reference: reference && reference.valid > 0 ? reference.data : null,
                    spacing: [resolution.x * factors.x, resolution.y * factors.y],
                    depth: resolution.z * factors.z * Math.abs(source.sourceZ - z)});
              }
              return new CopyMatch({layer, level, z, stackZ, sourceZ: source.sourceZ,
                  sourceIndex: source.index, label: source.label, x0, y0, width, height,
                  mask, seed, model, location, maxGrowth: PaintingCopyMatch.MAX_GROWTH,
                  color: color(source.label)});
            });
          });
      });
  };

  PaintingCopyMatch.CopyMatch = CopyMatch;

  CATMAID.PaintingCopyMatch = PaintingCopyMatch;

})(CATMAID);
