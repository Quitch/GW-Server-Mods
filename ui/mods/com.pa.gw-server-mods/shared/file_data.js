// See design.md.
(function (root) {
  var ns = root.GwServerMods || (root.GwServerMods = {});

  if (ns.fileData) {
    return;
  }

  // See design.md.
  var CAP_MS = 15000;

  // See design.md.
  function hostShared(active, viewer) {
    if (!viewer) {
      return ns.manifest.serverModsToMount();
    }

    var host = ns.manifest.hostServerMods();

    return host ? _.filter(active, ns.manifest.sharedWith(host)) : null;
  }

  function skipReason(viewer) {
    if (!api.mods || !_.isFunction(api.mods.mountModFileData)) {
      return "mountModFileData unavailable";
    }

    var active = ns.manifest.activeServerMods();
    var mods = hostShared(active, viewer);

    if (!mods) {
      return "the host's server mods are not known";
    }

    if (!mods.length) {
      return "no server mods";
    }

    // See design.md.
    if (mods.length !== active.length) {
      return "server mods the host does not run are active";
    }

    return null;
  }

  // See design.md.
  function storeRead() {
    var ready = _.get(root.CommunityModsManager, "installedMods.ready");

    if (!ready || !_.isFunction(ready.then)) {
      return null;
    }

    return Promise.resolve(ready).then(_.noop, _.noop);
  }

  function call() {
    return Promise.resolve(api.mods.mountModFileData()).then(
      function () {
        return { outcome: "ok" };
      },
      function () {
        return { outcome: "failed" };
      }
    );
  }

  function attempt(viewer) {
    return Promise.all([ns.manifest.load(), storeRead()]).then(function () {
      var skip = skipReason(viewer);

      return skip ? { skip: skip } : call();
    });
  }

  // See design.md.
  function capped(work, where) {
    return new Promise(function (resolve, reject) {
      var timedOut = false;
      var timer = setTimeout(function () {
        timedOut = true;
        resolve({ outcome: "timeout" });
      }, CAP_MS);

      work.then(
        function (result) {
          if (timedOut) {
            ns.log("server mod file data settled after the cap", {
              where: where,
              outcome: result.skip ? "skipped" : result.outcome,
            });
            return;
          }

          clearTimeout(timer);
          resolve(result);
        },
        function (error) {
          if (timedOut) {
            ns.log("server mod file data settled after the cap", {
              where: where,
              outcome: "failed",
              error: String(error),
            });
            return;
          }

          clearTimeout(timer);
          reject(error);
        }
      );
    });
  }

  // See design.md.
  function mount(where, options) {
    var started = Date.now();
    var viewer = !!(options && options.viewer);

    return capped(attempt(viewer), where)
      .then(function (result) {
        if (result.skip) {
          ns.log("server mod file data not mounted: " + result.skip, {
            where: where,
          });

          return false;
        }

        ns.log("server mod file data mounted", {
          where: where,
          outcome: result.outcome,
          ms: Date.now() - started,
        });

        return result.outcome === "ok";
      })
      .then(undefined, function (error) {
        ns.log(
          "server mod file data failed " +
            ((error && (error.stack || error.message)) || error)
        );

        return false;
      });
  }

  function report(e) {
    console.error("[GW-SM] " + ((e && (e.stack || e.message)) || e));
  }

  // See design.md.
  function hold(name, where, options) {
    var handlers = root.handlers;

    if (!handlers || !_.isFunction(handlers[name])) {
      ns.log(name + " handler not found; server mod file data not mounted");
      return;
    }

    var previous = handlers[name];
    var ready = false;
    var held = null;
    // Started before the handler is replaced, so a failure here leaves the
    // stock handler in place.
    var mounted = mount(where, options);

    handlers[name] = function () {
      if (ready) {
        return previous.apply(this, arguments);
      }

      held = { self: this, args: arguments };
    };

    function release() {
      ready = true;

      if (held) {
        try {
          previous.apply(held.self, held.args);
        } catch (e) {
          report(e);
        }
      }
    }

    mounted.then(release, release);
  }

  ns.fileData = {
    mount: mount,
    hold: hold,
  };
})(window);
