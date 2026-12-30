QUnit.module('Layout', function(hooks) {

  'use strict';

  const XY = CATMAID.Stack.ORIENTATION_XY;
  const XZ = CATMAID.Stack.ORIENTATION_XZ;
  const ZY = CATMAID.Stack.ORIENTATION_ZY;

  let warnings, originalWarn;

  hooks.beforeEach(function() {
    warnings = [];
    originalWarn = CATMAID.warn;
    CATMAID.warn = message => warnings.push(message);
  });

  hooks.afterEach(function() {
    CATMAID.warn = originalWarn;
  });

  QUnit.test('Default layout', function(assert) {
    let specs = CATMAID.Layout.Settings.schema.entries.default_layouts.default;
    assert.deepEqual(specs, ['h(v(XY, XZ), v(ZY, o(F1)))']);

    let root = new CATMAID.Layout(specs[0])._layout;
    assert.strictEqual(root.NodeType, CMWHSplitNode);
    assert.strictEqual(root.ratio, 0.5);
    assert.strictEqual(root.a.NodeType, CMWVSplitNode);
    assert.strictEqual(root.a.a, XY);
    assert.strictEqual(root.a.b, XZ);
    assert.strictEqual(root.b.NodeType, CMWVSplitNode);
    assert.strictEqual(root.b.a, ZY);
    assert.strictEqual(root.b.b.a, 'f1');
    assert.strictEqual(root.minStackViewers(), 3);
    assert.deepEqual(warnings, []);
  });

  QUnit.test('Single orientations', function(assert) {
    for (let [spec, orientation] of [['XY', XY], ['XZ', XZ], [' ZY ', ZY], ['w(XY)', XY]]) {
      let root = CATMAID.Layout.parse(spec);
      assert.strictEqual(root.NodeType, CMWWindow, spec);
      assert.strictEqual(root.a, orientation, spec);
    }
  });

  QUnit.test('Ratios and names of windows', function(assert) {
    let root = CATMAID.Layout.parse("h(XY, v('3d-viewer', \"selection-table\", 0.72),.4)");
    assert.strictEqual(root.ratio, 0.4);
    assert.strictEqual(root.b.a, '3d-viewer');
    assert.strictEqual(root.b.b, 'selection-table');
    assert.strictEqual(root.b.ratio, 0.72);

    // The 3D viewer has two short names
    assert.strictEqual(CATMAID.Layout.parse('h(XY, 3D)').b, '3d');
    assert.strictEqual(CATMAID.Layout.parse('h(XY,X3D)').b, '3d');
    assert.strictEqual(CATMAID.Layout.parse('h(3D, XY)').a, '3d');
  });

  QUnit.test('Tabs', function(assert) {
    let root = CATMAID.Layout.parse(
        't([XY, { type: "neuron-search", id: "a" }, h(XZ, ZY, 0.50)], -1)');
    assert.strictEqual(root.NodeType, CMWTabbedNode);
    assert.strictEqual(root.activeIndex, -1);
    assert.strictEqual(root.children.length, 3);
    assert.strictEqual(root.children[0], XY);
    assert.strictEqual(root.children[1].type, 'neuron-search');
    assert.deepEqual(root.children[1].meta, {type: 'neuron-search', id: 'a'});
    assert.strictEqual(root.children[2].NodeType, CMWHSplitNode);

    assert.strictEqual(CATMAID.Layout.parse('t([XY])').activeIndex, 0);
  });

  QUnit.test('Windows with skeletons, state and subscriptions', function(assert) {
    // This is how stored layouts and deep links look like. The state is JSON
    // with single quotes.
    let skeleton = JSON.stringify({id: 12, baseName: 'A "3D" <name> \\ \n µ', selected: true,
        opacity: 1e-7, color: null, position: [-1.5, 0]});
    let state = JSON.stringify({state: {a: [], b: {}, 'c-d': [1, 'x, y)'], e: false},
        widget: 'SelectionTable', env: {ignoreLocal: true}}).replace(/"/g, "'");
    let root = CATMAID.Layout.parse(
        `h({ type: "stackviewer", orientation: XY, id: "tracinglayer-1", ` +
        `subscriptions: [{ source: "selection-table-1", target: "tracinglayer-1" }], ` +
        `navigateWithProject: true }, { type: "selection-table", ` +
        `"skeletons": [${skeleton}], "state": ${state}, id: "selection-table-1" }, 0.61)`);

    assert.strictEqual(root.a, XY);
    assert.deepEqual(root.metaA, {
      type: 'stackviewer',
      orientation: XY,
      id: 'tracinglayer-1',
      subscriptions: [{source: 'selection-table-1', target: 'tracinglayer-1'}],
      navigateWithProject: true,
    });
    assert.strictEqual(root.b, 'selection-table');
    assert.deepEqual(root.metaB, {
      type: 'selection-table',
      skeletons: [JSON.parse(skeleton)],
      state: {state: {a: [], b: {}, 'c-d': [1, 'x, y)'], e: false},
          widget: 'SelectionTable', env: {ignoreLocal: true}},
      id: 'selection-table-1',
    });
    assert.strictEqual(root.ratio, 0.61);
  });

  QUnit.test('Named layouts', function(assert) {
    for (let spec of ['layout("My layout", h(XY, XZ))', "layout('My layout', 'h(XY, XZ)')"]) {
      let root = CATMAID.Layout.parse(spec);
      assert.strictEqual(root.NodeType, CMWHSplitNode, spec);
      assert.strictEqual(root.b, XZ, spec);
    }
  });

  QUnit.test('Invalid layouts', function(assert) {
    let invalid = [
      // Incomplete or malformed
      '', 'h(XY, XZ', 'h(XY XZ)', 'h(XY, XZ))', 'h(XY, XZ) XY', 'h(XY, "a)',
      'h(XY, { type "a" })', 'h(XY, { type: })', 'h(,)', 't(XY)', 't([XY, XZ)',
      'h(XY, XZ, 0.5.1)', 'h(XY, XZ, 3a)', 'xy', 'YX',
      // Values that aren't a layout
      '7', '"XY"', '[XY]', '{ type: "a" }', 'null',
      // Only layout functions and constants can be used, but no other code
      'x(XY)', 'h', 'h(XY, XZ).a', 'h(XY, XZ); XY', 'h(XY, XZ, 1 / 3)',
      'h(XY, a)', 'h(XY, `a`)', 'h(XY, "a" + "b")', 'h(XY, () => 1)',
      'h(XY, { type: "a", __proto__: { id: 1 } })', 'window', 'Math.max(1, 2)',
    ];
    for (let spec of invalid) {
      assert.throws(() => CATMAID.Layout.parse(spec), 'Invalid: ' + spec);
    }
    assert.throws(() => CATMAID.Layout.parse(undefined), 'Invalid: undefined');

    // The default layout is used instead of an invalid layout.
    let root = new CATMAID.Layout('h(XY, unknown)')._layout;
    assert.strictEqual(warnings.length, 1);
    assert.deepEqual(root.minStackViewers(), 3);
    assert.strictEqual(root.a.b, XZ);
  });

  /**
   * Create windows with mocked widgets and run a test function with them. The
   * mocked widgets are removed afterwards.
   *
   * @param {Object} widgets Maps widget keys to objects with an optional state
   *                         and a list of widget keys to subscribe to.
   */
  function withWidgets(widgets, test) {
    const stubs = [
      [CATMAID.WindowMaker, 'getWidgetKeyForWindow'],
      [CATMAID, 'getWidgetState'],
      [CATMAID.skeletonListSources, 'sources'],
      [window, 'project'],
    ].map(([object, field]) => [object, field, object[field]]);

    let windows = {};
    let sources = {};
    let infos = new Map();
    for (let key in widgets) {
      sources[key] = {
        state: widgets[key].state,
        subscriptions: [],
        getSourceSubscriptions: function() { return this.subscriptions; },
      };
      windows[key] = new CMWWindow(key);
      infos.set(windows[key], {key: key, widget: sources[key]});
    }
    for (let key in widgets) {
      sources[key].subscriptions = (widgets[key].subscribedTo || []).map(
          k => ({source: sources[k], target: sources[key]}));
    }

    try {
      CATMAID.WindowMaker.getWidgetKeyForWindow = w => infos.get(w);
      CATMAID.getWidgetState = w => w.state ? JSON.stringify(w.state) : false;
      CATMAID.skeletonListSources.sources = sources;
      window.project = {getStackViewers: () => []};
      test(windows);
    } finally {
      stubs.forEach(([object, field, value]) => { object[field] = value; });
    }
  }

  // Create new windows for a layout and return pairs of source and target for
  // all subscriptions.
  function restoreSubscriptions(layout, keys) {
    let windows = new Map(keys.map(k => [k, [k]]));
    // Only windows are needed, but no actual split or tab nodes
    let setNodeType = function(node) {
      if (!node || !node.makeNode) return;
      node.NodeType = function() {};
      [node.a, node.b].concat(node.children || []).forEach(setNodeType);
    };
    setNodeType(layout);
    layout.makeNode(windows);
    let info = layout.getSubscriptions({idIndex: new Map(), subscriptions: []});
    return info.subscriptions.map(s => [info.idIndex.get(s.source), s.target]);
  }

  QUnit.test('Store and restore several subscriptions', function(assert) {
    const widgets = {
      'selection-table': {},
      'neuron-search': {},
      '3d-viewer': {subscribedTo: ['selection-table', 'neuron-search']},
    };
    const expected = [['selection-table', '3d-viewer'], ['neuron-search', '3d-viewer']];
    const keys = Object.keys(widgets);

    withWidgets(widgets, windows => {
      let [table, search, viewer] = keys.map(k => windows[k]);

      let split = new CMWHSplitNode(table, new CMWVSplitNode(search, viewer));
      let spec = CATMAID.Layout.makeLayoutSpecForWindow({child: split});
      let layout = CATMAID.Layout.parse(spec);
      assert.strictEqual(layout.b.metaB.subscriptions.length, 2, spec);
      assert.deepEqual(restoreSubscriptions(layout, keys), expected);
    });

    withWidgets(widgets, windows => {
      let tabs = new CMWTabbedNode(keys.map(k => windows[k]));
      let spec = CATMAID.Layout.makeLayoutSpecForWindow({child: tabs});
      let layout = CATMAID.Layout.parse(spec);
      assert.deepEqual(restoreSubscriptions(layout, keys), expected);
    });

    // A single window
    let layout = CATMAID.Layout.parse('w({ type: "3d-viewer", id: "a", ' +
        'subscriptions: [{ source: "a" }, { source: "a" }] })');
    assert.deepEqual(restoreSubscriptions(layout, keys),
        [['3d-viewer', '3d-viewer'], ['3d-viewer', '3d-viewer']]);
  });

  QUnit.test('Restore several subscriptions of a stack viewer', function(assert) {
    withWidgets({'selection-table': {}, 'neuron-search': {}}, windows => {
      let added = [];
      let stackWindow = new CMWWindow('XY');
      let stackViewer = {
        getWindow: () => stackWindow,
        addDefaultSubscription: (source, target) => added.push([source, target]),
      };
      window.project = {getStackViewers: () => [stackViewer]};
      let widgetOf = w => CATMAID.WindowMaker.getWidgetKeyForWindow(w).widget;

      let rootWindow = CATMAID.rootWindow;
      CATMAID.rootWindow = {replaceChild: () => {}};
      try {
        let layout = new CATMAID.Layout('h({ type: "stackviewer", orientation: XY, ' +
            'subscriptions: [{ source: "a", target: "tracinglayer-1" }, ' +
            '{ source: "b", target: "tracinglayer-1" }] }, ' +
            'v({ type: "selection-table", id: "a" }, { type: "neuron-search", id: "b" }))');
        layout.run([stackViewer], {}, {
          regularWindowsToCreate: 0,
          windows: new Map([
            [XY, [stackWindow]],
            ['selection-table', [windows['selection-table']]],
            ['neuron-search', [windows['neuron-search']]],
          ]),
        });
      } finally {
        CATMAID.rootWindow = rootWindow;
      }

      assert.strictEqual(added.length, 2);
      assert.strictEqual(added[0][0], widgetOf(windows['selection-table']));
      assert.strictEqual(added[1][0], widgetOf(windows['neuron-search']));
      assert.strictEqual(added[1][1], 'tracinglayer-1');
    });
  });

  QUnit.test('Store and restore quotes and parentheses', function(assert) {
    const state = {
      name: `Neuron's "best" name (part 1`,
      "key's": ['\\', "\\'", '\\"', "'", '"', '', 'a\nb', ')', ',', 'µ'],
      value: 1.5,
      nothing: null,
    };
    withWidgets({
      'selection-table': {state: state},
      'neuron-search': {},
    }, windows => {
      let split = new CMWHSplitNode(windows['selection-table'], windows['neuron-search']);
      let spec = CATMAID.Layout.makeLayoutSpecForWindow({child: split});
      assert.deepEqual(CATMAID.Layout.parse(spec).metaA.state, state, spec);

      // User layouts are stored with a name and can be edited as list
      const name = `Albert's "main" layout (new)`;
      let originalSet = CATMAID.Layout.Settings.set;
      let userLayouts;
      CATMAID.Layout.Settings.set = (key, value) => {
        userLayouts = value;
        return Promise.resolve();
      };
      try {
        CATMAID.Layout.addUserLayout(name, {child: split});
      } finally {
        CATMAID.Layout.Settings.set = originalSet;
      }
      let userLayout = userLayouts[userLayouts.length - 1];
      let list = [userLayout, 'layout("Second", h(XY, XZ))', userLayout];
      assert.deepEqual(CATMAID.Layout.parseLayoutSpecList(list.join(',\n')), list);

      let info = CATMAID.Layout.parseAliasedLayout(userLayout);
      assert.strictEqual(info.name, name);
      assert.strictEqual(info.spec, spec);
    });
  });

  QUnit.test('Lists of layouts', function(assert) {
    let parseList = CATMAID.Layout.parseLayoutSpecList;
    assert.deepEqual(parseList('h(v(XY, XZ), v(ZY, o(F1)))'), ['h(v(XY, XZ), v(ZY, o(F1)))']);
    assert.deepEqual(parseList('h(XY, XZ), XY,v(XY, ZY, 0.3)'),
        ['h(XY, XZ)', 'XY', 'v(XY, ZY, 0.3)']);
    assert.deepEqual(parseList(''), []);
    assert.deepEqual(parseList('XY, '), ['XY']);
    assert.deepEqual(parseList(`XY, 'a, b'`), ['XY', `'a, b'`]);
    // Strings with quotes that aren't escaped don't affect other layouts
    assert.deepEqual(parseList(`layout('A', w({ a: 'b's' })), layout('B', XY)`),
        [`layout('A', w({ a: 'b's' }))`, `layout('B', XY)`]);
    // Text that can't be split is kept
    assert.deepEqual(parseList('h(XY, XZ'), ['h(XY, XZ']);

    let info = CATMAID.Layout.parseAliasedLayout("layout('My layout', h(XY, X3D, 0.3))");
    assert.deepEqual(info, {name: 'My layout', spec: 'h(XY, X3D, 0.3)'});
  });
});
