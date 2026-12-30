/**
 * Error when a module class is unavailable
 */
class UnavailableError extends Error {

	/**
	 * Creates an UnavailableError
	 * @param {string} moduleName Name of the module.
	 * @param {*} internalError Original lookup failure, if provided.
	 */
	constructor(moduleName, internalError) {
		super();
		this.moduleName = moduleName;
		this.name = 'UnavailableError';
		this.internalError = internalError;
		this.message = `Module ${moduleName} is unavailable`;
		if (internalError != null) {
			try {
				this.message += ': ' + String(internalError.message || internalError);
			} catch (err) {
				// A rejection reason may itself throw when read or converted to a string.
			}
		}
	}
}

export default UnavailableError;
