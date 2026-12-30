import ModuleInstance from './ModuleInstance.js';
import BlockedError from '../error/BlockedError.js';
import CircularDependencyError from '../error/CircularDependencyError.js';
import DeactivatedError from '../error/DeactivatedError.js';
import UnavailableError from '../error/UnavailableError.js';
import UnknownError from '../error/UnknownError.js';
import { uri } from 'modapp-utils';

/**
 * Require callback
 * @callback App~requireCallback
 * @param {Object.<string,AppModule>} modules A key/value object with keys being the module names and the value being the app module instance.
 */

/**
 * Module class callback
 * @callback App~moduleClassCallback
 * @param {string} moduleName Name of the module
 * @returns {Promise.<Class,Error>} Returns promise of the {@link AppModule} class.
 */

/**
 * Load app module results
 * @typedef {object} App~loadResults
 * @property {Object.<string,AppModule>} modules A key/value object where the key is the module name and the value is the app module instance.
 * @property {?Object.<string,Error>} errors A key/value object where the key is the module name and the value is the error when trying to load the module. Null means there are no errors.
 */

/**
 * A modular app container loading, storing, and linking app modules together.
 */
class App {

	/**
	 * Creates an App instance.<br>
	 * The optional module configuration may be overridden using the url query.<br>
	 * Eg. "?login.auto=true" would pass {auto: "true"} as parameter to the login app module.
	 * If a module configuration has the property "active" set to the strings "false", "no",
	 * or "0", or has value false or 0, it will automatically be deactivated on load.
	 * @param {Object.<string,object>} [moduleConfig] App module configuration key-value object where the key is the name of the module and the value is the parameters passed to the module on creation.
	 * @param {object} [opt] App configuration
	 * @param {App~moduleClassCallback} [opt.moduleClass] Callback for fetching the {@link AppModule} class for a given module name.
	 * @param {string} [opt.queryNamespace] Namespace prefix for query params. Eg. 'mod' for ?mod.login.auto=true . Defaults to no namespace.
	 * @param {object} [opt.props] App properties available for all modules through the props property.
	 */
	constructor(moduleConfig, opt = {}) {
		// Module configuration
		this._moduleConfig = moduleConfig || {};
		this._query = uri.getQuery(opt.queryNamespace || null);
		this._moduleClassCallback = opt.moduleClass || null;
		this._props = opt.props || {};

		this._module = Object.create(null); // Persistent records, indexed by name.
		this._moduleClass = Object.create(null); // Classes survive disposal.

		// Only a constructor running synchronously inside _createInstance can call require().
		this._require = null;
	}

	/**
	 * App properties.
	 */
	get props() {
		// Shallow copy the props to prevent using them to pass data between modules.
		return Object.assign({}, this._props);
	}

	/**
	 * Register all classes before loading the bundle so its modules can require
	 * each other in any order. Each module in the bundle is explicitly requested.
	 * Retry consumers blocked by previously unavailable classes before resolving.
	 * @throws {Error} If a class with the same name is already registered.
	 * @param {Object.<string, Class>} bundle A key/value object where the key is the module name and the value is the app module class.
	 * @returns {Promise.<App~loadResults>} Promise of the load results. Will always resolve.
	 */
	loadBundle(bundle) {
		const modNames = Object.keys(bundle);
		for (const modName of modNames) {
			if (this._moduleClass[modName]) {
				throw new Error(`Module ${modName} already in cache. Handling not implemented yet`);
			}
		}

		const records = this._explicitRecords(modNames);
		const recovered = [];
		for (const record of records) {
			this._moduleClass[record.name] = bundle[record.name];
			if (record.error instanceof UnavailableError) {
				record.error = null;
				recovered.push(record);
			}
		}

		return this._loadBatch(records, this._invalidateDependants(recovered));
	}

	/**
	 * Request modules explicitly, sharing any pending loads. Explicit modules
	 * remain loaded when their last consumer is disposed.
	 * @param {Array.<string>} moduleNames An array of module names
	 * @returns {Promise.<App~loadResults>} Promise of the load results. Will always resolve.
	 */
	loadModules(moduleNames) {
		return this._loadBatch(this._explicitRecords(moduleNames || []));
	}

	/**
	 * Gets a loaded and active module.
	 * @param {string} moduleName Name of the module
	 * @returns {object} Module instance, or undefined if it is not loaded and active.
	 */
	getModule(moduleName) {
		const record = this._module[moduleName];
		return record && record.instance;
	}

	/**
	 * Collect current errors by dependency name for both load results and BlockedError.
	 * @param {Array.<ModuleInstance>} records Module records.
	 * @returns {App~loadResults} Load results object.
	 * @private
	 */
	_toLoadResults(records) {
		const modules = {};
		let errors = null;
		for (const record of records) {
			if (record.error) {
				errors = errors || {};
				errors[record.name] = record.error;
			} else {
				modules[record.name] = record.instance;
			}
		}

		return { modules, errors };
	}

	/**
	 * Disable a module until activate() is called for it. Dispose its dependants
	 * and any implicit dependencies that no active consumer still needs.
	 * @param {string} moduleName Name of module to deactivate
	 */
	deactivate(moduleName) {
		const record = this._module[moduleName];
		if (!record) {
			throw new Error(`Module ${moduleName} is not loaded.`);
		}

		record.enabled = false;
		this._disposeInstance(record, new DeactivatedError(moduleName));
	}

	/**
	 * Enable a previously deactivated module. Once it is ready, retry affected
	 * explicit consumers. Their constructors request any implicit dependencies.
	 * @param {string} moduleName Name of the module to activate.
	 * @returns {Promise.<AppModule, Error>} The activated instance, or its load error.
	 */
	activate(moduleName) {
		const root = this._module[moduleName];
		if (!root || root.enabled !== false) {
			throw new Error(`Module ${moduleName} is not deactivated.`);
		}

		root.enabled = true;
		root.error = null;
		return this._loadBatch([ root ]).then(() => {
			if (root.error) throw root.error;
			const consumers = this._invalidateDependants([ root ]);
			return this._loadBatch(consumers).then(() => root.instance);
		});
	}

	/**
	 * Forget only dependency failures. Walk through modules already being
	 * loaded by another request, stopping at explicitly disabled modules.
	 * @param {Array.<ModuleInstance>} roots Modules that just became available.
	 * @returns {Array.<ModuleInstance>} Explicit consumers to retry.
	 * @private
	 */
	_invalidateDependants(roots) {
		const affected = new Set(roots);
		const consumers = [];
		for (const current of affected) {
			for (const dependant of current.dependants) {
				if (affected.has(dependant) || !dependant.enabled) continue;
				if (dependant.error instanceof BlockedError) {
					dependant.error = null;
					if (dependant.explicit) consumers.push(dependant);
				}
				affected.add(dependant);
			}
		}
		return consumers;
	}

	// eslint-disable-next-line valid-jsdoc
	/**
	 * Checks if the provided module class is different from the one loaded, and if it is,
	 * disposes the previously loaded version and replace it with a new instance.<br>
	 * If no module class is provided, update will try fetching the module class from the server.
	 * @param {string} moduleName Name of the module to update
	 * @param {Class.<AppModule>} [moduleClass] Optional module class.
	 * returns {Promise.<AppModule, Error>} Promise of the app module instance.
	 */
	update(moduleName, moduleClass = null) {
		throw new Error("Not implemented");
	}

	/**
	 * Declare all dependencies in one call inside an {@link AppModule#constructor}. The callback
	 * receives ready instances, or runs immediately for an empty list. A failed
	 * dependency blocks the caller and prevents its callback from running.
	 * @throws {Error} If called outside a module constructor or more than once per construction.
	 * @param {string|Array.<string>} moduleNames The name of a module, or an array of module names
	 * @param {App~requireCallback} callback Require callback on success
	 * @returns {this}
	 */
	require(moduleNames, callback) {
		if (!this._require) {
			throw new Error("App.require may only be called from an AppModule's constructor when created by the App.");
		}
		if (this._require.called) {
			throw new Error("App.require may only be called once per module constructor. Pass all dependencies in one array.");
		}

		this._require.called = true;
		if (moduleNames && moduleNames.length) {
			this._require.moduleNames = typeof moduleNames === 'string' ? [ moduleNames ] : moduleNames;
			this._require.callback = callback;
		} else {
			callback({});
		}

		return this;
	}

	/**
	 * Look up the persistent record shared by explicit and implicit loads.
	 * @param {string} name Module name.
	 * @returns {ModuleInstance} The module record.
	 * @private
	 */
	_getRecord(name) {
		if (!this._module[name]) {
			this._module[name] = new ModuleInstance(name);
		}
		return this._module[name];
	}

	/**
	 * Mark all requested modules as explicit before starting any loads.
	 * @param {Array.<string>} names Requested module names.
	 * @returns {Array.<ModuleInstance>} Explicit module records.
	 * @private
	 */
	_explicitRecords(names) {
		return names.map(name => {
			const record = this._getRecord(name);
			record.explicit = true;
			return record;
		});
	}

	/**
	 * A failed branch can finish before a sibling has requested a shared
	 * dependency. Defer cleanup until all roots in this request have settled.
	 * Independent requests can finish and clean up in either order.
	 * @param {Array.<ModuleInstance>} roots Modules requested by the caller.
	 * @param {Array.<ModuleInstance>} [retries] Consumers to retry in the same batch and omit from the results.
	 * @returns {Promise.<App~loadResults>} Results for the requested modules.
	 * @private
	 */
	_loadBatch(roots, retries = []) {
		const cleanup = new Set();
		const records = retries.length ? roots.concat(retries) : roots;
		return this._loadInstances(records, cleanup, () => {
			this._cleanImplicits(cleanup);
			return this._toLoadResults(roots);
		});
	}

	/**
	 * Wait for the current load of each module and use the results together.
	 * @param {Array.<ModuleInstance>} records Modules to load.
	 * @param {Set.<ModuleInstance>} cleanup Implicit cleanup candidates for this request.
	 * @param {Function} onLoad Runs once all records settle, before another activation can intervene.
	 * @returns {Promise} Promise of the callback's return value.
	 * @private
	 */
	_loadInstances(records, cleanup, onLoad) {
		return Promise.all(records.map(record => this._loadInstance(record, cleanup))).then(() => {
			// An overlapping activation may have invalidated a previously blocked record.
			if (records.some(record => !record.instance && !record.error)) {
				return this._loadInstances(records, cleanup, onLoad);
			}
			return onLoad();
		});
	}

	/**
	 * Start at most one load for a module. Ready instances and errors are
	 * cached until disposal, activation, or class registration invalidates them.
	 * @param {ModuleInstance} record Module to load.
	 * @param {Set.<ModuleInstance>} cleanup Cleanup candidates for this request.
	 * @returns {?Promise} Pending load, or null if the result is already available.
	 * @private
	 */
	_loadInstance(record, cleanup) {
		if (record.promise || record.instance || record.error) return record.promise;

		record.setRequires([]);
		const load = this._getModuleClass(record.name)
			.then(modClass => {
				// A cancelled lookup must not overwrite a newer class or instance.
				if (record.promise !== load) return;
				this._moduleClass[record.name] = modClass;
				const params = this._getModuleParams(record.name);
				if (record.enabled === null) {
					record.enabled = this._isTrue(params.active);
				}
				if (!record.enabled) {
					record.error = new DeactivatedError(record.name);
					return;
				}
				return this._createInstance(record, modClass, params, cleanup);
			})
			.catch(err => {
				if (record.promise === load) record.error = new UnavailableError(record.name, err);
			})
			.then(() => {
				if (record.promise === load) record.promise = null;
			});
		record.promise = load;
		return load;
	}

	/**
	 * Read a registered class or ask the application to fetch it.
	 * @param {string} modName Name of the module.
	 * @returns {Promise.<Class, Error>} Promise of a AppModule class.
	 * @private
	 */
	_getModuleClass(modName) {
		if (this._moduleClass[modName]) {
			return Promise.resolve(this._moduleClass[modName]);
		}
		if (this._moduleClassCallback) {
			try {
				return Promise.resolve(this._moduleClassCallback(modName));
			} catch (err) {
				return Promise.reject(err);
			}
		}
		return Promise.reject(new Error("No module class callback available."));
	}

	/**
	 * Construct a module privately. Publish it only after its current
	 * dependencies are ready, immediately before running the require callback.
	 * @param {ModuleInstance} record Module being loaded.
	 * @param {Class.<AppModule>} modClass Module class.
	 * @param {object} params Constructor options.
	 * @param {Set.<ModuleInstance>} cleanup Cleanup candidates for this request.
	 * @returns {Promise|undefined} Pending dependency loads, if any.
	 * @private
	 */
	_createInstance(record, modClass, params, cleanup) {
		const load = record.promise;
		let instance;
		const request = { called: false };
		this._require = request;
		try {
			instance = new modClass(this, params);
		} catch (err) {
			if (record.promise === load) record.error = new UnknownError(record.name, err);
			return;
		} finally {
			this._require = null;
		}

		if (record.promise !== load) return;
		if (!request.moduleNames) {
			record.instance = instance;
			return;
		}

		const dependencies = request.moduleNames.map(name => this._getRecord(name));
		record.setRequires(dependencies);
		const cycle = record.findCycle();
		if (cycle) {
			record.error = new CircularDependencyError(record.name, cycle);
			return;
		}

		return this._loadInstances(dependencies, cleanup, () => {
			const result = this._toLoadResults(dependencies);
			if (record.promise !== load || result.errors) {
				if (record.promise === load) record.error = new BlockedError(record.name, result.errors);
				for (const dependency of dependencies) cleanup.add(dependency);
				return;
			}

			record.instance = instance;
			try {
				request.callback(result.modules);
			} catch (err) {
				// Report initialization errors outside the loader's promise chain.
				if (err) setTimeout(() => { throw err; });
			}
		});
	}

	/**
	 * Release implicit instances after their last active consumer disappears.
	 * @param {Iterable.<ModuleInstance>} records Dependencies to check.
	 * @private
	 */
	_cleanImplicits(records) {
		for (const record of records) {
			if (record.instance && !record.isNeeded()) {
				this._disposeInstance(record);
			}
		}
	}

	/**
	 * Cancel a pending load or dispose a ready instance. An error blocks
	 * consumers, while ordinary cleanup leaves the module available on demand.
	 * @param {ModuleInstance} record Module being disposed.
	 * @param {?Error} [error] Reason the module became unavailable.
	 * @private
	 */
	_disposeInstance(record, error = null) {
		const instance = record.instance;
		record.instance = undefined;
		record.promise = null;
		record.error = error;
		if (!instance) return;

		if (error) {
			for (const dependant of record.dependants) {
				if (dependant.instance || dependant.error instanceof BlockedError) {
					const blockers = this._toLoadResults(dependant.requires).errors;
					this._disposeInstance(dependant, new BlockedError(dependant.name, blockers));
				}
			}
		}

		try {
			if (instance.dispose) instance.dispose();
		} catch (err) {
			// A failing module must not interrupt cleanup of the rest of the graph.
			console.error(`Failed to dispose module ${record.name}.`, err);
		}
		this._cleanImplicits(record.requires);
	}

	/**
	 * Checks if value is true. Returns true unless the value is any of the following:<br>
	 * * A boolean false<br>
	 * * A string with the case-insensitive value of 'false', '0' or 'no'<br>
	 * * A number with the value of 0<br>
	 * @param {*} v Value
	 * @returns {boolean}
	 * @private
	 */
	_isTrue(v) {
		switch (typeof v) {
			case 'boolean': return v;
			case 'number': v = v.toString();
			case 'string':
				v = v.toLowerCase();
				if (v == 'false' || v == '0' || v == 'no') {
					return false;
				}
				break;
		}

		return true;
	}

	/**
	 * Returns module parameters based on configuration and query values for given module name
	 * @param {string} modName Name of module
	 * @returns {object} Configuration object
	 * @private
	 */
	_getModuleParams(modName) {
		// Query based params has priority over configuration provided on App creation
		return Object.assign({}, this._moduleConfig[modName], this._query[modName]);
	}
}

export default App;
