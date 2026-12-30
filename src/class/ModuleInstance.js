/**
 * The app keeps one record per name, even when its instance is disposed.
 * Dependency links survive a blocked load so activation can find its consumers.
 * @private
 */
class ModuleInstance {

	/**
	 * Create a record before the module class or its configuration is known.
	 * @param {string} name Module name.
	 */
	constructor(name) {
		this.name = name;
		this.explicit = false; // Explicit loads survive the loss of their last consumer.
		this.enabled = null; // Read the active option once, on the first load.

		this.instance = undefined; // Published only when all requirements are ready.
		this.promise = null; // Shared by callers while a load is in progress.
		this.error = null;

		this.requires = [];
		this.dependants = new Set();
	}

	/**
	 * Replace both sides of the links declared by the previous constructor.
	 * @param {Array.<ModuleInstance>} dependencies Direct requirements.
	 */
	setRequires(dependencies) {
		for (const dependency of this.requires) {
			dependency.dependants.delete(this);
		}
		this.requires = dependencies;
		for (const dependency of dependencies) {
			dependency.dependants.add(this);
		}
	}

	/**
	 * A consumer waiting for its own dependencies still needs this module.
	 * @returns {boolean} Whether the instance must be retained.
	 */
	isNeeded() {
		if (this.explicit) return true;
		for (const dependant of this.dependants) {
			if (dependant.instance || dependant.promise) return true;
		}
		return false;
	}

	/**
	 * Look for a path back to this module through pending loads. Only the
	 * constructor closing a cycle needs to report it to break the wait.
	 * @returns {?Array.<string>} Names in the cycle, or null.
	 */
	findCycle() {
		const visited = new Set();
		const visit = current => {
			visited.add(current);
			for (const dependency of current.requires) {
				if (dependency === this) return [ current.name ];
				if (dependency.promise && !visited.has(dependency)) {
					const path = visit(dependency);
					if (path) return [ current.name, ...path ];
				}
			}
			return null;
		};
		return visit(this);
	}
}

export default ModuleInstance;
