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
});
