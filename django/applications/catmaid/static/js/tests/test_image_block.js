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
