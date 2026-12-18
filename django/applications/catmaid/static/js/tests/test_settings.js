QUnit.test('Settings changes in the same tick', function(assert) {
  let done = assert.async();

  // A data store without back-end
  let store = new CATMAID.DataStore('settings-test');
  store.entries = new Map();
  store._store = () => Promise.resolve();

  let settings = new CATMAID.Settings('test', {
    version: 1,
    entries: {
      a: {default: 1},
      b: {default: 2},
      c: {default: 3},
    },
    migrations: {},
  }, false, store, false);

  let originalMsg = CATMAID.msg;
  CATMAID.msg = () => {};

  // No values are stored yet for this scope. Each change has to see the
  // values of the previous one.
  Promise.all([
      settings.set('a', 10, 'session'),
      settings.set('b', 20, 'session'),
      settings.set('c', 30, 'session'),
      settings.setOverridable('a', false, 'session'),
    ])
    .then(() => store.get('test'))
    .then(stored => {
      assert.deepEqual(stored.USER_PROJECT.entries, {
        a: {value: 10, overridable: false},
        b: {value: 20, overridable: true},
        c: {value: 30, overridable: true},
      }, 'all changes are stored');
      return settings.unset('b', 'session');
    })
    .then(() => store.get('test'))
    .then(stored => {
      assert.deepEqual(Object.keys(stored.USER_PROJECT.entries), ['a', 'c'],
          'unset removes only its entry');
    })
    .catch(error => assert.ok(false, 'no error: ' + error))
    .finally(() => {
      window.clearTimeout(settings._storeThrottleTimeout);
      settings.destroy();
      CATMAID.msg = originalMsg;
      done();
    });
});
