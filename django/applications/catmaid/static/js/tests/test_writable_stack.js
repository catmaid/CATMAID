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
