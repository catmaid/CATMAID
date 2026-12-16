(function(CATMAID) {

  "use strict";

  /**
   * Ask the user for confirmation before attempting to remove a set of
   * annotations from a set of target objects. An error handler is attached to
   * the returned promise.
   */
  CATMAID.confirmAndRemoveAnnotations = function(projectId, targetIds, annotationIds,
      noCommand) {
    var annotations = annotationIds.map(function(annotationId) {
      return CATMAID.annotations.getName(annotationId);
    });

    if (!confirm('Are you sure you want to remove annotations "' +
          annotations.join(', ') + '"?')) {
      return;
    }

    var remove = noCommand ?
        CATMAID.Annotations.remove(projectId, targetIds, annotationIds) :
        CATMAID.commands.execute(new CATMAID.RemoveAnnotationsCommand(
              projectId, targetIds, annotationIds));

    return remove
        .then(function(data) {
          var msg = (data.deleted_links.length > 0) ?
            "Removed " + data.deleted_links.length + " annotation(s)." :
            "Could not delete any annotation";
          CATMAID.info(msg);
          return data;
        }).catch(CATMAID.handleError);
  };

  /**
   * The number of recently used annotations offered as quick annotations in
   * the annotation dialog.
   */
  const N_QUICK_ANNOTATIONS = 4;

  /**
   * Record the passed in annotation names as recently used. Recent annotations
   * are kept in fixed slots so that their order in the annotation dialog
   * doesn't change: a name that is already known keeps its slot, a new name
   * takes a free slot or replaces the least recently used one in place.
   */
  function updateRecentAnnotations(names) {
    let lastUsed = Date.now();
    let slots = CATMAID.Client.Settings.session.recent_annotations
        .slice(0, N_QUICK_ANNOTATIONS).map(s => Object.assign({}, s));
    for (let name of names) {
      // Later names of a single request count as more recent.
      ++lastUsed;
      let slot = slots.find(s => s.name === name);
      if (slot) {
        slot.lastUsed = lastUsed;
      } else if (slots.length < N_QUICK_ANNOTATIONS) {
        slots.push({name: name, lastUsed: lastUsed});
      } else {
        let oldest = slots.reduce((o, s) => s.lastUsed < o.lastUsed ? s : o);
        oldest.name = name;
        oldest.lastUsed = lastUsed;
      }
    }
    return CATMAID.Client.Settings.set('recent_annotations', slots, 'session');
  }

  function splitAnnotations(annotation) {
    if (!annotation) {
      throw new CATMAID.ValueError("No annotation provided");
    }
    annotation = annotation.trim();
    if (0 === annotation.length) {
      throw new CATMAID.ValueError("No annotation provided");
    }
    let uniqueDelimiter = '|';
    while (annotation.indexOf(uniqueDelimiter) > -1) {
      uniqueDelimiter += '|';
    }
    return annotation.replaceAll('\\,', uniqueDelimiter)
        .split(',').map(a => a.trim().replaceAll(uniqueDelimiter, ','))
        .filter(a => a.length > 0);
  }

  /**
   * Show an annotation dialog which allows to specify multiple new annotations
   * and meta annotations.
   */
  CATMAID.promptForAnnotations = function(projectId, entityIds, skeletonIds) {
    var dialog = new CATMAID.OptionsDialog("Add new annotations");
    var annotationList = dialog.appendMessage("Current annotations: ");
    annotationList.classList.add('annotation-container');
    var showNoAnnotations = function() {
      var msg = document.createElement('em');
      msg.appendChild(document.createTextNode('(none)'));
      annotationList.appendChild(msg);
    };

    // Annotations are removed from the passed in entities and the neurons of
    // the passed in skeletons. The neuron IDs are only looked up when needed.
    var targetIds;
    var getTargetIds = function() {
      if (!targetIds) {
        var neuronIds = (skeletonIds && skeletonIds.length > 0) ?
            CATMAID.Neurons.idsFromSkeletons(projectId, skeletonIds)
              .then(models => Object.values(models)) :
            Promise.resolve([]);
        targetIds = neuronIds.then(nids =>
            Array.from(new Set((entityIds || []).concat(nids))));
      }
      return targetIds;
    };
    var removeAnnotation = function(annotationId, li) {
      getTargetIds()
        .then(targets => CATMAID.confirmAndRemoveAnnotations(projectId,
            targets, [annotationId]))
        .then(data => {
          // Nothing happened if the user canceled or the removal failed.
          if (!data || data.deleted_links.length === 0) {
            return;
          }
          var ul = li.parentNode;
          ul.removeChild(li);
          if (ul.childElementCount === 0) {
            annotationList.removeChild(ul);
            showNoAnnotations();
          }
        })
        .catch(CATMAID.handleError);
    };

    CATMAID.Annotations.forAny(projectId, entityIds, skeletonIds, true)
      .then(function(annotations) {
        if (annotations && annotations.length > 0) {
          // Annotations are already sorted
          var ul = annotations.reduce(function(o, a) {
            var li = document.createElement('li');
            li.setAttribute('title', 'Annotation ID: ' + a.id);
            li.setAttribute('class', 'show_annotation');
            li.setAttribute('data-annotation-id', a.id);
            li.appendChild(document.createTextNode(a.name));
            var removeButton = document.createElement('div');
            removeButton.setAttribute('title', 'Remove annotation');
            removeButton.setAttribute('class', 'remove_annotation');
            removeButton.addEventListener('click', function() {
              removeAnnotation(a.id, li);
            });
            li.appendChild(removeButton);
            o.appendChild(li);
            return o;
          }, document.createElement('ul'));
          ul.setAttribute('class', 'resultTags');
          annotationList.appendChild(ul);
        } else {
          showNoAnnotations();
        }
      })
      .catch(CATMAID.handleError);

    // Add annotation input field supporting auto-completion
    var annotation_input = dialog.appendField('New annotation(s): ', 'new-annotation',
        '', true);
    annotation_input.setAttribute('title', 'Separate annotations by comma. Use \\, (backslash-comma) for literal commas. Meta-annotations are applied to all specified annotations.');

    let annPreviewText = document.createElement('ul');
    annPreviewText.classList.add('resultTags');
    annPreviewText.style.marginLeft = '9.2em';
    dialog.appendChild(annPreviewText);

    // Offer recently used annotations as quick annotations, which are applied
    // right away. Alt + slot number does the same.
    var recentAnnotations = CATMAID.Client.Settings.session.recent_annotations
        .slice(0, N_QUICK_ANNOTATIONS);
    var quickAnnotationItems = recentAnnotations.map(function(slot, i) {
      var li = document.createElement('li');
      li.setAttribute('title', 'Add annotation "' + slot.name +
          '" (Alt + ' + (i + 1) + ')');
      li.appendChild(document.createTextNode((i + 1) + ': ' + slot.name));
      return li;
    });
    if (quickAnnotationItems.length > 0) {
      // Align the list with the annotation input field, like the preview.
      let quickAnnotationLabel = document.createElement('span');
      quickAnnotationLabel.appendChild(document.createTextNode('Quick annotation: '));
      quickAnnotationLabel.style.flex = '0 0 9.2em';
      let quickAnnotations = document.createElement('ul');
      quickAnnotations.classList.add('resultTags');
      quickAnnotations.style.margin = '0';
      quickAnnotationItems.forEach(li => quickAnnotations.appendChild(li));
      let quickAnnotationRow = dialog.appendChild(quickAnnotationLabel);
      quickAnnotationRow.appendChild(quickAnnotations);
      quickAnnotationRow.style.display = 'flex';
      quickAnnotationRow.style.alignItems = 'baseline';
    }

    var helpMsg = dialog.appendMessage("Every occurrence of " +
        "'{nX}' with X being a number is replaced by a number that is " +
        "automatically incremented (starting from X) for each annotated " +
        "object. Multiple annotations can be separated by a comma. To " +
        "include a literal comma, write backslash-comma (\\,).");
    helpMsg.classList.add('help');

    let targetList = dialog.appendMessage("Target neuron(s): ");
    targetList.style.display = 'none';
    targetList.classList.add('annotation-target-container');

    // Get names of all skeletons and show them in dialog.
    CATMAID.Neurons.getAllSkeletons(projectId, entityIds)
      .then(skeletonInfo => {
        let mappedSkeletonIds = Object.values(skeletonInfo).reduce((o, skids) => {
          o.addAll(skids);
          return o;
        }, new Set());
        let allSkeletonIds = Array.from(new Set(skeletonIds || []).union(mappedSkeletonIds));
        if (allSkeletonIds.length === 0) {
          return;
        }
        // The name service only knows names of registered skeletons. The
        // dialog needs them only once, so it unregisters right away.
        let nns = CATMAID.NeuronNameService.getInstance();
        return nns.registerAllFromList(dialog, allSkeletonIds)
          .then(() => {
            let ul = allSkeletonIds.reduce((o, skid) => {
              let li = document.createElement('li');
              li.appendChild(document.createTextNode(nns.getName(skid, String(skid))));
              o.appendChild(li);
              return o;
            }, document.createElement('ul'));
            ul.classList.add('resultTags');
            targetList.appendChild(ul);
            targetList.style.display = '';
          })
          .finally(() => nns.unregister(dialog));
      })
      .catch(CATMAID.handleError);

    // Add button to toggle display of meta annotation input field
    var $meta_toggle = $(dialog.appendMessage(
        "Click here to also add a meta annotation"));
    dialog.meta_annotation_inputs = [];
    // Have a method to create new meta annotation fields
    var add_meta_annotation_fields = function(continuation) {
      // Add meta annotation input field with autocompletion
      var meta_annotation_input = dialog.appendField('Meta annotation: ',
          'new-meta-annotation' + dialog.meta_annotation_inputs.length, '', true);
      CATMAID.annotations.add_autocomplete_to_input(meta_annotation_input);
      // Add text to append new field
      var $new_meta_field = $(dialog.appendMessage(
          "Click to add another meta annotation to basic annotation"));
      $new_meta_field.click(add_meta_annotation_fields.bind(this,
          $new_meta_field.hide.bind($new_meta_field)));
      // Increase meta annotation counter in dialog
      dialog.meta_annotation_inputs.push(meta_annotation_input);
      // Call continuation
      continuation();
    };
    // Add toggle functionality to text and hide meta input box
    $meta_toggle.click(add_meta_annotation_fields.bind(this,
        $meta_toggle.hide.bind($meta_toggle)));

    // Get meta annotation, if any
    var getMetaAnnotations = function() {
      return dialog.meta_annotation_inputs.reduce(function(o, e) {
        var ma = e.value.trim();
        if (ma.length > 0) {
          o.push(ma);
        }
        return o;
      }, []);
    };

    return new Promise(function(resolve, reject) {
      dialog.onOK = function() {
        let all_annotations = splitAnnotations(annotation_input.value);

        resolve({
          annotations: all_annotations,
          metaAnnotations: getMetaAnnotations()
        });
      };

      var applyQuickAnnotation = function(name) {
        resolve({
          annotations: [name],
          metaAnnotations: getMetaAnnotations()
        });
        dialog.close();
      };
      quickAnnotationItems.forEach(function(li, i) {
        li.addEventListener('click', function() {
          applyQuickAnnotation(recentAnnotations[i].name);
        });
      });

      dialog.show(500, 'auto', true);

      // Allow content to overflow the dialog borders. This is needed for
      // displaying all annotation autocompletion options.
      dialog.dialog.parentNode.style.overflow = 'visible';

      // Alt + slot number applies a quick annotation. The key code is used to
      // be independent of the keyboard layout.
      dialog.dialog.parentNode.addEventListener('keydown', function(e) {
        if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) {
          return;
        }
        var match = /^Digit([1-9])$/.exec(e.code);
        var slot = match ? recentAnnotations[parseInt(match[1], 10) - 1] : undefined;
        if (!slot) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        applyQuickAnnotation(slot.name);
      });
      // Auto-completion has to be added after the dialog has been created to ensure
      // the auto completion controls com after the dialog in the DOM (to display
      // them above the dialog).
      CATMAID.annotations.add_autocomplete_to_input(annotation_input, true, () => {
        CATMAID.DOM.removeAllChildren(annPreviewText);
        try {
          for (let a of splitAnnotations(annotation_input.value)) {
            let s = annPreviewText.appendChild(document.createElement('li'));
            s.appendChild(document.createTextNode(a));
          }
        } catch (e){
          // No UI Preview
        }
      });
    });
  };

  CATMAID.annotate_neurons_of_skeletons = function(
      skeleton_ids, callback) {

    CATMAID.annotate(null, skeleton_ids, callback);
  };

  CATMAID.annotate_entities = function(entity_ids,
      callback) {

    CATMAID.annotate(entity_ids, null, callback);
  };

  /**
   * Prompt user for annotations to annotate either target objects directly and/or
   * to annotate the neurons of a set of skeletons.
   */
  CATMAID.annotate = function(entity_ids, skeleton_ids, callback, noCommand) {

    // Complain if the user has no annotation permissions for the current project
    if (!CATMAID.mayEdit()) {
      CATMAID.error("You don't have permission to add annotations");
      return;
    }

    // Complain if there is no target
    var has_target = (entity_ids && entity_ids.length > 0) ||
        (skeleton_ids && skeleton_ids.length > 0);
    if (!has_target) {
      CATMAID.error("Please select at least one annotation, neuron or skeleton!");
      return;
    }

    // Get annotation terms
    return CATMAID.promptForAnnotations(project.id, entity_ids, skeleton_ids)
      .then(function(annotationSelection) {
        var annotations = annotationSelection.annotations;
        var meta_annotations = annotationSelection.metaAnnotations;

        if (!annotations) return;
        // Build request data structure
        var data = {
          annotations: annotations,
        };
        if (meta_annotations) {
          data.meta_annotations = meta_annotations;
        }
        if (entity_ids) {
            data.entity_ids = entity_ids;
        }
        if (skeleton_ids) {
            data.skeleton_ids = skeleton_ids;
        }

        var add = noCommand ?
            CATMAID.Annotations.add(project.id,
                entity_ids, skeleton_ids, annotations, meta_annotations) :
            CATMAID.commands.execute(new CATMAID.AddAnnotationsCommand(project.id,
                entity_ids, skeleton_ids, annotations, meta_annotations));

        return Promise.all([annotationSelection, add]);
      })
      .then(function(results) {
        let annotationSelection = results[0];
        let result = results[1];

        updateRecentAnnotations(annotationSelection.annotations)
          .catch(CATMAID.handleError);

        if (result.annotations.length == 1) {
          var name = result.annotation_names[0];
          if (result.used_annotations.length > 0) {
            CATMAID.info('Annotation ' + name + ' added to ' +
                result.annotations[0].entities.length +
                (result.annotations[0].entities.length > 1 ? ' entities.' : ' entity.'));
          } else if (result.existing_annotations.length > 0) {
            CATMAID.info(`Annotation ${name} already exists.`);
          } else {
            CATMAID.warn(`Couldn't add Annotation ${name}.`);
          }
        } else {
          if (result.used_annotations.length > 0) {
            CATMAID.info('Annotations ' + result.used_annotations.join(', ') + ' added.');
          }
          if (result.existing_annotations.length > 0) {
            CATMAID.info(`${result.existing_annotations.length} annotations exist already.`);
          }
          let annotations = new Set(annotationSelection.annotations);
          let meta_annotations = new Set(annotationSelection.metaAnnotations);
          let existingAnnotations = new Set(result.annotation_names);
          let nNotAddedAnnotations = annotations.union(meta_annotations).difference(existingAnnotations).size;
          if (nNotAddedAnnotations > 0) {
            CATMAID.warn(`Couldn't add ${nNotAddedAnnotations} annotations.`);
          }
        }

        CATMAID.tools.callIfFn(callback);
      })
      .catch(CATMAID.handleError);
  };

  /**
   * Annotate all neurons of the passed in skeletons with the base name of their
   * neurons.
   */
  CATMAID.annotateSkeletonsWithName = function(skeletonIds) {
    return new Promise(function(resolve, reject) {

      // Complain if the user has no annotation permissions for the current project
      if (!CATMAID.mayEdit()) {
        CATMAID.error("You don't have permission to add annotations");
        return;
      }

      // Show a confirmation dialog to the user
      var dialog = new CATMAID.OptionsDialog("Name annotation");
      dialog.appendMessage("This will make sure that each of the " +
        `${skeletonIds.length} neurons will have its neuron base name ` +
        'annotated, which in turn is annotated with the "Name" ' +
        'annotation. Continue?');
      dialog.onOK = function() {
        CATMAID.Annotations.addMissingNeuronNames(project.id, skeletonIds)
          .then(resolve)
          .catch(reject);
      };
      dialog.onCancel = function() {
        reject(new CATMAID.Warning("Canceled by user"));
      };

      dialog.show(500, 'auto', true);
    });
  };

  /**
   * Remove annotations.
   */
  CATMAID.removeAnnotations = function(projectId, entityIds, annotationIds) {

    // Complain if the user has no annotation permissions for the current project
    if (!CATMAID.mayEdit()) {
      return Promise.reject(CATMAID.Warning("You don't have permission to remove annotations"));
    }

    return CATMAID.commands.execute(new CATMAID.RemoveAnnotationsCommand(project.id,
                entityIds, annotationIds));
  };

})(CATMAID);

