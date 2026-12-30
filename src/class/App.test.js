import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import App from './App.js';

describe('App', () => {

	let getContext = function() {
		let app;
		let mod;
		let insts;
		let modClass;
		let modClassQueue;
		let modClassPos;
		let autoResolve = true;

		const setModuleClasses = function(arr, resolveAutomatically = true) {
			modClass = arr;
			autoResolve = resolveAutomatically;
		};

		const settleModuleClass = function(request, entry) {
			if (entry && entry.class) {
				request.resolve(entry.class);
			} else {
				request.reject(new Error('404 Module not found'));
			}
		};

		let resolveModuleClasses;
		resolveModuleClasses = function() {
			for (var i = 0; i <= modClassPos; i++) {
				var mc = modClass[i];
				for (var j = 0; j < modClassQueue.length; j++) {
					var mcq = modClassQueue[j];

					if (mcq.name === mc.name) {
						modClassQueue.splice(j, 1);
						setTimeout(() => {
							if (i === modClassPos) {
								modClassPos++;
							}

							settleModuleClass(mcq, mc);
							resolveModuleClasses();
						}, 0);
						return;
					}
				}
			}
		};

		// Resolves a single module class by name
		const resolveModuleClass = function(name) {
			const index = modClassQueue.findIndex(request => request.name === name);
			assert.ok(index !== -1, `No pending module class lookup for ${name}`);
			const [ request ] = modClassQueue.splice(index, 1);
			settleModuleClass(request, modClass.find(entry => entry.name === name));
		};

		const getModuleClass = function(name) {
			return new Promise((resolve, reject) => {
				modClassQueue.push({ name, resolve, reject });
				if (autoResolve) {
					resolveModuleClasses();
				}
			});
		};

		const createModule = function(name, require, constructorEx = null, initEx = null) {
			mod[name] = null;

			return function(app, params) {
				if (mod[name] && mod[name].state !== 'disposed' && mod[name].state !== 'created') {
					let err = "instance [" + name + "] is already created with state: " + mod[name].state;
					console.error(err);
					throw new Error(err);
				}

				mod[name] = this;
				insts.push(this);

				this.state = 'created';
				this.name = name;
				this.require = require;
				this.disposeCalled = false;
				this.initCalled = false;
				this.module = null;
				this.disposeCallCount = 0;
				this.initCallCount = 0;

				this.dispose = () => {
					this.disposeCalled = true;
					this.state = 'disposed';
					this.disposeCallCount++;
				};

				this.init = module => {
					this.state = 'active';
					this.module = module;

					this.initCalled = true;
					this.initCallCount++;

					if (initEx) {
						throw initEx;
					}
				};

				if (constructorEx) {
					throw constructorEx;
				}

				if (require) {
					app.require(require, module => this.init(module));
				} else {
					this.state = 'active';
				}
			};
		};

		const verifyModules = function(active) {
			// Check active count
			let activeCount = 0;

			for (let k in mod) {
				let m = mod[k];

				if (m && m.state === 'active') {
					// Expect the active module to actually be active.
					assert.ok(active.includes(k));
					activeCount++;
				}
			}
			// Expect number of active modules to equal the ones sent to the module.
			assert.strictEqual(active.length, activeCount);

			for (let inst of insts) {
				if (inst.state === 'created') continue;
				if (inst.state === 'disposed') {
					// Expect module only to have been disposed once
					assert.strictEqual(inst.disposeCallCount, 1);
				}

				if (inst.require) {
					// Expect init method to only have been called once
					assert.strictEqual(inst.initCallCount, 1);
					// Expect the number of modules equal the number of modules that was required.
					assert.strictEqual(Object.keys(inst.module).length, inst.require.length);
					// Expect the modules provided to the init method to equal the ones required.
					for (let r of inst.require) {
						assert.ok(Object.hasOwn(inst.module, r));
						assert.strictEqual(inst.module[r].name, r);
					}
				}
			}
		};

		mod = {};
		insts = [];
		modClass = [];
		modClassQueue = [];
		modClassPos = 0;

		app = new App({
			active: { active: "true" },
			inactive: { active: false },
			inactive0: { active: 0 },
			inactiveString0: { active: "0" },
			inactiveStringFalse: { active: "False" },
			inactiveStringNO: { active: "NO" },
		}, {
			moduleClass: getModuleClass
		});

		return {
			app,
			setModuleClasses,
			resolveModuleClasses,
			resolveModuleClass,
			getModuleClass,
			createModule,
			verifyModules
		};
	};

	describe('loadBundle', () => {

		it('loads a single module', () => {
			let { app, createModule } = getContext();
			return app.loadBundle({
				a: createModule('a')
			}).then(result => {
				assert.strictEqual(result.errors, null);
				assert.strictEqual(result.modules.a.name, 'a');
			});
		});

		it('loads multiple modules', () => {
			let { app, createModule, verifyModules } = getContext();
			return app.loadBundle({
				a: createModule('a'),
				b: createModule('b'),
				c: createModule('c')
			}).then(result => {
				assert.strictEqual(result.errors, null);
				assert.strictEqual(result.modules.a.name, 'a');
				assert.strictEqual(result.modules.b.name, 'b');
				assert.strictEqual(result.modules.c.name, 'c');

				verifyModules([ 'a', 'b', 'c' ]);
			});
		});

		it('retries blocked consumers when a later bundle supplies a missing class', t => {
			const app = new App();
			const init = t.mock.fn();
			return app.loadBundle({
				consumer: function(app) {
					app.require('dependency', init);
				}
			}).then(result => {
				assert.strictEqual(result.errors.consumer.blockedBy.dependency.name, 'UnavailableError');
				return app.loadBundle({ dependency: class {} });
			}).then(result => {
				assert.strictEqual(result.errors, null);
				assert.deepStrictEqual(Object.keys(result.modules), [ 'dependency' ]);
				assert.strictEqual(init.mock.callCount(), 1);
				assert.strictEqual(init.mock.calls[0].arguments[0].dependency, result.modules.dependency);
				assert.ok(app.getModule('consumer'));
			});
		});

		it('reports a dependency deactivated by a retried consumer', () => {
			const app = new App();
			return app.loadBundle({
				consumer: function(app) {
					app.require('dependency', () => app.deactivate('dependency'));
				}
			}).then(() => app.loadBundle({ dependency: class {} }))
				.then(result => {
					assert.strictEqual(app.getModule('dependency'), undefined);
					assert.deepStrictEqual(result.modules, {});
					assert.deepStrictEqual(Object.keys(result.errors), [ 'dependency' ]);
					assert.strictEqual(result.errors.dependency.name, 'DeactivatedError');
				});
		});

		it('keeps an implicit dependency shared by a blocked retry and a slower bundle module', t => {
			const { app, setModuleClasses, createModule, verifyModules } = getContext();
			const shared = t.mock.fn(createModule('shared'));
			setModuleClasses([
				{ name: 'base', class: null },
				{ name: 'shared', class: shared },
				{ name: 'helper', class: createModule('helper', [ 'shared' ]) }
			]);

			return app.loadBundle({
				inactive: createModule('inactive'),
				consumer: createModule('consumer', [ 'base', 'shared', 'inactive' ])
			}).then(() => {
				assert.strictEqual(shared.mock.callCount(), 1);
				assert.strictEqual(app.getModule('shared'), undefined);
				return app.loadBundle({
					base: createModule('base'),
					other: createModule('other', [ 'helper' ])
				});
			}).then(result => {
				assert.strictEqual(result.errors, null);
				assert.strictEqual(shared.mock.callCount(), 2);
				verifyModules([ 'base', 'other', 'helper', 'shared' ]);
			});
		});

		it('retries a shared consumer once when several missing classes arrive together', t => {
			const app = new App();
			const init = t.mock.fn();
			const consumer = t.mock.fn(function(app) {
				app.require([ 'a', 'b' ], init);
			});
			return app.loadBundle({ consumer }).then(() => {
				const bundle = { a: class {}, b: class {} };
				assert.throws(() => app.loadBundle({ a: bundle.a, consumer }), /already in cache/);
				return app.loadBundle(bundle);
			}).then(result => {
				assert.strictEqual(result.errors, null);
				assert.strictEqual(consumer.mock.callCount(), 2);
				assert.strictEqual(init.mock.callCount(), 1);
				assert.deepStrictEqual(init.mock.calls[0].arguments[0], result.modules);
			});
		});

		it('recovers through an implicit dependency and reports only remaining blockers', t => {
			const init = t.mock.fn();
			const helper = function(app) {
				app.require([ 'a', 'b' ], modules => { this.modules = modules; });
			};
			const app = new App(null, {
				moduleClass: name => name === 'helper' ? Promise.resolve(helper) : Promise.reject(new Error('Missing class'))
			});
			return app.loadBundle({
				consumer: function(app) {
					app.require('helper', init);
				}
			}).then(() => app.loadBundle({ a: class {} }))
				.then(result => {
					assert.strictEqual(result.errors, null);
					assert.strictEqual(init.mock.callCount(), 0);
					return app.loadModules([ 'consumer' ]);
				}).then(result => {
					const blockers = result.errors.consumer.blockedBy.helper.blockedBy;
					assert.deepStrictEqual(Object.keys(blockers), [ 'b' ]);
					return app.loadBundle({ b: class {} });
				}).then(result => {
					assert.strictEqual(result.errors, null);
					assert.strictEqual(init.mock.callCount(), 1);
					const modules = init.mock.calls[0].arguments[0].helper.modules;
					assert.strictEqual(modules.a, app.getModule('a'));
					assert.strictEqual(modules.b, result.modules.b);
				});
		});

		it('respects disabled modules when supplying a previously missing class', () => {
			const app = new App({ dependency: { active: false }});
			return app.loadModules([ 'dependency' ]).then(result => {
				assert.strictEqual(result.errors.dependency.name, 'UnavailableError');
				return app.loadBundle({ dependency: class {} });
			}).then(result => {
				assert.strictEqual(result.errors.dependency.name, 'DeactivatedError');
				assert.strictEqual(app.getModule('dependency'), undefined);
				return app.activate('dependency');
			}).then(instance => {
				assert.ok(instance);
			});
		});

		it('loads multiple modules in require chain', () => {
			let { app, createModule, verifyModules } = getContext();
			return app.loadBundle({
				a: createModule('a'),
				b: createModule('b', [ 'a' ]),
				c: createModule('c', [ 'b' ])
			}).then(result => {
				assert.strictEqual(result.errors, null);
				assert.strictEqual(result.modules.a.name, 'a');
				assert.strictEqual(result.modules.b.name, 'b');
				assert.strictEqual(result.modules.c.name, 'c');
				verifyModules([ 'a', 'b', 'c' ]);
			});
		});

		it('loads a single module with empty require array', () => {
			let { app, createModule } = getContext();
			return app.loadBundle({
				a: createModule('a', [])
			}).then(result => {
				assert.strictEqual(result.errors, null);
				assert.deepStrictEqual(result.modules.a.module, {});
			});
		});

		it('loads multiple modules in reversed require chain', () => {
			let { app, createModule, verifyModules } = getContext();
			return app.loadBundle({
				a: createModule('a', [ 'b' ]),
				b: createModule('b', [ 'c' ]),
				c: createModule('c')
			}).then(result => {
				assert.strictEqual(result.errors, null);
				assert.strictEqual(result.modules.c.name, 'c');
				assert.strictEqual(result.modules.b.name, 'b');
				assert.strictEqual(result.modules.a.name, 'a');
				verifyModules([ 'a', 'b', 'c' ]);
			});
		});

		it('loads multiple modules in require diamond', () => {
			let { app, createModule, verifyModules } = getContext();
			return app.loadBundle({
				a: createModule('a'),
				b: createModule('b', [ 'a' ]),
				c: createModule('c', [ 'a' ]),
				d: createModule('d', [ 'b', 'c' ])
			}).then(result => {
				assert.strictEqual(result.errors, null);
				assert.strictEqual(result.modules.a.name, 'a');
				assert.strictEqual(result.modules.b.name, 'b');
				assert.strictEqual(result.modules.c.name, 'c');
				assert.strictEqual(result.modules.d.name, 'd');
				verifyModules([ 'a', 'b', 'c', 'd' ]);
			});
		});

		it("doesn't load module deactivated by active flag set to false in param", () => {
			let { app, createModule, verifyModules } = getContext();
			return app.loadBundle({
				active: createModule('active'),
				inactive: createModule('inactive'),
				inactive0: createModule('inactive0'),
				inactiveString0: createModule('inactiveString0'),
				inactiveStringFalse: createModule('inactiveStringFalse'),
				inactiveStringNO: createModule('inactiveStringNO'),
				b: createModule('b')
			}).then(result => {
				assert.notStrictEqual(result.errors, null);
				assert.strictEqual(Object.keys(result.errors).length, 5);
				assert.strictEqual(result.errors.inactive.name, 'DeactivatedError');
				assert.strictEqual(result.errors.inactive0.name, 'DeactivatedError');
				assert.strictEqual(result.errors.inactiveString0.name, 'DeactivatedError');
				assert.strictEqual(result.errors.inactiveStringFalse.name, 'DeactivatedError');
				assert.strictEqual(result.errors.inactiveStringNO.name, 'DeactivatedError');
				verifyModules([ 'active', 'b' ]);
			});
		});

		it("loads doesn't load module that throws exception, but loads the others", () => {
			let { app, createModule, verifyModules } = getContext();
			return app.loadBundle({
				a: createModule('a', null, new Error("Constructor error")),
				b: createModule('b', null, "Constructor throw"),
				c: createModule('c')
			}).then(result => {
				assert.notStrictEqual(result.errors, null);
				assert.strictEqual(Object.keys(result.errors).length, 2);
				assert.strictEqual(result.errors.a.name, 'UnknownError');
				assert.strictEqual(result.errors.b.name, 'UnknownError');
				verifyModules([ 'c' ]);
			});
		});

		it("discards a failed constructor's require callback and dependencies", t => {
			let { app, createModule } = getContext();
			const init = t.mock.fn();
			return app.loadBundle({
				dependency: createModule('dependency'),
				broken: class {
					constructor(app) {
						app.require([ 'dependency' ], init);
						throw new Error('Constructor error');
					}
				},
				other: createModule('other')
			}).then(result => {
				assert.strictEqual(result.errors.broken.name, 'UnknownError');
				assert.ok(result.modules.other);
				assert.strictEqual(init.mock.callCount(), 0);
				app.deactivate('dependency');
				assert.strictEqual(app.getModule('other'), result.modules.other);
			});
		});

		// Disabled because App rethrows the callback error on a later timer.
		// it("loads loads modules that throws an exception in the require callback, deferring the exception", () => {
		// 	let { app, createModule, verifyModules } = getContext();
		// 	return app.loadBundle({
		// 		a: createModule('a'),
		// 		b: createModule('b', [ 'a' ], null, new Error("Init error"))
		// 	}).then(result => {
		// 		assert.strictEqual(result.errors, null);
		// 		verifyModules([ 'a', 'b' ]);
		// 	});
		// });

		it("doesn't load module blocked by deactivated module", () => {
			let { app, createModule, verifyModules } = getContext();
			return app.loadBundle({
				inactive: createModule('inactive'),
				b: createModule('b', [ 'inactive' ])
			}).then(result => {
				assert.notStrictEqual(result.errors, null);
				assert.strictEqual(Object.keys(result.errors).length, 2);
				assert.strictEqual(result.errors.inactive.name, 'DeactivatedError');
				assert.strictEqual(result.errors.b.name, 'BlockedError');
				assert.strictEqual(Object.keys(result.errors.b.blockedBy).length, 1);
				assert.ok(Object.hasOwn(result.errors.b.blockedBy, 'inactive'));
				verifyModules([]);
			});
		});

		it("sets multiple blockedBy errors when blocked in require diamond", () => {
			let { app, createModule, verifyModules } = getContext();
			return app.loadBundle({
				inactive: createModule('inactive'),
				b: createModule('b', [ 'inactive' ]),
				c: createModule('c', [ 'inactive' ]),
				d: createModule('d', [ 'b', 'c' ])
			}).then(result => {
				assert.notStrictEqual(result.errors, null);
				assert.strictEqual(Object.keys(result.errors).length, 4);
				assert.strictEqual(Object.keys(result.errors.d.blockedBy).length, 2);
				assert.ok(Object.hasOwn(result.errors.d.blockedBy, 'b'));
				assert.ok(Object.hasOwn(result.errors.d.blockedBy, 'c'));
				verifyModules([]);
			});
		});

		it("gives error on circular dependencies", () => {
			let { app, createModule, verifyModules } = getContext();
			return app.loadBundle({
				ca: createModule('ca', [ 'cc' ]),
				cb: createModule('cb', [ 'ca' ]),
				cc: createModule('cc', [ 'cb' ])
			}).then(result => {
				assert.notStrictEqual(result.errors, null);
				verifyModules([]);
			});
		});

	});

	describe('moduleClassCallback', () => {

		it('resolves a mixed batch when a class lookup throws synchronously', () => {
			const failure = new Error('Lookup failed');
			class Available {}
			const app = new App(null, {
				moduleClass: name => {
					if (name === 'missing') throw failure;
					return Promise.resolve(Available);
				}
			});

			return app.loadModules([ 'missing', 'available' ]).then(result => {
				assert.strictEqual(result.errors.missing.name, 'UnavailableError');
				assert.strictEqual(result.errors.missing.internalError, failure);
				assert.ok(result.modules.available instanceof Available);
			});
		});

		for (const [ description, reason ] of [
			[ 'undefined', undefined ],
			[ 'null', null ],
			[ 'an object without a string representation', Object.create(null) ]
		]) {
			it(`resolves with an unavailable module when a lookup rejects with ${description}`, () => {
				const app = new App(null, { moduleClass: () => Promise.reject(reason) });
				return app.loadModules([ 'missing' ]).then(result => {
					assert.strictEqual(result.errors.missing.name, 'UnavailableError');
					assert.strictEqual(result.errors.missing.internalError, reason);
					assert.match(result.errors.missing.message, /missing/);
				});
			});
		}

		it('reports a failed implicit lookup as a blocker of its consumer', () => {
			const app = new App(null, { moduleClass: () => { throw new Error('Lookup failed'); } });
			return app.loadBundle({
				consumer: function(app) {
					app.require('missing', () => {});
				}
			}).then(result => {
				assert.strictEqual(result.errors.consumer.name, 'BlockedError');
				assert.strictEqual(result.errors.consumer.blockedBy.missing.name, 'UnavailableError');
			});
		});

		it("loads implicit module", () => {
			let { app, setModuleClasses, createModule, verifyModules } = getContext();
			setModuleClasses([
				{ name: 'b', class: createModule('b') }
			]);

			return app.loadBundle({
				a: createModule('a', [ 'b' ])
			}).then(result => {
				assert.strictEqual(result.errors, null);
				assert.strictEqual(result.modules.a.name, 'a');

				verifyModules([ 'a', 'b' ]);
			});
		});

		it("loads chained implicit modules", () => {
			let { app, setModuleClasses, createModule, verifyModules } = getContext();
			setModuleClasses([
				{ name: 'b', class: createModule('b', [ 'c' ]) },
				{ name: 'c', class: createModule('c') }
			]);

			return app.loadBundle({
				a: createModule('a', [ 'b' ])
			}).then(result => {
				assert.strictEqual(result.errors, null);
				assert.strictEqual(result.modules.a.name, 'a');

				verifyModules([ 'a', 'b', 'c' ]);
			});
		});

		it("blocks a module requiring an unavailable module class", () => {
			let { app, setModuleClasses, createModule, verifyModules } = getContext();
			setModuleClasses([
				{ name: 'b', class: null }
			]);

			return app.loadBundle({
				a: createModule('a', [ 'b' ])
			}).then(result => {
				assert.strictEqual(Object.keys(result.errors).length, 1);
				assert.strictEqual(result.errors.a.name, 'BlockedError');
				assert.ok(Object.hasOwn(result.errors.a.blockedBy, 'b'));
				assert.strictEqual(result.errors.a.blockedBy.b.name, 'UnavailableError');

				verifyModules([]);
			});
		});

		it("unloads an implicitly loaded module without dependants", () => {
			let { app, setModuleClasses, createModule, verifyModules } = getContext();
			setModuleClasses([
				{ name: 'b', class: createModule('b') },
				{ name: 'c', class: null }
			]);

			return app.loadBundle({
				a: createModule('a', [ 'b', 'c' ])
			}).then(result => {
				assert.notStrictEqual(result.errors, null);
				assert.strictEqual(Object.keys(result.errors).length, 1);
				assert.strictEqual(result.errors.a.name, 'BlockedError');
				assert.strictEqual(Object.keys(result.errors.a.blockedBy).length, 1);
				assert.ok(Object.hasOwn(result.errors.a.blockedBy, 'c'));
				assert.strictEqual(result.errors.a.blockedBy.c.name, 'UnavailableError');
				verifyModules([]);
			});
		});

		it('resolves a blocked load and cleans remaining implicit modules when dispose throws', t => {
			const log = t.mock.method(console, 'error', () => {});
			const failure = new Error('Failed to dispose');
			const { app, setModuleClasses, createModule, verifyModules } = getContext();
			setModuleClasses([
				{ name: 'broken', class: class { dispose() { throw failure; } } },
				{ name: 'helper', class: createModule('helper') },
				{ name: 'missing', class: null }
			]);

			return app.loadBundle({
				consumer: createModule('consumer', [ 'broken', 'helper', 'missing' ]),
				other: createModule('other')
			}).then(result => {
				assert.strictEqual(result.errors.consumer.blockedBy.missing.name, 'UnavailableError');
				assert.ok(result.modules.other);
				assert.strictEqual(app.getModule('broken'), undefined);
				verifyModules([ 'other' ]);
				assert.strictEqual(log.mock.callCount(), 1);
				assert.strictEqual(log.mock.calls[0].arguments[1], failure);
			});
		});

		it("keeps an exlicitly loaded module without dependants", () => {
			let { app, setModuleClasses, createModule, verifyModules } = getContext();
			setModuleClasses([
				{ name: 'c', class: null }
			]);

			return app.loadBundle({
				a: createModule('a', [ 'b', 'c' ]),
				b: createModule('b')
			}).then(result => {
				assert.notStrictEqual(result.errors, null);
				assert.strictEqual(Object.keys(result.errors).length, 1);
				assert.strictEqual(result.errors.a.name, 'BlockedError');
				verifyModules([ 'b' ]);
			});
		});

		it("loads complex require chains", () => {
			let { app, setModuleClasses, createModule, verifyModules } = getContext();
			setModuleClasses([
				{ name: 'd', class: createModule('d', [ 'c' ]) },
				{ name: 'c', class: createModule('c') }
			]);

			return app.loadBundle({
				a: createModule('a', [ 'c' ]),
				b: createModule('b', [ 'd' ])
			}).then(result => {
				assert.strictEqual(result.errors, null);
				verifyModules([ 'a', 'b', 'c', 'd' ]);
			});
		});

		it("gives error on circular dependencies with implicitly loaded module", () => {
			let { app, setModuleClasses, createModule, verifyModules } = getContext();
			setModuleClasses([
				{ name: 'cc', class: createModule('cc', [ 'ca', 'cb' ]) }
			]);

			return app.loadBundle({
				ca: createModule('ca', [ 'cb' ]),
				cb: createModule('cb', [ 'cc' ])
			}).then(result => {
				assert.notStrictEqual(result.errors, null);
				verifyModules([]);
			});
		});

		it("loads bundle with dependency on delayed module class resolve", () => {
			let { app, setModuleClasses, createModule, verifyModules } = getContext();
			setModuleClasses([
				{ name: 'b', class: createModule('b') }
			], true);

			return app.loadBundle({
				a: createModule('a', [ 'b' ])
			}).then(result => {
				assert.strictEqual(result.errors, null);
				verifyModules([ 'a', 'b' ]);
			});
		});

		it("loads bundle dependant on another bundle awaiting module class", () => {
			let { app, setModuleClasses, createModule, verifyModules, resolveModuleClass } = getContext();
			setModuleClasses([
				{ name: 'c', class: createModule('c') }
			], false);

			let promises = [];
			promises.push(app.loadBundle({
				a: createModule('a', [ 'c' ])
			}));
			promises.push(app.loadBundle({
				b: createModule('b', [ 'a' ])
			}));

			return Promise.resolve().then(() => {
				resolveModuleClass('c');
				return Promise.all(promises);
			}).then(result => {
				assert.strictEqual(result[0].errors, null);
				assert.strictEqual(result[1].errors, null);
				verifyModules([ 'a', 'b', 'c' ]);
			});
		});

		it("loads two bundles with shared implicit dependencies in the order they resolve", () => {
			let { app, setModuleClasses, createModule, verifyModules, resolveModuleClass } = getContext();
			setModuleClasses([
				{ name: 'c', class: createModule('c') },
				{ name: 'd', class: createModule('d') }
			], false);

			let promises = [];
			promises.push(app.loadBundle({
				a: createModule('a', [ 'c', 'd' ])
			}));
			promises.push(app.loadBundle({
				b: createModule('b', [ 'c' ])
			}));

			return Promise.resolve().then(() => {
				resolveModuleClass('c');
				return promises[1];
			}).then((result) => {
				assert.strictEqual(result.errors, null);
				verifyModules([ 'b', 'c' ]);

				resolveModuleClass('d');
				return promises[0];
			}).then((result) => {
				assert.strictEqual(result.errors, null);
				verifyModules([ 'a', 'b', 'c', 'd' ]);
			});
		});

		it("doesn't clean implicit module when one of two dependants in separate bundles fails to load", () => {
			let { app, setModuleClasses, createModule, verifyModules, resolveModuleClass } = getContext();
			setModuleClasses([
				{ name: 'c', class: createModule('c') },
				{ name: 'd', class: null },
				{ name: 'e', class: createModule('e') },
			], false);

			let promises = [];
			promises.push(app.loadBundle({
				a: createModule('a', [ 'c', 'd' ])
			}));
			promises.push(app.loadBundle({
				b: createModule('b', [ 'c', 'e' ])
			}));

			return Promise.resolve().then(() => {
				resolveModuleClass('c');
				resolveModuleClass('d');
				return promises[0];
			}).then(result => {
				assert.strictEqual(result.errors.a.blockedBy.d.name, 'UnavailableError');
				verifyModules([ 'c' ]);

				resolveModuleClass('e');
				return promises[1];
			}).then(result => {
				assert.strictEqual(result.errors, null);
				verifyModules([ 'b', 'c', 'e' ]);
			});
		});

		it("reloads implicit module after having been previously cleaned up", () => {
			let { app, setModuleClasses, createModule, verifyModules } = getContext();
			setModuleClasses([
				{ name: 'c', class: createModule('c') },
				{ name: 'd', class: null }
			]);

			return app.loadBundle({
				a: createModule('a', [ 'c', 'd' ])
			}).then(result => {
				assert.notStrictEqual(result.errors, null);
				verifyModules([]);

				return app.loadBundle({
					b: createModule('b', [ 'c' ])
				});
			}).then(result => {
				assert.strictEqual(result.errors, null);
				verifyModules([ 'b', 'c' ]);
			});
		});

	});

	describe('require', () => {

		it("rejects a second require instead of replacing the first dependency", t => {
			const app = new App();
			const init = t.mock.fn();
			return app.loadBundle({
				available: class {},
				consumer: function(app) {
					app.require([ 'missing' ], init);
					app.require('available', init);
				}
			}).then(result => {
				assert.ok(result.errors && result.errors.consumer);
				assert.strictEqual(result.errors.consumer.name, 'UnknownError');
				assert.match(result.errors.consumer.error.message, /only be called once/);
				assert.strictEqual(init.mock.callCount(), 0);
				assert.strictEqual(app.getModule('consumer'), undefined);
			});
		});

		it("preserves the first request when the constructor catches a duplicate call", t => {
			const app = new App();
			const init = t.mock.fn();
			return app.loadBundle({
				dependency: class {},
				consumer: function(app) {
					app.require('dependency', init);
					assert.throws(() => app.require([], init), /only be called once/);
				}
			}).then(result => {
				assert.strictEqual(result.errors, null);
				assert.strictEqual(init.mock.callCount(), 1);
				assert.strictEqual(init.mock.calls[0].arguments[0].dependency, result.modules.dependency);
			});
		});

		it("counts an empty require before invoking its immediate callback", () => {
			const app = new App();
			return app.loadBundle({
				consumer: function(app) {
					app.require([], () => {
						assert.throws(() => app.require([], () => {}), /only be called once/);
					});
				}
			}).then(result => {
				assert.strictEqual(result.errors, null);
			});
		});

		it("rejects direct calls after a constructor throws", () => {
			let { app, createModule } = getContext();
			return app.loadBundle({
				broken: createModule('broken', null, new Error('Constructor error'))
			}).then(() => {
				assert.throws(() => app.require([ 'a' ], () => {}), /constructor/);
			});
		});

		it("throws an error when called directly", t => {
			let { app, setModuleClasses, createModule } = getContext();
			setModuleClasses([
				{ name: 'a', class: createModule('a') }
			]);
			const spy = t.mock.fn();
			assert.throws(() => app.require([ 'a' ], spy));
			assert.strictEqual(spy.mock.callCount(), 0);
		});

	});

	describe('activate', () => {

		for (const longerBranch of [ false, true ]) {
			it(`reloads a shared dependant once per activation with ${longerBranch ? 'unequal' : 'equal'} branch lengths`, t => {
				const { app, createModule } = getContext();
				const init = t.mock.fn();
				const shared = t.mock.fn(function(app) {
					app.require([ 'left', 'right' ], init);
				});
				const bundle = {
					base: createModule('base'),
					left: createModule('left', [ 'base' ]),
					right: createModule('right', [ longerBranch ? 'second' : 'base' ]),
					shared
				};
				if (longerBranch) {
					bundle.first = createModule('first', [ 'base' ]);
					bundle.second = createModule('second', [ 'first' ]);
				}

				const reactivate = count => {
					app.deactivate('base');
					assert.strictEqual(app.getModule('shared'), undefined);
					return app.activate('base').then(() => {
						assert.strictEqual(shared.mock.callCount(), count);
						assert.strictEqual(init.mock.callCount(), count);
						assert.strictEqual(app.getModule('shared'), shared.mock.calls[count - 1].this);
						const deps = init.mock.calls[count - 1].arguments[0];
						assert.strictEqual(deps.left, app.getModule('left'));
						assert.strictEqual(deps.right, app.getModule('right'));
					});
				};

				return app.loadBundle(bundle)
					.then(() => reactivate(2))
					.then(() => reactivate(3));
			});
		}

		it("shares implicit instances between dependency loading and reactivation", t => {
			const registrations = new Set();
			const tracked = requires => t.mock.fn(function(app) {
				app.require(requires, modules => {
					this.modules = modules;
					registrations.add(this);
				});
				this.dispose = () => registrations.delete(this);
			});
			const implicit = {
				right: tracked([ 'base' ]),
				shared: tracked([ 'left', 'right' ])
			};
			const consumer = tracked([ 'right', 'shared' ]);
			const app = new App(null, { moduleClass: name => Promise.resolve(implicit[name]) });

			return app.loadBundle({
				base: class {},
				left: tracked([ 'base' ]),
				consumer
			}).then(() => {
				assert.strictEqual(registrations.size, 4);
				app.deactivate('base');
				assert.strictEqual(registrations.size, 0);
				return app.activate('base');
			}).then(() => {
				assert.strictEqual(implicit.shared.mock.callCount(), 2);
				assert.strictEqual(consumer.mock.callCount(), 2);
				assert.strictEqual(registrations.size, 4);
				const modules = app.getModule('consumer').modules;
				assert.strictEqual(modules.shared, app.getModule('shared'));
				assert.strictEqual(modules.right, app.getModule('right'));
				assert.strictEqual(modules.shared.modules.right, modules.right);
				app.deactivate('base');
				assert.strictEqual(registrations.size, 0);
				return app.activate('base');
			}).then(() => {
				app.deactivate('consumer');
				assert.strictEqual(app.getModule('shared'), undefined);
				assert.strictEqual(app.getModule('right'), undefined);
				assert.deepStrictEqual(registrations, new Set([ app.getModule('left') ]));
			});
		});

		it("waits for the current dependency instance when activations overlap", t => {
			const app = new App({ a: { active: false }, b: { active: false }});
			const init = t.mock.fn();
			return app.loadBundle({
				a: class {},
				b: class {},
				c: function(app) {
					app.require([ 'b' ], () => { this.ready = true; });
				},
				d: function(app) {
					app.require([ 'a', 'c' ], ({ c }) => init(c, c && c.ready));
				}
			}).then(() => {
				const first = app.activate('a');
				// Let d request the old, blocked c just before b starts reloading c.
				const second = Promise.resolve().then(() => {}).then(() => app.activate('b'));
				return Promise.all([ first, second ]);
			}).then(() => {
				assert.strictEqual(init.mock.callCount(), 1);
				assert.strictEqual(init.mock.calls[0].arguments[0], app.getModule('c'));
				assert.strictEqual(init.mock.calls[0].arguments[1], true);
			});
		});

		it("reaches blocked consumers through a helper another activation is loading", t => {
			const { createModule } = getContext();
			const helper = t.mock.fn(createModule('helper', [ 'b' ]));
			const app = new App(null, { moduleClass: () => Promise.resolve(helper) });
			return app.loadBundle({
				a: createModule('a'),
				b: createModule('b', [ 'a' ]),
				c: createModule('c', [ 'helper' ]),
				d: createModule('d', [ 'a', 'helper' ])
			}).then(() => {
				app.deactivate('a');
				app.deactivate('b');
				return Promise.all([ app.activate('a'), app.activate('b') ]);
			}).then(() => {
				assert.strictEqual(helper.mock.callCount(), 2);
				assert.ok(app.getModule('helper'));
				assert.strictEqual(app.getModule('c').module.helper, app.getModule('helper'));
				assert.strictEqual(app.getModule('d').module.helper, app.getModule('helper'));
			});
		});

		it("leaves a deactivated consumer and its unused implicit dependency unloaded", t => {
			const helper = t.mock.fn(function(app) {
				app.require([ 'base' ], () => {});
			});
			const app = new App(null, { moduleClass: () => Promise.resolve(helper) });
			const consumer = t.mock.fn(function(app) {
				app.require([ 'helper' ], modules => { this.helper = modules.helper; });
			});
			return app.loadBundle({ base: class {}, consumer }).then(() => {
				app.deactivate('base');
				app.deactivate('consumer');
				return app.activate('base');
			}).then(() => {
				assert.strictEqual(app.getModule('consumer'), undefined);
				assert.strictEqual(app.getModule('helper'), undefined);
				assert.strictEqual(consumer.mock.callCount(), 1);
				assert.strictEqual(helper.mock.callCount(), 1);
				return app.activate('consumer');
			}).then(instance => {
				assert.ok(instance.helper);
				assert.strictEqual(instance.helper, app.getModule('helper'));
				assert.strictEqual(helper.mock.callCount(), 2);
			});
		});

		it("skips an implicit dependency a reactivated consumer no longer requests", t => {
			let requires = [ 'base', 'helper' ];
			const helper = t.mock.fn(function() {});
			const app = new App(null, { moduleClass: () => Promise.resolve(helper) });
			return app.loadBundle({
				base: class {},
				consumer: function(app) {
					app.require(requires, () => {});
				}
			}).then(() => {
				assert.ok(app.getModule('helper'));
				app.deactivate('base');
				requires = [ 'base' ];
				return app.activate('base');
			}).then(() => {
				assert.ok(app.getModule('consumer'));
				assert.strictEqual(app.getModule('helper'), undefined);
				assert.strictEqual(helper.mock.callCount(), 1);
			});
		});

		it("replaces previous dependency links when the constructor changes its requirements", () => {
			const app = new App();
			let dependency = 'first';
			return app.loadBundle({
				first: class {},
				second: class {},
				consumer: function(app) {
					app.require(dependency, modules => { this.source = modules[dependency]; });
				}
			}).then(() => {
				assert.strictEqual(app.getModule('consumer').source, app.getModule('first'));
				app.deactivate('consumer');
				dependency = 'second';
				return app.activate('consumer');
			}).then(consumer => {
				assert.strictEqual(consumer.source, app.getModule('second'));
				app.deactivate('first');
				assert.strictEqual(app.getModule('consumer'), consumer);
				app.deactivate('second');
				assert.strictEqual(app.getModule('consumer'), undefined);
			});
		});

		it("reuses a nested implicit dependency when the shorter branch stays blocked", t => {
			const { createModule } = getContext();
			const shared = t.mock.fn(function() {});
			const implicit = { shared };
			let previous = 'shared';
			for (let i = 0; i < 8; i++) {
				const name = 'step' + i;
				implicit[name] = createModule(name, [ previous ]);
				previous = name;
			}
			const app = new App({ blocker: { active: false }}, {
				moduleClass: name => Promise.resolve(implicit[name])
			});
			return app.loadBundle({
				base: class {},
				blocker: class {},
				short: createModule('short', [ 'base', 'shared', 'blocker' ]),
				long: createModule('long', [ 'base', previous ])
			}).then(() => {
				assert.ok(app.getModule('long'));
				app.deactivate('base');
				assert.strictEqual(app.getModule('shared'), undefined);
				const count = shared.mock.callCount();
				return app.activate('base').then(() => {
					assert.strictEqual(shared.mock.callCount(), count + 1);
					assert.ok(app.getModule('long'));
					assert.strictEqual(app.getModule('step0').module.shared, app.getModule('shared'));
					return app.loadModules([ 'short' ]);
				});
			}).then(result => {
				assert.deepStrictEqual(Object.keys(result.errors.short.blockedBy), [ 'blocker' ]);
			});
		});

		it("reports only the remaining blockers after partial reactivation", () => {
			const app = new App({ a: { active: false }, b: { active: false }});
			const requires = names => class {
				constructor(app) {
					app.require(names, () => {});
				}
			};
			return app.loadBundle({
				a: class {},
				b: class {},
				c: requires([ 'b' ]),
				d: requires([ 'a', 'c' ])
			}).then(result => {
				assert.deepStrictEqual(Object.keys(result.errors.d.blockedBy), [ 'a', 'c' ]);
				return app.activate('a');
			}).then(() => app.loadModules([ 'd' ]))
				.then(result => {
					assert.deepStrictEqual(Object.keys(result.errors.d.blockedBy), [ 'c' ]);
					return app.activate('b');
				}).then(() => {
					assert.ok(app.getModule('d'));
				});
		});

		it("reactivates deactivated module", () => {
			let { app, createModule, verifyModules } = getContext();
			return app.loadBundle({
				inactive: createModule('inactive')
			}).then(result => app.activate('inactive')
				.then(module => {
					assert.strictEqual(module.name, 'inactive');
					verifyModules([ 'inactive' ]);
				})
			);
		});

		it("unblocks blocked modules in require chain when deactivated module is reactivated", () => {
			let { app, createModule, verifyModules } = getContext();
			return app.loadBundle({
				inactive: createModule('inactive'),
				b: createModule('b', [ 'inactive' ]),
				c: createModule('c', [ 'b' ])
			}).then(result => app.activate('inactive')
				.then(module => {
					assert.strictEqual(module.name, 'inactive');
					verifyModules([ 'inactive', 'b', 'c' ]);
				})
			);
		});

	});

	describe('deactivate', () => {

		it("ignores an older class lookup that finishes after reactivation", () => {
			const lookups = [];
			const app = new App(null, {
				moduleClass: () => new Promise(resolve => lookups.push(resolve))
			});
			class Current {}
			const first = app.loadModules([ 'example' ]);
			app.deactivate('example');
			const second = app.activate('example');
			lookups[1](Current);
			return second.then(instance => {
				assert.ok(instance instanceof Current);
				lookups[0](class Old {});
				return first;
			}).then(() => {
				app.deactivate('example');
				return app.activate('example');
			}).then(instance => {
				assert.ok(instance instanceof Current);
				assert.strictEqual(lookups.length, 2);
			});
		});

		it("discards a pending initialization if the consumer is deactivated", t => {
			const init = t.mock.fn();
			let resolveHelper;
			const app = new App(null, {
				moduleClass: () => new Promise(resolve => { resolveHelper = resolve; })
			});
			const loading = app.loadBundle({
				consumer: function(app) {
					app.require([ 'helper' ], init);
				}
			});

			return Promise.resolve().then(() => {
				app.deactivate('consumer');
				resolveHelper(class {});
				return loading;
			}).then(result => {
				assert.strictEqual(result.errors.consumer.name, 'DeactivatedError');
				assert.strictEqual(init.mock.callCount(), 0);
				assert.strictEqual(app.getModule('helper'), undefined);
				return app.activate('consumer');
			}).then(() => {
				assert.strictEqual(init.mock.callCount(), 1);
				assert.strictEqual(init.mock.calls[0].arguments[0].helper, app.getModule('helper'));
			});
		});

		it('continues deactivation and implicit cleanup when a dependant throws during disposal', t => {
			const log = t.mock.method(console, 'error', () => {});
			const { app, setModuleClasses, createModule, verifyModules } = getContext();
			setModuleClasses([{ name: 'helper', class: createModule('helper') }]);
			return app.loadBundle({
				base: createModule('base'),
				broken: createModule('broken', [ 'base', 'helper' ]),
				sibling: createModule('sibling', [ 'base' ])
			}).then(({ modules }) => {
				const dispose = modules.broken.dispose;
				modules.broken.dispose = () => {
					dispose();
					throw new Error('Failed to dispose');
				};
				app.deactivate('base');
				verifyModules([]);
				assert.strictEqual(log.mock.callCount(), 1);
				assert.match(log.mock.calls[0].arguments[0], /broken/);
				return app.activate('base');
			}).then(() => {
				verifyModules([ 'base', 'broken', 'helper', 'sibling' ]);
			});
		});

		it("unloads dependant module on deactivation", () => {
			let { app, createModule, verifyModules } = getContext();
			return app.loadBundle({
				a: createModule('a'),
				b: createModule('b', [ 'a' ])
			}).then(result => {
				app.deactivate('a');

				verifyModules([]);
			});
		});

		it("unloads diamond chained dependant modules on deactivation", () => {
			let { app, createModule, verifyModules } = getContext();
			return app.loadBundle({
				a: createModule('a'),
				b: createModule('b', [ 'a' ]),
				c: createModule('c', [ 'a' ]),
				d: createModule('d', [ 'b', 'c' ])
			}).then(result => {
				app.deactivate('a');

				verifyModules([]);
			});
		});

		it("unloads dependant module that has a loaded implicit", () => {
			let { app, setModuleClasses, createModule, verifyModules } = getContext();
			setModuleClasses([
				{ name: 'c', class: createModule('c') },
			]);
			return app.loadBundle({
				a: createModule('a'),
				b: createModule('b', [ 'a', 'c' ])
			}).then(result => {
				app.deactivate('a');

				verifyModules([]);
			});
		});

		it("unloads dependant module on deactivation, reloading only a single instance", () => {
			let { app, createModule, verifyModules } = getContext();
			return app.loadBundle({
				a: createModule('a'),
				b: createModule('b', [ 'a' ])
			}).then(result => {
				app.deactivate('b');
				return app.activate('b').then(result => {
					app.deactivate('a');
					return app.activate('a').then(result => {
						verifyModules([ 'a', 'b' ]);
					});
				});
			});
		});

	});

});
