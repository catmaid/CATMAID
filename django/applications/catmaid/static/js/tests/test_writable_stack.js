QUnit.test('Writable stack label helpers', function(assert) {
  let WS = CATMAID.WritableStack;

  // The same downsampling rules as the back-end (label_mode()).
  assert.strictEqual(WS.labelMode([1, 1, 2, 3], [true, true, true, true]), 1,
      'most frequent label wins');
  assert.strictEqual(WS.labelMode([0, 0, 5, 5], [true, true, true, true]), 5,
      'ties prefer non-background labels');
  assert.strictEqual(WS.labelMode([7, 0, 3, 0], [true, true, true, true]), 0,
      'background can be the most frequent');
  assert.strictEqual(WS.labelMode([7, 3, 3, 7], [true, true, true, true]), 3,
      'ties prefer the smaller label');
  assert.strictEqual(WS.labelMode([0, 9, 9, 4], [true, false, false, true]), 4,
      'invalid values are ignored');
  assert.strictEqual(WS.labelMode([BigInt(0), BigInt(5), BigInt(5), BigInt('9223372036854775808')],
      [true, true, true, true]), BigInt(5), 'works with 64 bit labels');

  assert.strictEqual(WS.parseLabelValue('12', 'uint32'), 12, 'parses 32 bit labels as numbers');
  assert.strictEqual(WS.parseLabelValue('1152921504606846979', 'uint64'),
      BigInt('1152921504606846979'), 'parses 64 bit labels as BigInt');
  assert.throws(() => WS.parseLabelValue('-1', 'uint32'), 'rejects negative labels');
  assert.strictEqual(WS.maxLabelValue('uint32'), BigInt(4294967295), 'max uint32 label');
  assert.strictEqual(WS.maxLabelValue('uint64'), BigInt('18446744073709551615'), 'max uint64 label');

  // Float values are rounded to float32 and written as short as possible.
  assert.strictEqual(WS.parseLabelValue('0.1', 'float32'), Math.fround(0.1), 'parses float32 values');
  assert.strictEqual(WS.parseLabelValue('-2.5', 'float32'), -2.5, 'negative float values');
  assert.throws(() => WS.parseLabelValue('a', 'float32'), 'rejects invalid float values');
  assert.throws(() => WS.parseLabelValue('', 'float32'), 'rejects empty float values');
  assert.strictEqual(WS.formatLabelValue(Math.fround(0.1), 'float32'), '0.1', 'short float32 values');
  assert.strictEqual(WS.formatLabelValue(Math.fround(1 / 3), 'float32'), '0.33333334',
      'float32 values with full precision');
  assert.strictEqual(WS.formatLabelValue(7, 'uint32'), '7', 'integer values');
  assert.strictEqual(WS.formatLabelValue(BigInt('18446744073709551615'), 'uint64'),
      '18446744073709551615', '64 bit values');

  assert.ok(WS.isValidLabelValue('4294967295', 'uint32'), 'largest uint32 label');
  assert.notOk(WS.isValidLabelValue('4294967296', 'uint32'), 'too large for uint32');
  assert.ok(WS.isValidLabelValue('4294967296', 'uint64'), 'fits into uint64');
  assert.notOk(WS.isValidLabelValue('0', 'uint8'), 'background is no label');
  assert.notOk(WS.isValidLabelValue('1.5', 'uint16'), 'integer data needs integer labels');
  assert.ok(WS.isValidLabelValue('1.5', 'float32'), 'float label');
  assert.notOk(WS.isValidLabelValue('0', 'float32'), 'float background is no label');
  assert.notOk(WS.isValidLabelValue('Infinity', 'float32'), 'float labels are finite');
});

QUnit.test('Writable stack volume types', function(assert) {
  let WS = CATMAID.WritableStack;
  let ws = metadata => ({metadata});
  assert.deepEqual(Array.from(WS.VOLUME_TYPES.label), ['uint32', 'uint64'], 'label data types');
  assert.deepEqual(Array.from(WS.VOLUME_TYPES.raw), ['uint8', 'uint16', 'float32'], 'raw data types');
  assert.strictEqual(WS.volumeType(ws({type: 'raw', dtype: 'uint8'})), 'raw', 'explicit raw');
  assert.strictEqual(WS.volumeType(ws({type: 'label', dtype: 'uint64'})), 'label', 'explicit label');
  assert.strictEqual(WS.volumeType(ws({dtype: 'uint32'})), 'label', 'uint32 without type is a label volume');
  assert.strictEqual(WS.volumeType(ws({dtype: 'uint16'})), 'raw', 'uint16 without type is a raw volume');
  assert.ok(WS.isLabelVolume(ws({})), 'uint32 is the default data type');
});

QUnit.test('Painting brush sizes', function(assert) {
  let PC = CATMAID.PaintingController;
  assert.strictEqual(PC.clampBrushSize(0), 1, 'at least 1');
  assert.strictEqual(PC.clampBrushSize(12.4), 12, 'rounded');
  assert.strictEqual(PC.clampBrushSize(999), PC.MAX_BRUSH_SIZE, 'at most the maximum');
  assert.strictEqual(PC.MAX_BRUSH_SIZE, 400, 'maximum of 400');

  let next = (size, direction) => PC.clampBrushSize(PC.nextBrushSize(size, direction));
  assert.deepEqual([1, 5, 10, 15, 395, 400].map(s => next(s, 1)), [10, 10, 20, 20, 400, 400],
      'larger: next multiple of 10, up to the maximum');
  assert.deepEqual([400, 20, 15, 10, 5, 1].map(s => next(s, -1)), [390, 10, 10, 1, 1, 1],
      'smaller: previous multiple of 10, at least 1');
});

QUnit.test('Painting brush voxels', function(assert) {
  let voxels = (x, y, size, type) => Array.from(
      CATMAID.PaintingLayer.brushVoxels(x, y, 0, size, type, new Map()).values());

  assert.deepEqual(voxels(10.5, 10.5, 1, 'circle'), [[10, 10, 0]], 'size one covers one voxel');
  assert.deepEqual(voxels(10.01, 10.01, 1, 'circle'), [[10, 10, 0]],
      'the voxel at the brush position is always covered');
  assert.strictEqual(voxels(10.5, 10.5, 3, 'circle').length, 9, 'circle of size three');
  assert.strictEqual(voxels(10.5, 10.5, 5, 'circle').length, 21, 'circle of size five');
  assert.strictEqual(voxels(10.5, 10.5, 5, 'square').length, 25, 'square of size five');
});

QUnit.test('Painting fill area bounds', function(assert) {
  // A 100x50 view at scale 2 (two screen pixels per voxel) whose left edge
  // is at stack x 10 and top edge at stack y 20.
  let view = document.createElement('div');
  let stackViewer = {
    s: 0,
    z: 3,
    scale: 2,
    getView: () => view,
    screenPosition: () => ({left: 10, top: 20}),
    primaryStack: {
      minZoomLevel: 0,
      MAX_S: 0,
      downsample_factors: [{x: 1, y: 1, z: 1}],
      anisotropy: () => ({x: 1, y: 1, z: 1}),
    },
  };
  let tool = {getEditor: () => null, getPaintValue: () => 1};
  let layer = new CATMAID.PaintingLayer(stackViewer, tool, null);
  layer.view.width = 100;
  layer.view.height = 50;
  let area = layer.fillArea(20, 10);
  assert.deepEqual(area.seed, [20, 25, 3], 'seed voxel');
  assert.deepEqual(area.min, [10, 20], 'first visible voxels');
  // The view ends exactly at stack x 60 and y 45, voxels 60 and 45 aren't
  // visible.
  assert.deepEqual(area.max, [59, 44], 'last visible voxels');

  layer.view.width = 101;
  assert.deepEqual(layer.fillArea(20, 10).max, [60, 44], 'partly visible voxels count');
});

QUnit.test('Painting location', function(assert) {
  // A view at scale 2 (two screen pixels per voxel) whose left edge is at
  // stack x 10 and top edge at stack y 20, on scale level 1.
  let stackViewer = {
    s: 1,
    z: 6,
    scale: 2,
    getView: () => document.createElement('div'),
    screenPosition: () => ({left: 10, top: 20}),
    primaryStack: {
      minZoomLevel: 0,
      MAX_S: 1,
      downsample_factors: [{x: 1, y: 1, z: 1}, {x: 2, y: 2, z: 1}],
      anisotropy: () => ({x: 1, y: 1, z: 1}),
    },
  };
  let tool = {
    getEditor: () => null,
    getPaintValue: () => 1,
    getPaintOptions: () => ({overwrite: true}),
    getBrush: () => ({type: 'circle', size: 1}),
  };
  let layer = new CATMAID.PaintingLayer(stackViewer, tool, null);
  let expected = {x: 15, y: 25, z: 6, s: 1};
  assert.deepEqual(layer.fillArea(11, 10).location, expected,
      'fills remember the clicked voxel of the reference stack');
  let stroke = layer.strokeVoxels(0, 0, 11, 10);
  assert.deepEqual(stroke.options, {overwrite: true, location: expected},
      'strokes remember their end point');
  let settings = {value: 2, options: {overwrite: false}};
  assert.deepEqual(layer.strokeVoxels(0, 0, 11, 10, settings).options,
      {overwrite: false, location: expected}, 'with passed in settings');
  assert.deepEqual(settings.options, {overwrite: false}, 'settings are not changed');
});

QUnit.test('Painting label hash colors', function(assert) {
  let WS = CATMAID.WritableStack;
  // Hash colors are computed with integer math, so that the shader of
  // painting layers gives the same colors. These are the expected values.
  assert.deepEqual([1, 2, 3, 1000, 4294967295].map(v => WS.hashColor(v)),
      ['#3066e8', '#9be830', '#e830d1', '#e85530', '#30e866'], '32 bit labels');
  assert.deepEqual(['9007199254740993', '1152921504606846979', '18446744073709551615']
      .map(v => WS.hashColor(BigInt(v))), ['#e830e8', '#30e88c', '#e83030'], '64 bit labels');
  assert.strictEqual(WS.hashColor(BigInt(1000)), WS.hashColor(1000),
      'small 64 bit labels have the color of the same 32 bit label');

  // Like HSL colors with saturation 0.8 and lightness 0.55: each channel is
  // 48 (0.19), 232 (0.91) or in between.
  let channels = [];
  for (let v = 1; v <= 1000; ++v) {
    let c = WS.hashColor(v);
    channels.push(parseInt(c.substr(1, 2), 16), parseInt(c.substr(3, 2), 16),
        parseInt(c.substr(5, 2), 16));
  }
  assert.ok(channels.every(c => c >= 48 && c <= 232), 'channels between 48 and 232');

  let sameAsNext = 0;
  for (let v = 1; v < 1000; ++v) {
    if (WS.hashColor(v) === WS.hashColor(v + 1)) ++sameAsNext;
  }
  assert.strictEqual(sameAsNext, 0, 'neighboring labels have different colors');

  // Float values are colored by their float32 bit pattern.
  let bits = value => new Uint32Array(new Float32Array([value]).buffer)[0];
  assert.strictEqual(CATMAID.WritableStack.hashColor(0.5, 'float32'),
      CATMAID.WritableStack.hashColor(bits(0.5)), 'float colors from bit patterns');
  assert.notStrictEqual(CATMAID.WritableStack.hashColor(0.5, 'float32'),
      CATMAID.WritableStack.hashColor(0.25, 'float32'), 'different floats, different colors');
});

QUnit.test('Painting in orthogonal views', function(assert) {
  // An XZ view of an XY stack: view x = data x, view y = data z, view z
  // (sections) = data y.
  let stack = Object.create(CATMAID.ReorientedStack.prototype);
  stack.baseToSelfPerm = [0, 2, 1];
  stack.selfToBasePerm = [0, 2, 1];
  stack.downsample_factors = [{x: 1, y: 1, z: 1}, {x: 2, y: 1, z: 2}];
  assert.deepEqual(CATMAID.PaintingLayer.viewToData(stack, [1, 2, 3]), [1, 3, 2],
      'view to data coordinates');
  assert.deepEqual(CATMAID.PaintingLayer.dataToView(stack, [1, 3, 2]), [1, 2, 3],
      'data to view coordinates');
  assert.deepEqual(CATMAID.PaintingLayer.dataDownsampleFactors(stack)[1], {x: 2, y: 2, z: 1},
      'downsampling factors in data orientation');
  let xy = {downsample_factors: [{x: 1, y: 1, z: 1}]};
  assert.deepEqual(CATMAID.PaintingLayer.viewToData(xy, [1, 2, 3]), [1, 2, 3],
      'XY views use data coordinates');

  stack.minZoomLevel = 0;
  stack.MAX_S = 0;
  stack.anisotropy = () => ({x: 1, y: 1, z: 1});
  let stackViewer = {
    s: 0,
    z: 7,
    scale: 1,
    getView: () => document.createElement('div'),
    screenPosition: () => ({left: 10, top: 20}),
    primaryStack: stack,
  };
  let tool = {getEditor: () => null, getBrush: () => ({type: 'circle', size: 1}),
      getPaintValue: () => 1, getPaintOptions: () => ({})};
  let layer = new CATMAID.PaintingLayer(stackViewer, tool, null);
  assert.deepEqual(layer.voxelAt(5, 3).coords, [15, 7, 23], 'voxels in data coordinates');
  assert.deepEqual(layer.strokeVoxels(5, 3, 5, 3).coords, [[15, 7, 23]],
      'strokes in data coordinates');
  assert.deepEqual(layer.locationAt(5, 3), {x: 15, y: 7, z: 23, s: 0},
      'locations in data coordinates');
});

QUnit.test('Painting copy-match', function(assert) {
  let C = CATMAID.PaintingCopyMatch;
  let width = 80, height = 80;
  let disc = (cx, cy, r) => {
    let mask = new Uint8Array(width * height);
    for (let y = 0; y < height; ++y) {
      for (let x = 0; x < width; ++x) {
        if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r) mask[x + width * y] = 1;
      }
    }
    return mask;
  };
  // Seeded noise, about normally distributed with a standard deviation of 10
  let seed = 1;
  let random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let noise = () => 10 * (random() + random() + random() + random() - 2) * Math.sqrt(3);
  let image = (mask, fg, bg) => Float32Array.from(mask, v => (v ? fg : bg) + noise());
  let sum = a => a.reduce((s, v) => s + v, 0);
  let iou = (a, b) => {
    let i = 0, u = 0;
    for (let k = 0; k < a.length; ++k) {
      i += a[k] && b[k];
      u += a[k] || b[k];
    }
    return i / u;
  };

  let square = new Uint8Array(25).fill(1);
  assert.deepEqual(Array.from(C.distance(square, 5, 5, 1)).slice(10, 15), [1, 2, 3, 2, 1],
      'distances inside, to the region border');
  let line = Uint8Array.from([0, 1, 1, 0, 0, 0]);
  assert.deepEqual(Array.from(C.distance(line, 6, 1, 0)), [1, 0, 0, 1, 2, 3], 'distances outside');
  assert.deepEqual(Array.from(C.distance(Uint8Array.from([1, 0, 0]), 1, 3, 0, [1, 10])),
      [0, 10, 20], 'distances with anisotropic voxels');
  let ring = disc(40, 40, 10).map((v, i) => v && !disc(40, 40, 5)[i] ? 1 : 0);
  assert.deepEqual(C.fillHoles(ring, width, height), disc(40, 40, 10), 'holes are filled');
  assert.deepEqual(C.smoothedAxes([1, 10]), [true, false], 'no smoothing along coarse axes');
  let noisy = image(disc(40, 40, 20), 60, 180);
  let estimate = C.noise(noisy, width, height, [false, false]);
  assert.ok(estimate > 8 && estimate < 12, `noise estimate (${estimate.toFixed(1)} for 10)`);
  assert.ok(Math.abs(C.noise(noisy, width, height) - estimate / 3) < 1e-6,
      'noise after smoothing 3x3 voxels');

  // A single copied voxel: the spread is at least the noise of the image.
  let single = new Uint8Array(width * height);
  single[40 + width * 40] = 1;
  let singleModel = C.model({width, height, mask: single, image: noisy, reference: noisy});
  assert.ok(singleModel.sigma >= C.noise(noisy, width, height) - 1e-6, 'spread of small shapes');

  // The label grows and moves between sections.
  let source = disc(35, 38, 15), target = disc(38, 40, 19);
  let model = C.model({width, height, mask: source, image: image(target, 60, 180),
      reference: image(source, 60, 180)});
  assert.ok(Math.abs(model.center - 60) < 3, 'intensity of the label');
  let shape = C.shape(model, model.tolerance, model.growth, 38 + width * 40);
  assert.ok(iou(shape, target) > 0.9, `fitted shape (IoU ${iou(shape, target).toFixed(3)}, ` +
      `copy ${iou(source, target).toFixed(3)})`);
  assert.ok(C.shape(model, model.tolerance, 0).every((v, i) => !v || source[i]),
      'without growth, the copied shape only shrinks');
  assert.ok(sum(C.shape(model, 0.1, model.growth)) < 0.05 * sum(source),
      'almost nothing matches without tolerance');

  // Brightness differences between sections are compensated.
  model = C.model({width, height, mask: source, image: image(target, 90, 210),
      reference: image(source, 60, 180)});
  assert.ok(Math.abs(model.center - 90) < 3, 'intensity of the label, brighter section');
  shape = C.shape(model, model.tolerance, model.growth);
  assert.ok(iou(shape, target) > 0.9, `different brightness (IoU ${iou(shape, target).toFixed(3)})`);

  // Cells with dark boundaries: a new boundary splits the copied shape, the
  // part with the cursor is kept.
  let cell = disc(40, 40, 20);
  let boundaryOf = mask => C.distance(mask, width, height, 0).map(d => d > 0 && d <= 2 ? 1 : 0);
  let reference = image(boundaryOf(cell), 40, 180);
  let split = image(boundaryOf(cell).map((v, i) => v || (i % width === 45) ? 1 : 0), 40, 180);
  let truth = cell.map((v, i) => v && i % width < 45 ? 1 : 0);
  model = C.model({width, height, mask: cell, image: split, reference});
  shape = C.shape(model, model.tolerance, model.growth, 30 + width * 40);
  assert.ok(iou(shape, truth) > 0.9, `the part behind the new boundary is left out ` +
      `(IoU ${iou(shape, truth).toFixed(3)})`);
  shape = C.shape(model, model.tolerance, model.growth, 55 + width * 40);
  assert.ok(sum(shape) < sum(truth), 'the cursor selects the part');
});

QUnit.test('Painting interpolation of shapes', function(assert) {
  let I = CATMAID.PaintingInterpolation;
  let disc = (cx, cy, r, ry = r) => {
    let shape = {x0: cx - r, y0: cy - ry, width: 2 * r + 1, height: 2 * ry + 1};
    shape.mask = new Uint8Array(shape.width * shape.height);
    for (let y = -ry; y <= ry; ++y) {
      for (let x = -r; x <= r; ++x) {
        if (x * x / (r * r) + y * y / (ry * ry) <= 1) shape.mask[x + r + shape.width * (y + ry)] = 1;
      }
    }
    return shape;
  };
  let area = shape => shape.mask.reduce((s, v) => s + v, 0);
  let radius = shape => Math.sqrt(area(shape) / Math.PI);

  let a = disc(50, 50, 10), b = disc(50, 50, 30);
  let between = I.interpolator(a, b);
  assert.ok(Math.abs(radius(between(0.5)) - 20) < 1, `halfway (radius ${radius(between(0.5)).toFixed(2)})`);
  assert.ok(Math.abs(radius(between(0.25)) - 15) < 1, 'closer to the first shape');
  assert.deepEqual(I.crop(between(0)), a, 'the first shape at 0');
  assert.deepEqual(I.crop(between(1)), b, 'the second shape at 1');
  assert.deepEqual(I.crop(I.interpolator(a, a)(0.3)), a, 'equal shapes stay the same');

  // Shifted shapes
  a = disc(45, 50, 15);
  b = disc(55, 50, 15);
  let middle = I.crop(I.interpolator(a, b)(0.5));
  assert.strictEqual(middle.x0 + (middle.width - 1) / 2, 50, 'moves between both shapes');
  let valid = true;
  for (let y = 0; y < 100; ++y) {
    for (let x = 0; x < 100; ++x) {
      let inA = I.contains(a, x, y), inB = I.contains(b, x, y), inMiddle = I.contains(middle, x, y);
      if ((inA && inB && !inMiddle) || (inMiddle && !inA && !inB)) valid = false;
    }
  }
  assert.ok(valid, 'contains the overlap and stays within the union');
  assert.strictEqual(I.interpolator(disc(20, 20, 5), disc(50, 50, 5)), null, 'needs overlap');

  // The same shapes with voxels that are five times as large along y
  middle = I.crop(I.interpolator(disc(50, 50, 10, 2), disc(50, 50, 30, 6), [1, 5])(0.5));
  assert.ok(Math.abs(middle.width - 41) <= 3 && Math.abs(middle.height - 9) <= 1,
      `anisotropic voxels (${middle.width} x ${middle.height})`);

  // Scale levels
  let fine = {x: 1, y: 1}, coarse = {x: 2, y: 2};
  let square = {x0: 4, y0: 6, width: 4, height: 2, mask: new Uint8Array(8).fill(1)};
  assert.deepEqual(I.crop(I.resample(square, coarse, fine)),
      {x0: 8, y0: 12, width: 8, height: 4, mask: new Uint8Array(32).fill(1)}, 'to a finer level');
  assert.deepEqual(I.crop(I.resample(square, fine, coarse)),
      {x0: 2, y0: 3, width: 2, height: 1, mask: Uint8Array.from([1, 1])}, 'to a coarser level');
  let single = {x0: 4, y0: 4, width: 1, height: 1, mask: Uint8Array.from([1])};
  assert.strictEqual(area(I.resample(single, fine, coarse)), 1, 'thin shapes are kept');
});

QUnit.test('Painting interpolation of sections', function(assert) {
  let done = assert.async();
  let I = CATMAID.PaintingInterpolation, STATES = I.STATES;
  const W = 120, H = 100, D = 20;

  // A painting layer and editor in memory, with 64 bit labels
  let zero = BigInt(0), label = BigInt('9007199254740993'), other = BigInt(7);
  let data = new BigUint64Array(W * H * D);
  let index = (x, y, z) => x + W * (y + H * z);
  let editor = {
    zero: () => zero,
    sync: () => Promise.resolve(),
    paint: (level, coords, value, {overwrite, onlyLabel}) => {
      let changed = 0;
      for (let c of coords) {
        let i = index(...c);
        if (data[i] === value || (!overwrite && data[i] !== zero) ||
            (onlyLabel !== undefined && data[i] !== onlyLabel)) continue;
        data[i] = value;
        ++changed;
      }
      return Promise.resolve(changed);
    },
  };
  let layer = {
    paintingTool: {getEditor: () => editor},
    stack: {resolution: {x: 4, y: 4, z: 40}},
    viewDims: () => [W, H, D],
    toData: c => c,
    readLabels: (level, x0, y0, width, height, z) => {
      let labels = new BigUint64Array(width * height);
      for (let y = 0; y < height; ++y) {
        for (let x = 0; x < width; ++x) labels[x + width * y] = data[index(x0 + x, y0 + y, z)];
      }
      return Promise.resolve(labels);
    },
  };
  let history = new I.PaintedSections([{x: 1, y: 1, z: 1}]);
  let interpolation = new I.Interpolation(history);
  let rectangle = (x0, y0, x1, y1) => {
    let voxels = [];
    for (let y = y0; y <= y1; ++y) {
      for (let x = x0; x <= x1; ++x) voxels.push([x, y]);
    }
    return voxels;
  };
  let set = (z, value, ...bounds) => {
    let voxels = rectangle(...bounds);
    for (let [x, y] of voxels) data[index(x, y, z)] = value;
    if (value === label) {
      history.add(label, 0, z, voxels);
    } else {
      history.sectionChanged(0, z);
    }
  };
  let count = (z, value = label) => {
    let n = 0;
    for (let i = W * H * z; i < W * H * (z + 1); ++i) n += data[i] === value ? 1 : 0;
    return n;
  };
  let bounds = z => {
    let xs = [], ys = [];
    for (let y = 0; y < H; ++y) {
      for (let x = 0; x < W; ++x) {
        if (data[index(x, y, z)] === label) {
          xs.push(x);
          ys.push(y);
        }
      }
    }
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  };
  let update = aborted => interpolation.update(layer, label, aborted);

  update()
    .then(result => {
      assert.strictEqual(result.state, STATES.NOTHING_PAINTED, 'nothing painted');
      set(4, label, 40, 40, 59, 59);
      return update();
    })
    .then(result => {
      assert.strictEqual(result.state, STATES.ONE_SECTION, 'only one section');
      // An area of the label that wasn't painted now, and another label
      for (let [x, y] of rectangle(100, 80, 110, 90)) {
        data[index(x, y, 4)] = data[index(x, y, 8)] = label;
      }
      for (let [x, y] of rectangle(45, 45, 49, 49)) data[index(x, y, 6)] = other;
      set(8, label, 40, 40, 59, 59);
      return update();
    })
    .then(result => {
      assert.deepEqual([result.state, result.from, result.to], [STATES.DONE, 4, 8], 'interpolates');
      assert.deepEqual([count(5), count(6), count(7)], [400, 375, 400], 'all sections in between');
      assert.deepEqual(bounds(5), [40, 40, 59, 59], 'only the painted area');
      assert.strictEqual(count(6, other), 25, 'other labels are kept');
      assert.strictEqual(count(3) + count(9), 0, 'no other sections');
      assert.strictEqual(result.changed, 1175, 'number of changed voxels');
      // A second stroke in the same section
      set(8, label, 60, 40, 79, 59);
      return update();
    })
    .then(() => {
      assert.deepEqual(bounds(8), [40, 40, 110, 90], 'painted section');
      let [x0, y0, x1, y1] = bounds(6);
      assert.ok(x0 === 40 && y0 === 40 && y1 === 59 && x1 > 62 && x1 < 78,
          `the second stroke is interpolated, too (to ${x1})`);
      assert.ok(bounds(5)[2] < x1 && x1 < bounds(7)[2], 'grows from section to section');
      // Erase the second stroke again, and an interpolated part by hand.
      set(8, zero, 60, 40, 79, 59);
      set(5, zero, 40, 40, 41, 59);
      return update();
    })
    .then(() => {
      assert.deepEqual(bounds(6), [40, 40, 59, 59], 'shrinks after erasing');
      assert.deepEqual(bounds(5), [42, 40, 59, 59], 'voxels erased by hand stay erased');
      return update();
    })
    .then(result => {
      assert.strictEqual(result.changed, 0, 'nothing changes without painting');
      assert.strictEqual(history.lastOther(label, 0, 8).z, 4, 'previous section');
      assert.strictEqual(history.lastOther(label, 0, 12).z, 8, 'previous section for a new one');
      set(12, label, 40, 40, 49, 59);
      return update(() => true);
    })
    .then(result => {
      assert.strictEqual(result.state, STATES.ABORTED, 'can be aborted');
      assert.strictEqual(count(10), 0, 'nothing painted if aborted');
      return update();
    })
    .then(result => {
      assert.deepEqual([result.from, result.to], [8, 12], 'continues from the last section');
      assert.deepEqual(bounds(6), [40, 40, 59, 59], 'older results are kept');
      assert.ok(count(10) > 200 && count(10) < 400, 'interpolates the next sections');
      set(13, label, 40, 40, 49, 59);
      return update();
    })
    .then(result => {
      assert.strictEqual(result.state, STATES.ADJACENT, 'no section in between');
      set(16, label, 0, 0, 5, 5);
      return update();
    })
    .then(result => {
      assert.strictEqual(result.state, STATES.NO_OVERLAP, 'no overlap');
      assert.strictEqual(count(14) + count(15), 0, 'nothing painted without overlap');
      set(16, zero, 0, 0, 5, 5);
      return update();
    })
    .then(result => {
      assert.strictEqual(result.state, STATES.ERASED, 'everything erased');
      assert.strictEqual(history.get(label)[0].z, 13, 'erased sections are forgotten');
    })
    .catch(error => assert.ok(false, error.stack))
    .then(done);
});

QUnit.test('Painted sections on different scale levels', function(assert) {
  let history = new CATMAID.PaintingInterpolation.PaintedSections(
      [{x: 1, y: 1, z: 1}, {x: 2, y: 2, z: 1}, {x: 4, y: 4, z: 2}]);
  history.add(1, 1, 5, [[10, 10]]);
  history.add(1, 0, 5, [[30, 20]]);
  assert.strictEqual(history.get(1).length, 1, 'the same section');
  let entry = history.get(1)[0];
  assert.deepEqual([entry.level, entry.x0, entry.y0, entry.width, entry.height, entry.mixedLevels],
      [0, 20, 20, 11, 2, true], 'uses the finer level');
  assert.ok(history.isSection(entry, 2, 2) && !history.isSection(entry, 2, 3), 'coarser sections');
  let version = entry.version;
  history.sectionChanged(2, 2);
  assert.strictEqual(entry.version, version + 1, 'changes on coarser levels');
  history.add(1, 0, 9, [[0, 0]]);
  history.add(2, 0, 7, [[0, 0]]);
  assert.strictEqual(history.lastOther(1, 0, 9), entry, 'sections are stored by label');
  history.add(1, 0, 5, [[0, 0]]);
  assert.strictEqual(history.get(1)[0], entry, 'the section painted last comes first');
});

QUnit.test('Painting sends only changed regions of blocks', function(assert) {
  let done = assert.async();
  let Editor = CATMAID.WritableStackEditor;

  let blockSize = [8, 6, 4];
  let index = (x, y, z) => x + 8 * (y + 6 * z);
  for (let ArrayType of [Uint8Array, Uint32Array, BigUint64Array, Float32Array]) {
    let value = v => ArrayType === BigUint64Array ? BigInt(v) : v;
    let data = new ArrayType(8 * 6 * 4).fill(value(3));
    let mask = new Uint8Array(data.length);
    let box = {min: blockSize.slice(), max: [-1, -1, -1]};
    for (let [x, y, z] of [[2, 1, 3], [4, 0, 3], [3, 1, 2]]) {
      data[index(x, y, z)] = value(9);
      mask[index(x, y, z)] = 1;
      Editor.extendBox(box, x, y, z);
    }
    assert.deepEqual(box, {min: [2, 0, 2], max: [4, 1, 3]}, 'bounding box of all voxels');
    let region = Editor.cropBlock(data, mask, blockSize, box);
    assert.deepEqual(region.size, [3, 2, 2], 'region size');
    assert.deepEqual(Array.from(region.mask), [0, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0], 'region of the mask');
    assert.strictEqual(region.data.constructor, ArrayType, 'data type is kept');
    assert.deepEqual(Array.from(region.data, Number), [0, 0, 0, 0, 9, 0, 0, 0, 9, 9, 0, 0],
        'data outside of the mask is zero');
  }

  // Paint into an editor whose first save is still running.
  let cache = {
    readBlock: () => Promise.resolve(undefined),
    isLoading: () => false,
    getStateID: () => undefined,
    getCached: () => undefined,
    has: () => false,
  };
  for (let name of ['setBlock', 'blockChanged', 'unpin', 'setStateID', 'evict']) {
    cache[name] = () => {};
  }
  let editor = Object.create(Editor.prototype);
  Object.assign(editor, {
    projectId: 1, writableStack: {id: 1, name: 'Test'}, cache,
    downsampleFactors: [{x: 1, y: 1, z: 1}], syncDelay: 1e6, _edits: new Map(),
    _loading: new Map(), _syncTimeout: null, _sync: null, _failedSyncs: 0, _location: null,
    destroyed: false, _updatedBlocks: new Map(), _outdatedRegions: [], _checkTimeout: null,
    tileSource: {
      dataType: () => 'uint32',
      numScaleLevels: () => 1,
      datasetAttributes: [{get_dimensions: () => [16, 12, 8], get_block_size: () => blockSize}],
    },
  });
  CATMAID.asEventSource(editor);

  let sent = [], finish = [];
  editor._sendBlocks = function(level, batch) {
    sent.push(batch.map(e => {
      e.sending = e.version;
      return Editor.cropBlock(e.data, e.mask, blockSize, e.box);
    }));
    return new Promise(resolve => finish.push(resolve))
        .then(() => this._handleWritten(level, batch, {blocks: batch.map(e =>
            ({scale_level: level, grid_position: e.position, etag: '"a"'}))}));
  };

  let saved;
  editor.paint(0, [[9, 1, 0]], 5)
    .then(() => {
      saved = editor.sync();
      return editor.paint(0, [[11, 2, 0]], 5);
    })
    .then(() => {
      assert.strictEqual(sent.length, 1, 'first save is running');
      finish[0]();
      return new Promise(resolve => window.setTimeout(resolve, 0));
    })
    .then(() => {
      assert.strictEqual(sent.length, 2, 'voxels painted during a save are saved afterwards');
      assert.deepEqual(sent[0][0].size, [1, 1, 1], 'first save: one voxel');
      assert.deepEqual(sent[1][0].size, [3, 2, 1], 'second save: region of both strokes');
      assert.deepEqual(Array.from(sent[1][0].mask), [1, 0, 0, 0, 0, 1], 'second save: both voxels');
      finish[1]();
      return saved;
    })
    .then(() => {
      assert.strictEqual(editor._edits.size, 0, 'everything is saved');
      window.clearTimeout(editor._syncTimeout);
      done();
    })
    .catch(error => {
      assert.ok(false, error.stack);
      done();
    });
});

QUnit.test('Painting with background updates of scale levels', function(assert) {
  let done = assert.async();
  let WS = CATMAID.WritableStack, Editor = CATMAID.WritableStackEditor;
  let wait = () => new Promise(resolve => window.setTimeout(resolve, 0));
  let blockSize = [4, 4, 1];
  let evicted = [], cached = new Map();
  let cache = {
    readBlock: () => Promise.resolve(undefined),
    isLoading: () => false,
    getCached: () => undefined,
    getStateID: (...key) => cached.get(key.join('/')),
    setStateID: (l, x, y, z, etag) => cached.set([l, x, y, z].join('/'), etag),
    has: (...key) => cached.has(key.join('/')),
    evict: (...key) => { evicted.push(key.join('/')); cached.delete(key.join('/')); },
    cachedBlockKeys: () => new Set(cached.keys()),
    setBlock: () => {}, blockChanged: () => {}, unpin: () => {},
  };
  let originalGet = CATMAID.ImageBlock.GlobalCacheManager.get;
  CATMAID.ImageBlock.GlobalCacheManager.get = () => cache;
  let serverBlock = {block: new nj.NdArray(nj.ndarray(new Uint32Array(16).fill(3), blockSize, [1, 4, 16])), etag: 'B'};
  let editor = new Editor(1, {id: 5, name: 'Test'}, {
    dataType: () => 'uint32',
    numScaleLevels: () => 3,
    datasetAttributes: [16, 8, 4].map(n =>
        ({get_dimensions: () => [n, n, 2], get_block_size: () => blockSize})),
    readBlock: () => Promise.resolve(serverBlock),
  }, [{x: 1, y: 1, z: 1}, {x: 2, y: 2, z: 1}, {x: 4, y: 4, z: 1}]);
  CATMAID.ImageBlock.GlobalCacheManager.get = originalGet;
  editor.syncDelay = 1e6;
  let response;
  editor._sendBlocks = function(level, batch) {
    batch.forEach(e => e.sending = e.version);
    return new Promise(resolve => { response = resolve; })
        .then(options => this._handleWritten(level, batch, {background: true, blocks: batch.map(e =>
            Object.assign({scale_level: level, grid_position: e.position, etag: 'C'}, options))}));
  };

  let saved, entry;
  editor.paint(0, [[5, 5, 0]], 7)
    .then(() => { saved = editor.sync(); response(); return saved; })
    .then(() => {
      // A message about updated blocks
      assert.ok(editor._outdatedTimeout !== null, 'waits for updates');
      cached = new Map([['1/0/0/0', 'A'], ['1/1/1/0', 'A'], ['2/0/0/0', 'D']]);
      let blocks = [[1, 'B'], [2, 'D']].map(([scale_level, etag]) =>
          ({scale_level, grid_position: [0, 0, 0], etag}));
      WS.trigger(WS.EVENT_BLOCKS_UPDATED, 6, blocks, true);
      assert.deepEqual(evicted, [], 'other writable stacks are ignored');
      WS.trigger(WS.EVENT_BLOCKS_UPDATED, 5, blocks, true);
      assert.deepEqual(evicted, ['1/0/0/0'], 'only blocks with a new state are reloaded');
      assert.strictEqual(editor._outdatedTimeout, null, 'all updates are done');

      // No message
      evicted = [];
      editor._outdatedRegions = [{level: 0, min: [5, 5, 0], max: [5, 5, 0]}];
      cached = new Map(['0/1/1/0', '1/0/0/0', '1/1/1/0', '1/0/0/1', '2/0/0/0'].map(k => [k, 'A']));
      editor._reloadOutdatedRegions();
      assert.deepEqual(evicted, ['1/0/0/0', '2/0/0/0'], 'coarser blocks at saved regions are reloaded');

      // An update of a block with unsaved changes
      evicted = [];
      return editor.paint(1, [[1, 0, 0]], 9);
    })
    .then(() => {
      entry = editor._edits.get('1/0/0/0');
      WS.trigger(WS.EVENT_BLOCKS_UPDATED, 5,
          [{scale_level: 1, grid_position: [0, 0, 0], etag: 'B'}], true);
      return wait();
    })
    .then(() => {
      assert.strictEqual(entry.etag, 'B', 'unsaved changes are based on the updated block');
      assert.deepEqual(Array.from(entry.data.slice(0, 3)), [3, 9, 3], 'and are kept');

      // An update during a save: this block has to be loaded again.
      saved = editor.sync();
      WS.trigger(WS.EVENT_BLOCKS_UPDATED, 5,
          [{scale_level: 1, grid_position: [0, 0, 0], etag: 'X'}], true);
      assert.strictEqual(entry.outdated, true, 'outdated while sending');
      response();
      return saved;
    })
    .then(() => {
      assert.deepEqual(evicted, ['1/0/0/0'], 'reloaded after the save');
      assert.strictEqual(editor._edits.size, 0, 'everything is saved');
      evicted = [];
      return editor.paint(1, [[2, 0, 0]], 9);
    })
    .then(() => { saved = editor.sync(); response({rebased: true}); return saved; })
    .then(() => {
      assert.deepEqual(evicted, ['1/0/0/0'], 'blocks the server rebased are reloaded');
      return editor.destroy();
    })
    .then(wait)
    .then(() => {
      // Still waits for updates
      cached = new Map([['2/0/0/0', 'A']]);
      evicted = [];
      let blocks = [{scale_level: 2, grid_position: [0, 0, 0], etag: 'E'}];
      WS.trigger(WS.EVENT_BLOCKS_UPDATED, 5, blocks, true);
      assert.deepEqual(evicted, ['2/0/0/0'], 'updates after painting ended are handled');
      cached.set('2/0/0/0', 'A');
      WS.trigger(WS.EVENT_BLOCKS_UPDATED, 5, blocks, true);
      assert.strictEqual(evicted.length, 1, 'and no more afterwards');
      done();
    })
    .catch(error => {
      assert.ok(false, error.stack);
      done();
    });
});

QUnit.test('Painting block checksums', function(assert) {
  // The expected checksums were computed with Python's zlib.crc32() from the
  // big endian data.
  let size = [2, 3, 4], stride = [1, 2, 6];
  let range = (ArrayType, f) => ArrayType.from({length: 24}, (_, i) => f(i));
  let expected = [
    [range(Uint8Array, i => i), 2190845590, 1759607344],
    [range(Uint16Array, i => i * 300), 3880188364, 745646528],
    [range(Uint32Array, i => i * 70000), 2429774187, 1559341291],
    [range(BigUint64Array, i => BigInt(i) * BigInt(8589934597)), 4086917355, 558524327],
    [range(Float32Array, i => i * 0.37), 1086193649, 965869223],
  ];
  let checksum = CATMAID.WritableStack.blockChecksum;
  for (let [data, full, clipped] of expected) {
    let name = data.constructor.name;
    let block = new nj.NdArray(nj.ndarray(data, size, stride));
    assert.strictEqual(checksum(block, size), full, `${name}: whole block`);
    assert.strictEqual(checksum(block, [1, 3, 2]), clipped, `${name}: part of a block`);
    assert.strictEqual(checksum(block, [2, 3, 5]), undefined, `${name}: too small block`);
    // Data that starts within its buffer, like the one from WebAssembly
    let shifted = new data.constructor(27);
    shifted.set(data, 3);
    block = new nj.NdArray(nj.ndarray(shifted.subarray(3), size, stride));
    assert.strictEqual(checksum(block, size), full, `${name}: with buffer offset`);
  }
  let transposed = new nj.NdArray(nj.ndarray(new Uint8Array(24), size, [12, 4, 1]));
  assert.strictEqual(checksum(transposed, size), undefined, 'other memory layouts');
});

QUnit.test('Painting reloads only blocks that differ from the server', function(assert) {
  let done = assert.async();
  let WS = CATMAID.WritableStack, Editor = CATMAID.WritableStackEditor;
  let wait = () => new Promise(resolve => window.setTimeout(resolve, 20));
  let blockSize = [4, 4, 1];
  let makeBlock = (...values) => {
    let data = new Uint32Array(16);
    values.forEach(([i, v]) => { data[i] = v; });
    return new nj.NdArray(nj.ndarray(data, blockSize, [1, 4, 16]));
  };
  let checksum = (...values) => WS.blockChecksum(makeBlock(...values), blockSize);
  let update = (level, etag, sum) =>
      ({scale_level: level, grid_position: [0, 0, 0], etag, checksum: sum});

  let blocks = new Map(), etags = new Map(), evicted = [];
  let k = key => key.join('/');
  let cache = {
    readBlock: (...key) => Promise.resolve(blocks.get(k(key))),
    isLoading: () => false,
    getCached: (...key) => blocks.get(k(key)),
    getStateID: (...key) => etags.get(k(key)),
    setStateID: (l, x, y, z, etag) => etags.set(k([l, x, y, z]), etag),
    has: (...key) => blocks.has(k(key)),
    evict: (...key) => {
      evicted.push(k(key));
      blocks.delete(k(key));
      etags.delete(k(key));
    },
    cachedBlockKeys: () => new Set(blocks.keys()),
    setBlock: (l, x, y, z, block) => blocks.set(k([l, x, y, z]), block),
    blockChanged: () => {}, unpin: () => {},
  };
  let load = () => {
    evicted = [];
    for (let level of [0, 1, 2]) {
      blocks.set(`${level}/0/0/0`, makeBlock());
      etags.set(`${level}/0/0/0`, 'A');
    }
  };
  load();

  let originalGet = CATMAID.ImageBlock.GlobalCacheManager.get;
  CATMAID.ImageBlock.GlobalCacheManager.get = () => cache;
  let editor = new Editor(1, {id: 5, name: 'Test'}, {
    dataType: () => 'uint32',
    numScaleLevels: () => 3,
    datasetAttributes: [16, 8, 4].map(n =>
        ({get_dimensions: () => [n, n, 1], get_block_size: () => blockSize})),
  }, [{x: 1, y: 1, z: 1}, {x: 2, y: 2, z: 1}, {x: 4, y: 4, z: 1}]);
  CATMAID.ImageBlock.GlobalCacheManager.get = originalGet;
  editor.syncDelay = 1e6;
  let respond;
  editor._sendBlocks = function(level, batch) {
    batch.forEach(e => e.sending = e.version);
    return new Promise(resolve => { respond = resolve; })
        .then(result => this._handleWritten(level, batch, result));
  };

  // Two of four voxels: the label wins on level one, but not on level two.
  let square = [[0, 0, 0], [1, 0, 0]];
  let saved;
  editor.paint(0, square, 7)
    .then(() => {
      saved = editor.sync();
      respond({blocks: [update(0, 'B', checksum([0, 7], [1, 7])),
          update(1, 'B', checksum([0, 7])), update(2, 'B', checksum([5, 1]))]});
      return saved.then(wait);
    })
    .then(() => {
      assert.deepEqual(evicted, ['2/0/0/0'], 'only the block with other data is reloaded');
      assert.strictEqual(blocks.get('1/0/0/0').get(0, 0, 0), 7, 'the other block shows the stroke');
      assert.strictEqual(etags.get('1/0/0/0'), 'B', 'and has the new state');
      assert.strictEqual(editor._updatedBlocks.size, 0, 'nothing left to check');

      // More is painted while a save is running.
      load();
      return editor.paint(0, square, 7);
    })
    .then(() => {
      saved = editor.sync();
      return editor.paint(0, [[2, 0, 0], [3, 0, 0]], 8);
    })
    .then(() => {
      let respondFirst = respond;
      respondFirst({blocks: [update(0, 'B'), update(1, 'B', checksum([0, 7]))]});
      return wait();
    })
    .then(() => {
      assert.deepEqual(evicted, [], 'a block with newer unsaved changes is kept');
      assert.strictEqual(etags.get('1/0/0/0'), 'A', 'with its old state');
      assert.ok(editor._updatedBlocks.get('1/0/0/0').waiting, 'it is checked again later');
      respond({blocks: [update(0, 'C'), update(1, 'C', checksum([0, 7], [1, 8]))]});
      return saved.then(wait);
    })
    .then(() => {
      assert.deepEqual(evicted, [], 'not reloaded after the second save');
      assert.strictEqual(etags.get('1/0/0/0'), 'C', 'it has the latest state');

      // The second save doesn't change the waiting block, which differs.
      load();
      return editor.paint(0, square, 7);
    })
    .then(() => { saved = editor.sync(); return editor.paint(0, [[2, 0, 0]], 8); })
    .then(() => {
      respond({blocks: [update(0, 'B'), update(1, 'B', checksum([0, 7], [5, 1]))]});
      return wait();
    })
    .then(() => {
      assert.deepEqual(evicted, [], 'waits for the unsaved changes');
      respond({blocks: [update(0, 'C')]});
      return saved.then(wait);
    })
    .then(() => {
      assert.deepEqual(evicted, ['1/0/0/0'], 'reloaded once everything is saved');

      // Painting on a scale level whose block wasn't compared yet
      load();
      blocks.set('1/0/0/0', makeBlock([3, 9]));
      editor._blockUpdated(update(1, 'B', checksum()));
      editor._blockUpdated(update(2, 'B', checksum()));
      let painted = editor.paint(1, [[0, 0, 0]], 5);
      assert.deepEqual(evicted, ['1/0/0/0'], 'it is compared right away and reloaded');
      return painted.then(() => editor.paint(2, [[1, 1, 0]], 5));
    })
    .then(() => {
      assert.strictEqual(editor._edits.get('2/0/0/0').etag, 'B', 'edits use the new state');
      editor._edits.clear();
      window.clearTimeout(editor._syncTimeout);
      editor._syncTimeout = null;

      // Background updates
      load();
      return editor.paint(0, square, 7);
    })
    .then(() => {
      saved = editor.sync();
      respond({background: true, blocks: [update(0, 'B')]});
      return saved;
    })
    .then(() => {
      WS.trigger(WS.EVENT_BLOCKS_UPDATED, 5, [update(1, 'B', checksum([0, 7]))], false);
      WS.trigger(WS.EVENT_BLOCKS_UPDATED, 5, [update(2, 'B', checksum([5, 1]))], false);
      return wait();
    })
    .then(() => {
      assert.strictEqual(etags.get('1/0/0/0'), 'B', 'same data after a background update');
      assert.deepEqual(evicted, [], 'other data can be from before the last save');
      WS.trigger(WS.EVENT_BLOCKS_UPDATED, 5, [], true);
      return wait();
    })
    .then(() => {
      assert.deepEqual(evicted, ['2/0/0/0'], 'reloaded after the last update');
      return editor.destroy();
    })
    .then(done)
    .catch(error => {
      assert.ok(false, error.stack);
      done();
    });
});

QUnit.test('Painting handles updates of blocks that are still loading', function(assert) {
  let done = assert.async();
  let WS = CATMAID.WritableStack, Editor = CATMAID.WritableStackEditor;
  let wait = () => new Promise(resolve => window.setTimeout(resolve, 30));
  let blockSize = [4, 4, 1];
  let makeBlock = value => new nj.NdArray(
      nj.ndarray(new Uint32Array(16).fill(value), blockSize, [1, 4, 16]));
  let update = (level, etag, value) => ({scale_level: level, grid_position: [0, 0, 0],
      etag, checksum: WS.blockChecksum(makeBlock(value), blockSize)});

  // Requests stay open until they are answered.
  let requests = [];
  let answer = (etag, value) =>
      requests.shift().resolve(etag ? {block: makeBlock(value), etag} : undefined);
  let source = {
    id: 'test-loading-updates',
    prefersCombinedRequests: () => false,
    readBlock: (...key) => new Promise((resolve, reject) =>
        requests.push({key: key.slice(0, 4).join('/'), resolve, reject})),
    dataType: () => 'uint32',
    numScaleLevels: () => 3,
    datasetAttributes: [16, 8, 4].map(n =>
        ({get_dimensions: () => [n, n, 1], get_block_size: () => blockSize})),
  };
  let cache = new CATMAID.ImageBlock.Cache(source);
  let originalGet = CATMAID.ImageBlock.GlobalCacheManager.get;
  CATMAID.ImageBlock.GlobalCacheManager.get = () => cache;
  let editor = new Editor(1, {id: 6, name: 'Test'}, source,
      [{x: 1, y: 1, z: 1}, {x: 2, y: 2, z: 1}, {x: 4, y: 4, z: 1}]);
  CATMAID.ImageBlock.GlobalCacheManager.get = originalGet;
  editor.syncDelay = 1e6;
  let message = (...blocks) => WS.trigger(WS.EVENT_BLOCKS_UPDATED, 6, blocks, true);
  let respond;
  editor._sendBlocks = function(level, batch) {
    batch.forEach(e => e.sending = e.version);
    return new Promise(resolve => { respond = resolve; })
        .then(result => this._handleWritten(level, batch, result));
  };
  let isCached = level => cache.has(level, 0, 0, 0);
  let state = level => cache.getStateID(level, 0, 0, 0);

  // The old version arrives after the message.
  cache.readBlock(1, 0, 0, 0);
  message(update(1, 'B', 2));
  message(update(1, 'C', 3));
  answer('A', 1);
  wait()
    .then(() => {
      assert.notOk(isCached(1), 'an outdated block is loaded again');
      assert.strictEqual(editor._loadingUpdates.size, 0, 'nothing left to wait for');

      cache.readBlock(1, 0, 0, 0);
      message(update(1, 'C', 3));
      answer('C', 3);
      return wait();
    })
    .then(() => {
      assert.ok(isCached(1), 'a block that was loaded in its new version is kept');
      assert.strictEqual(state(1), 'C', 'with its state');

      // The block didn't exist when it was requested.
      cache.readBlock(2, 0, 0, 0);
      message(update(2, 'B', 2));
      answer();
      return wait();
    })
    .then(() => {
      assert.notOk(isCached(2), 'a block that was created meanwhile is loaded again');

      // Failed requests
      cache.readBlock(2, 0, 0, 0).catch(() => {});
      message(update(2, 'B', 2));
      requests.shift().reject(new Error('Test'));
      return wait();
    })
    .then(() => {
      assert.strictEqual(editor._loadingUpdates.size, 0, 'no waiting after a failed request');

      // A save updates a block that is still loading.
      let painted = editor.paint(0, [[0, 0, 0]], 7);
      answer('A', 0);
      return painted;
    })
    .then(() => {
      let saved = editor.sync();
      cache.readBlock(2, 0, 0, 0);
      respond({blocks: [update(0, 'B', 0), update(2, 'C', 3)]});
      return saved;
    })
    .then(() => {
      answer('B', 2);
      return wait();
    })
    .then(() => {
      assert.notOk(isCached(2), 'also after a save');

      // Painting on a block starts while it is loading and a save updates it.
      return editor.paint(0, [[0, 0, 0]], 8);
    })
    .then(() => {
      let saved = editor.sync();
      let painted = editor.paint(2, [[1, 0, 0]], 9);
      respond({blocks: [update(0, 'C', 0), update(2, 'D', 4)]});
      return wait()
        .then(() => { answer('C', 3); return wait(); })
        .then(() => {
          assert.strictEqual(requests.length, 1, 'the current version is loaded');
          answer('D', 4);
          return painted;
        })
        .then(wait)
        .then(() => {
          let entry = editor._edits.get('2/0/0/0');
          assert.strictEqual(entry.etag, 'D', 'the next save uses the current state');
          assert.deepEqual(Array.from(entry.data.slice(0, 3)), [4, 9, 4],
              'the stroke is applied to the current version');
          assert.strictEqual(entry.sending, entry.version, 'it is saved only then');
          respond({blocks: [update(2, 'E', 0)]});
          return saved;
        });
    })
    .then(() => editor.destroy())
    .then(done)
    .catch(error => {
      assert.ok(false, error.stack);
      done();
    });
});
