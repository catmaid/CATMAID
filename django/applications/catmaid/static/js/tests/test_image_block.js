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
  let cache = new CATMAID.ImageBlock.Cache(source, 1e6);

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
    dataType: () => 'float64',
    blockSize: () => [2, 2, 1],
  }, 1e6);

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

QUnit.test('LRU cache: usage order and lifetime', function(assert) {
  let keys = cache => {
    let list = [];
    cache.forEachEntry(e => list.push(e.key));
    return list.join('');
  };

  let cache = new CATMAID.LRUCache(3);
  for (let key of ['a', 'b', 'c']) cache.set(key, key);
  assert.strictEqual(keys(cache), 'cba', 'entries are listed from the most recently used one');
  assert.strictEqual(cache.get('a'), 'a', 'a cached value is returned');
  assert.strictEqual(keys(cache), 'acb', 'reading an entry marks it as used');
  assert.ok(cache.has('b'), 'an entry is found');
  assert.strictEqual(keys(cache), 'acb', 'testing for an entry does not mark it as used');
  cache.set('d', 'd');
  assert.strictEqual(keys(cache), 'dac', 'the least recently used entry is evicted');
  cache.set('c', 'e');
  assert.strictEqual(keys(cache), 'cda', 'replacing an entry marks it as used');
  assert.strictEqual(cache.get('c'), 'e', 'a replaced value is returned');
  cache.set('u', undefined);
  assert.ok(cache.has('u'), 'undefined can be cached');

  let originalNow = Date.now;
  try {
    let now = 1000;
    Date.now = () => now;
    let evicted = [];
    let limited = new CATMAID.LRUCache(3, 100);
    limited.on(CATMAID.LRUCache.EVENT_EVICTED, key => evicted.push(key));
    limited.set('a', 'a');
    now += 100;
    assert.strictEqual(limited.get('a'), 'a', 'an entry is valid until the end of its lifetime');
    now += 1;
    assert.notOk(limited.has('a'), 'an expired entry is not found');
    assert.strictEqual(limited.get('a'), undefined, 'an expired value is not returned');
    assert.deepEqual(evicted, ['a'], 'an expired entry is evicted');
  } finally {
    Date.now = originalNow;
  }
});

QUnit.test('LRU cache: protected entries', function(assert) {
  let cache = new CATMAID.LRUCache(3);
  let evicted = [];
  cache.on(CATMAID.LRUCache.EVENT_EVICTED, key => evicted.push(key));
  let keys = () => {
    let list = [];
    cache.forEachEntry(e => list.push(e.key));
    return list.sort().join('');
  };

  let isProtected = new Set(['a', 'b']);
  cache.isProtected = key => isProtected.has(key);
  for (let key of ['a', 'b', 'c', 'd', 'e']) cache.set(key, key);
  assert.strictEqual(keys(), 'abe', 'the oldest entries that are not protected are evicted');
  assert.deepEqual(evicted, ['c', 'd'], 'evictions are announced');

  ['a', 'b', 'e', 'f'].forEach(key => isProtected.add(key));
  cache.set('f', 'f');
  assert.strictEqual(keys(), 'abef', 'protected entries can exceed the capacity');

  isProtected.clear();
  cache.removeExcessItems();
  assert.strictEqual(keys(), 'bef', 'entries are evicted once they are not protected anymore');

  cache.isProtected = () => true;
  cache.evictAll();
  assert.strictEqual(keys(), '', 'evictAll() removes protected entries as well');
});

QUnit.test('LRU cache: entries of different size', function(assert) {
  let cache = new CATMAID.LRUCache(10);
  cache.entrySize = value => value;
  let keys = () => {
    let list = [];
    cache.forEachEntry(e => list.push(e.key));
    return list.sort().join('');
  };

  cache.set('a', 4);
  cache.set('b', 3);
  cache.set('c', 3);
  assert.strictEqual(keys(), 'abc', 'entries can use the whole capacity');
  assert.strictEqual(cache.size, 10, 'the sizes are added up');
  assert.strictEqual(cache.sizeOf('a'), 4, 'the size of an entry is available');
  assert.strictEqual(cache.sizeOf('x'), undefined, 'there is no size without entry');
  cache.set('d', 5);
  assert.strictEqual(keys(), 'cd', 'as many entries as needed are evicted');
  assert.strictEqual(cache.size, 8, 'evicted entries are subtracted');
  cache.set('c', 1);
  assert.strictEqual(cache.size, 6, 'a replaced entry is only counted once');
  cache.delete('c');
  cache.delete('x');
  assert.strictEqual(cache.size, 5, 'deleted entries are subtracted');
  cache.evictAll();
  assert.strictEqual(cache.size, 0, 'an empty cache has no size');

  let originalNow = Date.now;
  try {
    let now = 1000;
    Date.now = () => now;
    let limited = new CATMAID.LRUCache(10, 100);
    limited.entrySize = value => value;
    limited.set('a', 4);
    now += 101;
    limited.get('a');
    assert.strictEqual(limited.size, 0, 'expired entries are subtracted');
  } finally {
    Date.now = originalNow;
  }
});

// A source of blocks that need 2000 bytes in the cache each
let makeBlockSource = (reads, exists = () => true) => ({
  prefersCombinedRequests: () => false,
  dataType: () => 'uint8',
  blockSize: () => [976, 1, 1],
  readBlock: (...coord) => {
    reads.push(coord.slice(0, 4).join('/'));
    let block = exists(...coord) ? nj.zeros([976, 1, 1], 'uint8') : undefined;
    return Promise.resolve({block, etag: undefined});
  },
});

QUnit.test('Image block cache: shown blocks stay cached', function(assert) {
  let done = assert.async();
  let reads = [];
  let cache = new CATMAID.ImageBlock.Cache(makeBlockSource(reads), 20000);
  let row = (n, z) => Array.from({length: n}, (_, x) => [0, x, 0, z]);
  let read = coords => Promise.all(coords.map(c => cache.readBlock(...c)));
  let nCached = coords => coords.filter(c => cache.has(...c)).length;
  let layerA = {}, layerB = {};

  let nFitting = () => cache.selectFitting(row(50, 1)).length;

  read(row(30, 0))
    .then(() => {
      assert.strictEqual(nCached(row(30, 0)), 10, 'as many blocks are cached as fit');
      return read(row(4, 0));
    })
    .then(() => {
      cache.setShownBlocks(layerA, row(4, 0));
      assert.strictEqual(nFitting(), 6, 'few shown blocks: regular capacity');
      cache.setShownBlocks(layerA, row(30, 0));
      return read(row(30, 0));
    })
    .then(() => {
      assert.strictEqual(nFitting(), 10, 'the additional room is limited to the regular capacity');
    })
    .then(() => read(row(50, 1)))
    .then(() => {
      assert.strictEqual(nCached(row(30, 0)), 30, 'other blocks do not replace shown blocks');
      assert.strictEqual(nCached(row(50, 1)), 10, 'other blocks replace each other');
      reads = [];
      return read(row(30, 0));
    })
    .then(() => {
      assert.deepEqual(reads, [], 'shown blocks are not requested again');

      cache.setShownBlocks(layerB, row(5, 2));
      cache.setShownBlocks(layerA, []);
      return read(row(5, 2)).then(() => read(row(50, 1)));
    })
    .then(() => {
      assert.strictEqual(nCached(row(30, 0)), 0, 'blocks can be evicted once they are not shown');
      assert.strictEqual(nCached(row(5, 2)), 5, 'blocks of other layers are kept');
      assert.strictEqual(cache.cachedBlockKeys().size, 10, 'the cache has its regular size again');
    })
    .catch(error => assert.ok(false, error.stack))
    .finally(done);
});

QUnit.test('Image block cache: memory of missing blocks', function(assert) {
  let done = assert.async();
  let reads = [];
  // Like in painting layers, most blocks are missing.
  let cache = new CATMAID.ImageBlock.Cache(Object.assign(
      makeBlockSource(reads, (zoomLevel, x) => x === 0), {
        blockSize: () => [128, 128, 128],
        dataType: () => 'uint32',
      }), 100 * 1024 * 1024);
  let row = (n, z) => Array.from({length: n}, (_, x) => [0, x, 0, z]);

  assert.strictEqual(cache.selectFitting(row(100, 0)).length, 12,
      'unknown blocks are expected to be complete');
  Promise.all(row(100, 0).map(c => cache.readBlock(...c)))
    .then(() => {
      assert.strictEqual(cache.cachedBlockKeys().size, 100, 'missing blocks need little memory');
      assert.strictEqual(cache.selectFitting(row(100, 0)).length, 100, 'known sizes are used');
      assert.strictEqual(cache.selectFitting(row(100, 0).concat(row(100, 1))).length, 112,
          'known and unknown blocks can be combined');
      cache.setShownBlocks({}, row(100, 0));
      assert.strictEqual(cache.selectFitting(row(100, 0).concat(row(100, 1))).length, 112,
          'shown blocks are not counted twice');
      let first = [0, 0, 0, 1];
      assert.strictEqual(cache.selectFitting(Array(50).fill(first)).length, 50,
          'repeated blocks are only counted once');
    })
    .catch(error => assert.ok(false, error.stack))
    .finally(done);
});

QUnit.test('Image block layer: prefetching keeps shown blocks', function(assert) {
  let done = assert.async();
  let reads = [];
  let cache = new CATMAID.ImageBlock.Cache(makeBlockSource(reads), 20000);

  // An XZ view of 8 blocks: the y axis of the view is the z axis of the data.
  let layer = Object.create(CATMAID.PixiImageBlockLayer.prototype);
  let texture = () => ({baseTexture: {scaleMode: 0}});
  let columns = [0, 1, 2, 3, 4, 5, 6, 7];
  let z = 0;
  Object.assign(layer, {
    _blockCache: cache,
    tileSource: {prefersCombinedRequests: () => false},
    stack: {},
    dimPerm: [0, 2, 1],
    recipDimPerm: [0, 2, 1],
    blockSizeZ: 64,
    tileWidth: 2,
    tileHeight: 2,
    visible: true,
    _anisotropy: {x: 1, y: 1},
    _tileOrigR: 0,
    _tileOrigC: 0,
    _pixiInterpolationMode: 0,
    _context: {renderer: {}},
    batchContainer: {position: {}, scale: {}},
    stackViewer: {z: 0, old_z: -1, s: 0, old_s: 0, viewWidth: 16, viewHeight: 2,
        getId: () => 1, scaledPositionInStack: () => ({xc: 0, yc: 0, z, s: 0})},
    _tiles: [columns.map(() => ({position: {}, scale: {}, coord: null, texture: texture()}))],
    _tilesBuffer: [columns.map(() => ({coord: false, loaded: false, texture: texture()}))],
    blocksDifferFromTiles: () => false,
    tilesForLocation: () => ({firstCol: 0, lastCol: 7, firstRow: 3, lastRow: 3,
        top: 0, left: 0, z, zoom: 0, mag: 1, anisotropy: {x: 1, y: 1}}),
    _sliceBlock: () => null,
    _sliceToTexture: () => {},
    _renderIfReady: () => {},
    _hidePreview: () => {},
    // Far more blocks than the cache has room for
    prefetchOrder: ['many'].map(() => ({
      coordinatesFor: () => Array.from({length: 60}, (_, x) => [0, x, 1, 3]),
    })),
    prefetchDelay: 0,
  });
  layer.prefetch = new Set(layer.prefetchOrder);
  let wait = () => new Promise(resolve => window.setTimeout(resolve, 50));
  let shownKeys = columns.map(x => `0/${x}/0/3`);

  layer.redraw();
  wait()
    .then(() => {
      assert.deepEqual(reads.slice(0, 8).sort(), shownKeys, 'the view is loaded');
      assert.strictEqual(reads.length, 16, 'only as many blocks as there is room for are prefetched');
      assert.ok(shownKeys.every(k => cache.has(...k.split('/'))), 'shown blocks are still cached');
      reads = [];
      z = 1;
      layer.redraw();
      return wait();
    })
    .then(() => {
      assert.deepEqual(reads, [], 'the next section of the same blocks needs no requests');
      assert.ok(layer._tiles[0].every(t => t.coord[4] === 1), 'the next section is shown');
    })
    .catch(error => assert.ok(false, error.stack))
    .finally(() => {
      window.clearTimeout(layer._prefetchTimeout);
      window.clearTimeout(layer._swapBuffersTimeout);
      done();
    });
});

QUnit.test('Image block cache: size from settings', function(assert) {
  let originalSettings = CATMAID.StackLayer.Settings;
  let settings = {image_block_cache_memory: 20};
  let source = makeBlockSource([]);
  const MB = 1024 * 1024;
  // Together with its entry, a block needs exactly one MB.
  let block = nj.zeros([MB - CATMAID.ImageBlock.Cache.ENTRY_SIZE, 1, 1], 'uint8');
  let fill = cache => {
    for (let x = 0; x < 50; ++x) cache.setBlock(0, x, 0, 0, block, {pin: false});
    return cache.cachedBlockKeys().size;
  };

  try {
    CATMAID.StackLayer.Settings = {session: settings};
    let manager = new CATMAID.ImageBlock.CacheManager();
    let cache = manager.get(Object.assign({id: 1}, source));
    let fixed = manager.get(Object.assign({id: 2}, source), 5 * MB);
    assert.strictEqual(fill(cache), 20, 'the setting is the default size');
    assert.strictEqual(fill(fixed), 5, 'an explicit size has precedence');

    settings.image_block_cache_memory = 8;
    manager.updateCapacities();
    assert.strictEqual(cache.cachedBlockKeys().size, 8, 'existing caches shrink');
    assert.strictEqual(fixed.cachedBlockKeys().size, 5, 'an explicit size is kept');

    settings.image_block_cache_memory = 30;
    cache.setShownBlocks({}, [[0, 0, 0, 0]]);
    assert.strictEqual(fill(cache), 30, 'a new size is used once a layer is drawn');

    for (let invalid of [0, -5, null, undefined, 'abc', Infinity]) {
      settings.image_block_cache_memory = invalid;
      assert.strictEqual(CATMAID.ImageBlock.Cache.defaultCapacity(), 512 * MB,
          `invalid setting ${invalid}: default size`);
    }
    CATMAID.StackLayer.Settings = {};
    assert.strictEqual(CATMAID.ImageBlock.Cache.defaultCapacity(), 512 * MB,
        'default size before the settings are loaded');
  } finally {
    CATMAID.StackLayer.Settings = originalSettings;
  }
});
