QUnit.test('Image block cache: missing blocks', function(assert) {
  let done = assert.async();

  // A source with one existing block at 0/0/0/0, all others are missing.
  let reads = [];
  let block = nj.zeros([2, 2, 1]);
  let source = {
    prefersCombinedRequests: () => false,
    readBlock: (zoomLevel, x, y, z) => {
      reads.push([zoomLevel, x, y, z].join('/'));
      let exists = zoomLevel === 0 && x === 0 && y === 0 && z === 0;
      return Promise.resolve(exists ? {block: block, etag: '"a"'} : {block: undefined, etag: undefined});
    },
  };
  let cache = new CATMAID.ImageBlock.Cache(source, 10);

  cache.readBlock(0, 0, 0, 0)
    .then(b => {
      assert.strictEqual(b, block, 'existing block is returned');
      return cache.readBlock(0, 1, 0, 0);
    })
    .then(b => {
      assert.strictEqual(b, undefined, 'missing block is undefined');
      assert.ok(cache.has(0, 1, 0, 0), 'missing block is cached');
      assert.strictEqual(cache.getStateID(0, 1, 0, 0), undefined, 'missing block has no state');
      return Promise.all([cache.readBlock(0, 0, 0, 0), cache.readBlock(0, 1, 0, 0)]);
    })
    .then(([existing, missing]) => {
      assert.strictEqual(existing, block, 'existing block from cache');
      assert.strictEqual(missing, undefined, 'missing block from cache');
      assert.deepEqual(reads, ['0/0/0/0', '0/1/0/0'], 'each block is read from the source only once');
    })
    .catch(error => assert.ok(false, 'no error: ' + error))
    .finally(done);
});

QUnit.test('Image block layer: blocks that change while a view loads', function(assert) {
  let done = assert.async();
  let wait = () => new Promise(resolve => window.setTimeout(resolve, 20));

  // Requests stay open until they are answered.
  let requests = new Map();
  let answer = (x, value) => {
    requests.get(x)({block: nj.zeros([2, 2, 1]).add(value), etag: `"${value}"`});
    requests.delete(x);
  };
  let cache = new CATMAID.ImageBlock.Cache({
    prefersCombinedRequests: () => false,
    readBlock: (zoomLevel, x) => new Promise(resolve => requests.set(x, resolve)),
  }, 10);

  // A layer with two blocks next to each other. Only the drawing is replaced.
  let layer = Object.create(CATMAID.PixiImageBlockLayer.prototype);
  let texture = () => ({value: null, baseTexture: {scaleMode: 0}});
  Object.assign(layer, {
    _blockCache: cache,
    tileSource: {prefersCombinedRequests: () => false},
    dimPerm: [0, 1, 2],
    recipDimPerm: [0, 1, 2],
    blockSizeZ: 1,
    tileWidth: 2,
    tileHeight: 2,
    visible: true,
    _anisotropy: {x: 1, y: 1},
    _tileOrigR: 0,
    _tileOrigC: 0,
    _pixiInterpolationMode: 0,
    _context: {renderer: {}},
    batchContainer: {position: {}, scale: {}},
    stackViewer: {z: 0, old_z: -1, s: 0, old_s: 0, viewWidth: 4, viewHeight: 2,
        scaledPositionInStack: () => ({xc: 0, yc: 0, z: 0, s: 0})},
    _tiles: [[0, 1].map(() => ({position: {}, scale: {}, texture: texture()}))],
    _tilesBuffer: [[0, 1].map(() => ({coord: false, loaded: false, texture: texture()}))],
    blocksDifferFromTiles: () => false,
    tilesForLocation: () => ({firstCol: 0, lastCol: 1, firstRow: 0, lastRow: 0,
        top: 0, left: 0, z: 0, zoom: 0, mag: 1, anisotropy: {x: 1, y: 1}}),
    _sliceToTexture: (slice, target) => { target.value = slice.get(0, 0); },
    _renderIfReady: () => {},
    _hidePreview: () => {},
    _queuePrefetch: () => {},
    _cancelPrefetch: () => {},
  });
  cache.on(CATMAID.ImageBlock.Cache.EVENT_BLOCK_CHANGED, layer._onBlockChanged, layer);
  let shown = () => layer._tiles[0].map(t => t.visible ? t.texture.value : null);

  layer.redraw();
  wait()
    .then(() => {
      answer(0, 1);
      return wait();
    })
    .then(() => {
      assert.deepEqual(shown(), [null, null], 'waits for all blocks of the view');
      cache.evict(0, 0, 0, 0);
      return wait();
    })
    .then(() => {
      assert.ok(requests.has(0), 'a changed block is loaded again before it is shown');
      if (requests.has(0)) answer(0, 2);
      answer(1, 5);
      return wait();
    })
    .then(() => {
      assert.deepEqual(shown(), [2, 5], 'the current blocks are shown');
      cache.evict(0, 1, 0, 0);
      return wait();
    })
    .then(() => {
      answer(1, 6);
      return wait();
    })
    .then(() => assert.deepEqual(shown(), [2, 6], 'shown blocks are updated as well'))
    .catch(error => assert.ok(false, error.stack))
    .finally(done);
});
