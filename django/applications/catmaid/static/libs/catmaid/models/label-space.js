(function(CATMAID) {

  'use strict';

  /**
   * Label spaces hold the labels of label volumes, e.g. painting layers of
   * the "label" volume type. All label volumes of a stack share the label
   * space of the stack, so that labels are unique across users. Labels are
   * class instances, their ID is the value painted into label volumes. Their
   * name is empty by default, see LabelSpace.labelTitle().
   *
   * Label spaces are objects with an "id" (null if the stack has none yet),
   * "name", "stack_id" and "labels". Labels have an "id", "name", "user_id",
   * "creation_time", "edition_time" and "label_space_id".
   */
  let LabelSpace = {};

  /**
   * Get the label space of a stack with its labels. With `create`, a label
   * space is created if the stack has none yet. Listeners of
   * EVENT_LABEL_SPACE_LOADED get the loaded label space too, e.g. to see
   * labels other users created in the meantime.
   */
  LabelSpace.get = function(projectId, stackId, create = false) {
    return CATMAID.fetch(`${projectId}/stacks/${stackId}/label-space`,
        create ? 'POST' : 'GET')
      .then(labelSpace => {
        LabelSpace.trigger(LabelSpace.EVENT_LABEL_SPACE_LOADED, labelSpace);
        return labelSpace;
      });
  };

  /**
   * Create a new label of the current user in the label space of a stack,
   * which is created if needed. With `maxValue` (e.g. the largest value a
   * label volume can store), nothing is created if the new label ID would be
   * larger.
   */
  LabelSpace.createLabel = function(projectId, stackId, {name, maxValue} = {}) {
    let params = {};
    if (name !== undefined) params.name = name;
    if (maxValue !== undefined) params.max_value = String(maxValue);
    return CATMAID.fetch(`${projectId}/stacks/${stackId}/label-space/labels`, 'POST', params)
      .then(label => {
        LabelSpace.trigger(LabelSpace.EVENT_LABEL_ADDED, label, stackId);
        return label;
      });
  };

  /**
   * Rename a label, the name can be empty.
   */
  LabelSpace.renameLabel = function(projectId, labelId, name) {
    return CATMAID.fetch(`${projectId}/volume-labels/${labelId}`, 'POST', {name: name})
      .then(label => {
        LabelSpace.trigger(LabelSpace.EVENT_LABEL_CHANGED, label);
        return label;
      });
  };

  /**
   * Remove a label from its label space. Label volumes keep the value.
   */
  LabelSpace.deleteLabel = function(projectId, labelId) {
    return CATMAID.fetch(`${projectId}/volume-labels/${labelId}`, 'DELETE')
      .then(result => {
        LabelSpace.trigger(LabelSpace.EVENT_LABEL_DELETED, result.id, result.label_space_id);
        return result;
      });
  };

  /**
   * How a label is shown: its name and ID or, without name, only its ID.
   */
  LabelSpace.labelTitle = function(label) {
    return label.name ? `${label.name} (${label.id})` : String(label.id);
  };

  // A label space was loaded, possibly created.
  LabelSpace.EVENT_LABEL_SPACE_LOADED = 'label_space_loaded';
  LabelSpace.EVENT_LABEL_ADDED = 'label_space_label_added';
  LabelSpace.EVENT_LABEL_CHANGED = 'label_space_label_changed';
  LabelSpace.EVENT_LABEL_DELETED = 'label_space_label_deleted';
  CATMAID.asEventSource(LabelSpace);

  CATMAID.LabelSpace = LabelSpace;

})(CATMAID);
