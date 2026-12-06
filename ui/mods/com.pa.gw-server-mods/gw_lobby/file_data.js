// The connect drops the server-mod layer, and gw_lobby builds this client's
// unit specs from what it reads when the config arrives. See design.md.
(function (root) {
  var ns = root.GwServerMods || (root.GwServerMods = {});

  function report(e) {
    console.error("[GW-SM] " + ((e && (e.stack || e.message)) || e));
  }

  function hold() {
    var handlers = root.handlers;

    if (!handlers || !_.isFunction(handlers.gw_config)) {
      ns.log("gw_config handler not found; server mod file data not mounted");
      return;
    }

    var previous = handlers.gw_config;
    var ready = false;
    var held = null;
    // Started before the handler is replaced, so a failure here leaves the
    // lobby's own handler in place.
    var mounted = ns.fileData.mount("gw_lobby");

    // The lobby asks for the config every second until it mounts, so only
    // the latest copy is kept.
    handlers.gw_config = function () {
      if (ready) {
        return previous.apply(this, arguments);
      }

      held = { self: this, args: arguments };
    };

    mounted.then(function () {
      ready = true;

      if (held) {
        try {
          previous.apply(held.self, held.args);
        } catch (e) {
          report(e);
        }
      }
    });
  }

  try {
    hold();
  } catch (e) {
    report(e);
  }
})(window);
