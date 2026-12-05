// app/utils/index.js

// Re-export all utils from individual files.
// NOTE: formatters.js exports a class. Spreading a class yields {} (class
// methods live on the constructor), so the class itself is exported as
// `Formatters` and its statics are mirrored onto `Helpers` (services use
// either face).

const generators = require('./generators');
const validators = require('./validators');
const helpers = require('./helpers');
const Formatters = require('./formatters');
const constants = require('./constants');

class Generators {}
class Validators {}
class Helpers {};

for (const [name, fn] of Object.entries(generators)) {
  if (typeof fn === 'function') {
    Generators[name] = fn;
    module.exports[name] = fn;
  }
}
for (const [name, fn] of Object.entries(validators)) {
  if (typeof fn === 'function') {
    Validators[name] = fn;
    module.exports[name] = fn;
  }
}
for (const [name, fn] of Object.entries(helpers)) {
  if (typeof fn === 'function') {
    Helpers[name] = fn;
    module.exports[name] = fn;
  }
}

// Mirror the Formatters statics (non-enumerable, so getOwnPropertyNames) onto
// Helpers so `Helpers.formatFileSize()` etc. resolve. Existing Helpers win.
for (const name of Object.getOwnPropertyNames(Formatters)) {
  if (['length', 'prototype', 'name'].includes(name)) continue;
  if (typeof Formatters[name] !== 'function') continue;
  if (!Helpers[name]) Helpers[name] = Formatters[name].bind(Formatters);
  if (!module.exports[name]) module.exports[name] = Formatters[name].bind(Formatters);
}

module.exports.Generators = Generators;
module.exports.Validators = Validators;
module.exports.Helpers = Helpers;
module.exports.Formatters = Formatters;
module.exports.constants = constants;
Object.assign(module.exports, constants);