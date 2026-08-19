(function(CATMAID) {

  /**
   * A general warning with description.
   */
  CATMAID.Warning = function(message) {
    this.name = 'CATMAID warning';
    this.message = message || '(no message)';
  };

  /**
   * A general error containing a message of what went wrong.
   */
  CATMAID.Error = function(message, detail, type) {
    this.name = 'CATMAID error';
    this.message = message || '(no message)';
    this.stack = (new Error()).stack;
    this.detail= detail || this.stack;
    this.type = type;

    // Make error message also available through 'error' field, to be consistent
    // with the back-end API in that regard.
    this.error = this.message;
  };

  CATMAID.Error.prototype = Object.create(Error.prototype);
  CATMAID.Error.prototype.constructor = CATMAID.Error;

  /**
   * A simple value error type to indicate some sort of input value problem.
   */
  CATMAID.ValueError = function(message, detail) {
    CATMAID.Error.call(this, message, detail, 'ValueError');
  };

  CATMAID.ValueError.prototype = Object.create(CATMAID.Error.prototype);
  CATMAID.ValueError.prototype.constructor = CATMAID.ValueError;

  /**
   * A simple permission error type to indicate some lack of permissions.
   */
  CATMAID.PermissionError = function(message, detail) {
    CATMAID.Error.call(this, message, detail);
  };

  CATMAID.PermissionError.prototype = Object.create(CATMAID.Error.prototype);
  CATMAID.PermissionError.prototype.constructor = CATMAID.PermissionError;

  /**
   * An error type to indicate out of range errors in a command history.
   */
  CATMAID.CommandHistoryError = function(message, detail) {
    CATMAID.Error.call(this, message, detail);
  };

  CATMAID.CommandHistoryError.prototype = Object.create(CATMAID.Error.prototype);
  CATMAID.CommandHistoryError.prototype.constructor = CATMAID.CommandHistoryError;

  /**
   * An error type to indicate a state mismatch between front-end and back-end.
   */
  CATMAID.StateMatchingError = function(message, detail) {
    CATMAID.Error.call(this, message, detail);
  };

  CATMAID.StateMatchingError.prototype = Object.create(CATMAID.Error.prototype);
  CATMAID.StateMatchingError.prototype.constructor = CATMAID.StateMatchingError;

  /**
   * Image blocks changed on the server since they were read, e.g. when writing
   * into a writable stack. `staleBlocks` lists them with their current state
   * identifiers.
   */
  CATMAID.BlockStateMatchingError = function(message, detail, meta) {
    CATMAID.StateMatchingError.call(this, message, detail);
    this.staleBlocks = (meta && meta.stale_blocks) || [];
  };

  CATMAID.BlockStateMatchingError.prototype = Object.create(CATMAID.StateMatchingError.prototype);
  CATMAID.BlockStateMatchingError.prototype.constructor = CATMAID.BlockStateMatchingError;

  /**
   * An error type to indicate an unsuccesful location lookup.
   */
  CATMAID.LocationLookupError = function(message, detail) {
    CATMAID.Error.call(this, message, detail);
  };

  CATMAID.LocationLookupError.prototype = Object.create(CATMAID.Error.prototype);
  CATMAID.LocationLookupError.prototype.constructor = CATMAID.LocationLookupError;

  CATMAID.TooManyWebGlContextsError = function(message, detail) {
    CATMAID.Error.call(this, message, detail);
  };

  CATMAID.TooManyWebGlContextsError.prototype = Object.create(CATMAID.Error.prototype);
  CATMAID.TooManyWebGlContextsError.prototype.constructor = CATMAID.TooManyWebGlContextsError;

  /**
   * Represent the error condition of no WebGL support.
   */
  CATMAID.NoWebGLAvailableError = function(message, detail) {
    CATMAID.Error.call(this, message, detail);
  };

  CATMAID.NoWebGLAvailableError.prototype = Object.create(CATMAID.Error.prototype);
  CATMAID.NoWebGLAvailableError.prototype.constructor = CATMAID.NoWebGLAvailableError;

  /**
   * An error type to indicate network access problems.
   */
  CATMAID.NetworkAccessError = function(message, detail) {
    CATMAID.Error.call(this, message, detail);
  };

  CATMAID.NetworkAccessError.prototype = Object.create(CATMAID.Error.prototype);
  CATMAID.NetworkAccessError.prototype.constructor = CATMAID.NetworkAccessError;

  /**
   * Indicate a missing (remote) resource.
   */
  CATMAID.CORSError = class CORSError extends CATMAID.Error {};

  /*
   * An error type to indicate a pre-condition for some action is not met.
   */
  CATMAID.PreConditionError = function(message, detail) {
    CATMAID.Error.call(this, message, detail);
  };

  CATMAID.PreConditionError.prototype = Object.create(CATMAID.Error.prototype);
  CATMAID.PreConditionError.prototype.constructor = CATMAID.PreConditionError;

  /**
   * An error type to indicate an abstract method is not implemented.
   */
  CATMAID.NotImplementedError = class NotImplementedError extends CATMAID.Error {};

  /**
   * An error type to indicate an invalid user login.
   */
  CATMAID.InvalidLoginError = class InvalidLoginError extends CATMAID.Error {};

  /**
   * An error type to indicate an inactive user account. The optional meta field
   * contains information on the reason of the inactivation.
   */
  CATMAID.InactiveLoginError = class InactiveLoginError extends CATMAID.Error {
    constructor(message, detail, meta) {
      super(message, detail);
      this.meta = meta || {};
    }
  };

  /**
   * This error type represents a situation in which a request has been replaced
   * with a new version
   */
  CATMAID.ReplacedRequestError = class ReplacedRequestError extends CATMAID.Error {};

  /**
   * Indicate a 404 error, a remote resource hasn't been found.
   */
  CATMAID.ResourceUnavailableError = class ResourceUnavailableError extends CATMAID.Error {};

  /**
   * Indicate an operation was canceled by the user.
   */
  CATMAID.CanceledByUser = class CanceledByUser extends CATMAID.Error {};

})(CATMAID);
