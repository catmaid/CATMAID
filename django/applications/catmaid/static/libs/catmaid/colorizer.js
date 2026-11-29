(function(CATMAID) {

  "use strict";

  var COLORS = [[1, 1, 0], // yellow
                [1, 0, 1], // magenta
                [0, 0, 1], // blue
                [0, 1, 0], // green
                [1, 1, 1], // white
                [0, 1, 1], // cyan
                [1, 0.5, 0], // orange
                [0.5, 1, 0], // light green
                [0.5, 0.5, 0.5], // grey
                [0, 1, 0.5], // pale green
                [1, 0, 0], // red
                [0.5, 0.5, 1], // light blue
                [0.75, 0.75, 0.75], // silver
                [1, 0.5, 0.5], // pinkish
                [0.5, 1, 0.5], // light cyan
                [1, 0, 0.5], // purplish
                [0.5, 0, 0], // maroon
                [0.5, 0, 0.5], // purple
                [0, 0, 0.5], // navy blue
                [1, 0.38, 0.28], // tomato
                [0.85, 0.64, 0.12], // gold
                [0.25, 0.88, 0.82], // turquoise
                [1, 0.75, 0.79]]; // pink


  /**
   * Return a color, first by using all colors of the color array above then by
   * creating variations of those colors.
   */
  var pickColor = function() {
    if (undefined === this.next_color_index) this.next_color_index = 0;

    var c = this.COLORS[this.next_color_index % this.COLORS.length];
    var color = new THREE.Color(c[0], c[1], c[2]);
    if (this.next_color_index < this.COLORS.length) {
      this.next_color_index += 1;
      return color;
    }
    // Else, play a variation on the color's hue (+/- 0.25) and saturation (from 0.5 to 1)
    var hsl = color.getHSL({});
    color.setHSL((hsl.h + (Math.random() - 0.5) / 2.0) % 1.0,
                 Math.max(0.5, Math.min(1.0, (hsl.s + (Math.random() - 0.5) * 0.3))),
                 hsl.l);
    this.next_color_index += 1;
    return color;
  };

  /**
   * A mixin that adds ability to pick colors almost randomly, keeping state.
   */
  var Colorizer = function() {
    this.COLORS = COLORS;
    this.pickColor = pickColor;
    this.next_color_index = 0;
  };

  // Export colorizer mixin
  /**
   * The categorical color schemes of d3 v3. Of these, d3 v4 and later only
   * have category10 (as d3.schemeCategory10).
   */
  CATMAID.CategoryColorSchemes = {
    category10: ['#1f77b4', '#ff7f0e', '#2ca02c', '#d62728', '#9467bd',
        '#8c564b', '#e377c2', '#7f7f7f', '#bcbd22', '#17becf'],
    category20: ['#1f77b4', '#aec7e8', '#ff7f0e', '#ffbb78', '#2ca02c',
        '#98df8a', '#d62728', '#ff9896', '#9467bd', '#c5b0d5',
        '#8c564b', '#c49c94', '#e377c2', '#f7b6d2', '#7f7f7f',
        '#c7c7c7', '#bcbd22', '#dbdb8d', '#17becf', '#9edae5'],
    category20b: ['#393b79', '#5254a3', '#6b6ecf', '#9c9ede', '#637939',
        '#8ca252', '#b5cf6b', '#cedb9c', '#8c6d31', '#bd9e39',
        '#e7ba52', '#e7cb94', '#843c39', '#ad494a', '#d6616b',
        '#e7969c', '#7b4173', '#a55194', '#ce6dbd', '#de9ed6'],
    category20c: ['#3182bd', '#6baed6', '#9ecae1', '#c6dbef', '#e6550d',
        '#fd8d3c', '#fdae6b', '#fdd0a2', '#31a354', '#74c476',
        '#a1d99b', '#c7e9c0', '#756bb1', '#9e9ac8', '#bcbddc',
        '#dadaeb', '#636363', '#969696', '#bdbdbd', '#d9d9d9'],
  };

  /**
   * Create an ordinal color scale for one of the category color schemes, like
   * d3.scale.category10() and the like did in d3 v3.
   */
  CATMAID.categoryColorScale = function(name) {
    return d3.scaleOrdinal(CATMAID.CategoryColorSchemes[name]);
  };

  CATMAID.asColorizer = function(obj) {
    Colorizer.call(obj);
  };

  CATMAID.Colorizer = function() {
    CATMAID.asColorizer(this);
  };

})(CATMAID);
