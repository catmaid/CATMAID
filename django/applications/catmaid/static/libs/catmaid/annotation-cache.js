(function(CATMAID) {

  "use strict";

  /**
   * The annotation cache provides annotation names and their IDs.
   */
  var AnnotationCache = function(projectId = null, api = null) {
    this.projectId = projectId;
    this.api = api;
    // Map of annotation name vs its ID and vice versa
    this.annotation_ids = {};
    this.annotation_names = {};

    // Remember the time of the last update
    this.lastUpdate = null;
    // Remember the project the cached annotations belong to
    this.cachedProjectId = null;

    // Listen to annotation deletions so these annotations can be removed from
    // the cache.
    CATMAID.Annotations.on(CATMAID.Annotations.EVENT_ANNOTATIONS_DELETED,
        this.removeAll, this);
    CATMAID.Annotations.on(CATMAID.Annotations.EVENT_ANNOTATIONS_CHANGED,
        this._handleChangedAnnotations, this);
  };

  AnnotationCache.prototype.destroy = function() {
    CATMAID.Annotations.off(CATMAID.Annotations.EVENT_ANNOTATIONS_DELETED,
        this.removeAll, this);
    CATMAID.Annotations.off(CATMAID.Annotations.EVENT_ANNOTATIONS_CHANGED,
        this._handleChangedAnnotations, this);
  };

  /**
   * Remove all annotations from the cache, so that the next update loads all
   * annotations again.
   */
  AnnotationCache.prototype.clear = function() {
    this.annotation_ids = {};
    this.annotation_names = {};
    this.lastUpdate = null;
    this.cachedProjectId = null;
  };

  AnnotationCache.prototype.getName = function(id) {
    return this.annotation_names[id];
  };

  AnnotationCache.prototype.getAllNames = function() {
    return Object.keys(this.annotation_ids);
  };

  AnnotationCache.prototype.getID = function(name) {
    return this.annotation_ids[name];
  };

  AnnotationCache.prototype.getAllIDs = function() {
    return Object.keys(this.annotation_names);
  };

  /**
   * Update the annotation cache.
   *
   * @param {Boolean} parallel If true, the update request will be queued
                               separately from all other reuquests.
   * @param {boolean} force    If the cache should be updated, even if no new
   *                           data since the last update can be found.
   */
  AnnotationCache.prototype.update = function(parallel, force) {
    const projectId = this.projectId || this.projectId === 0 ? this.projectId : project.id;

    if (!projectId && projectId !== 0) {
      // Empty cache
      this.clear();
      this.lastUpdate = new Date();

      return Promise.resolve();
    }

    // Cached annotations of another project are of no use and would make the
    // back-end's modification check (if_modified_since) compare against the
    // wrong data.
    if (projectId !== this.cachedProjectId) {
      this.clear();
    }

    return CATMAID.fetch({
        url: projectId + '/annotations/',
        data: {
          simple: true,
          if_modified_since: (force || !this.lastUpdate) ?
              undefined : this.lastUpdate.toISOString(),
        },
        parallel: parallel,
        supportedStatus: [304],
        details: true,
        api: this.api,
      })
      .then(response => {
        // Only update local cache if there is new data.
        if (response.status !== 304) {
          // Empty cache
          this.annotation_ids = {};
          this.annotation_names = {};
          // Populate cache
          response.data.annotations.forEach(a => {
           this.annotation_ids[a.name] = a.id;
           this.annotation_names[a.id] = a.name;
          });

          this.lastUpdate = new Date();
          this.cachedProjectId = projectId;
        }
      });
  };

  /**
   * Push changed annotations to the cache.
   */
  AnnotationCache.prototype._handleChangedAnnotations = function(changedObjects, annotations) {
    this.push(annotations);
  };

  /**
   * Adds new annotations from the given list to the cache. The list should
   * contain objects, each with an 'id' and a 'name' field. If the ID or the
   * name is already cached with a different counterpart, the cached entry is
   * outdated and is replaced.
   */
  AnnotationCache.prototype.push = function(annotationList) {
    annotationList.forEach(function(a) {
      var known_id = this.annotation_ids.hasOwnProperty(a.name);
      var known_name = this.annotation_names.hasOwnProperty(a.id);
      if (known_id && known_name && this.annotation_ids[a.name] == a.id) {
        // Nothing to do, if the annotation is already known.
        return;
      }
      if (known_id) {
        delete this.annotation_names[this.annotation_ids[a.name]];
      }
      if (known_name) {
        delete this.annotation_ids[this.annotation_names[a.id]];
      }
      this.annotation_ids[a.name] = a.id;
      this.annotation_names[a.id] = a.name;
    }, this);
  };

  /**
   * Remove an annotation from the cache.
   */
  AnnotationCache.prototype.remove = function(annotationID) {
    var name = this.annotation_names[annotationID];
    if (name) {
      delete this.annotation_names[annotationID];
    }
    if (name in this.annotation_ids) {
      delete this.annotation_ids[name];
    }
  };

  /**
   * Remove multiple annotations from the cache.
   */
  AnnotationCache.prototype.removeAll = function(annotationIDs) {
    annotationIDs.forEach(this.remove, this);
  };

  AnnotationCache.split = function(val) {
    let uniqueDelimiter = '|';
    while (val.indexOf(uniqueDelimiter) > -1) {
      uniqueDelimiter += '|';
    }
    return val.replaceAll('\\,', uniqueDelimiter)
        .split(',').map(a => a.trim().replaceAll(uniqueDelimiter, ','));
  };

  AnnotationCache.extractLast = function(term) {
    return AnnotationCache.split(term).pop();
  };

  /**
   * Add jQuery autocompletion for all cached annotations to the given input
   * element.
   */
  AnnotationCache.prototype.add_autocomplete_to_input = function(input, multiple=false, onChange=false)
  {
    // Expects the annotation cache to be up-to-date
    $(input)
    // don't navigate away from the field on tab when selecting an item
      .on("keydown", e => {
        if ( event.keyCode === $.ui.keyCode.TAB &&
            $( e.target ).autocomplete( "instance" ).menu.active ) {
          event.preventDefault();
        }
      })
      .on("keyup", e => {
        CATMAID.tools.callIfFn(onChange, e.target.value);
      })
      .autocomplete({
        maxResults: 30,
        source: CATMAID.makeMaxResultsAutoCompleteSourceFn(this.getAllNames(), true),
        focus: function() {
          // prevent value inserted on focus
          return false;
        },
        select: (event, ui) => {
          // If the expansion entry is clicked, recreate the autocomplete box
          // without size limit.
          if (ui.item.value === '…') {
            $(event.target).autocomplete('destroy');
            $(event.target).autocomplete({
              source: CATMAID.makeSimpleAutoCompleteSourceFn(this.getAllNames()),
            });
            $(event.target).autocomplete('search', event.target.value);
            // Cancel event
            return false;
          }
          if (multiple) {
            var terms = AnnotationCache.split(event.target.value);
            // remove the current input
            terms.pop();
            // add the selected item with all commas escaped
            terms.push(ui.item.value.replaceAll(',', '\\,'));
            // add placeholder to get the comma-and-space at the end
            terms.push("");
            event.target.value = terms.join(", ");
            CATMAID.tools.callIfFn(onChange, event.target.value);
            return false;
          }
          CATMAID.tools.callIfFn(onChange, event.target.value);
        }
      });
  };

  // Export the annotation cache constructor and a generally available instance.
  CATMAID.AnnotationCache = AnnotationCache;
  CATMAID.annotations = new AnnotationCache();

})(CATMAID);
