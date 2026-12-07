QUnit.test('Selection table: iteration target', function(assert) {
  let target = CATMAID.SelectionTable.getIterationTarget;
  let skeletonIds = [11, 12, 13];

  assert.strictEqual(target(skeletonIds, null, 1), 11,
      "Without a start skeleton, next is the first skeleton");
  assert.strictEqual(target(skeletonIds, null, -1), 13,
      "Without a start skeleton, previous is the last skeleton");
  assert.strictEqual(target(skeletonIds, 42, 1), 11,
      "A start skeleton not in the list counts as no start skeleton");
  assert.strictEqual(target(skeletonIds, 11, 1), 12,
      "Next is the skeleton after the start skeleton");
  assert.strictEqual(target(skeletonIds, 13, -1), 12,
      "Previous is the skeleton before the start skeleton");
  assert.strictEqual(target(skeletonIds, '12', 1), 13,
      "Start skeleton IDs can be strings");
  assert.strictEqual(target(skeletonIds, 13, 1), null,
      "There is no next skeleton after the last one");
  assert.strictEqual(target(skeletonIds, 11, -1), null,
      "There is no previous skeleton before the first one");
  assert.strictEqual(target([], null, 1), null,
      "An empty list has no target");

  // A filtered list continues from the start skeleton if it is still shown
  assert.strictEqual(target([11, 13], 11, 1), 13,
      "Filtered out skeletons are skipped");
});
