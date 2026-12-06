// See design.md.
(function (root) {
  var ns = root.GwServerMods || (root.GwServerMods = {});

  if (ns.fileData) {
    return;
  }

  // See design.md.
  var CAP_MS = 15000;

  function skipReason() {
    if (!api.mods || !_.isFunction(api.mods.mountModFileData)) {
      return "mountModFileData unavailable";
    }

    var mods = ns.manifest.serverModsToMount();

    if (!mods.length) {
      return "no server mods";
    }

    // See design.md.
    if (mods.length !== ns.manifest.activeServerMods().length) {
      return "server mods the host does not run are active";
    }

    return null;
  }

  // Community Mods reads its store after the scene's scripts have run.
  function storeRead() {
    var ready = _.get(root.CommunityModsManager, "installedMods.ready");

    if (!ready || !_.isFunction(ready.then)) {
      return null;
    }

    return Promise.resolve(ready).then(_.noop, _.noop);
  }

  function attempt() {
    return Promise.all([ns.manifest.load(), storeRead()]).then(function () {
      var skip = skipReason();

      if (skip) {
        return { skip: skip };
      }

      return Promise.resolve(api.mods.mountModFileData()).then(
        function () {
          return { outcome: "ok" };
        },
        function () {
          return { outcome: "failed" };
        }
      );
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
          clearTimeout(timer);
          reject(error);
        }
      );
    });
  }

  // See design.md.
  function mount(where) {
    var started = Date.now();

    return capped(attempt(), where)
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

  // Holds a stock handler that builds this client's unit specs until the
  // layer is mounted, then passes it the latest call. See design.md.
  function hold(name, where) {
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
    var mounted = mount(where);

    handlers[name] = function () {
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

  ns.fileData = {
    mount: mount,
    hold: hold,
  };
})(window);
