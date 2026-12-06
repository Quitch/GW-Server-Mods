// See design.md.
(function (root) {
  var ns = root.GwServerMods || (root.GwServerMods = {});

  if (ns.fileData) {
    return;
  }

  // A call that never settles would hold the battle, so the wait has a cap.
  var CAP_MS = 15000;

  function skipReason() {
    if (!api.mods || !_.isFunction(api.mods.mountModFileData)) {
      return "mountModFileData unavailable";
    }

    if (!ns.manifest.gwBattle()) {
      return "not a Galactic War battle";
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

  function capped(work) {
    return new Promise(function (resolve) {
      var timer = setTimeout(function () {
        resolve("timeout");
      }, CAP_MS);

      function done(outcome) {
        clearTimeout(timer);
        resolve(outcome);
      }

      Promise.resolve(work).then(
        function () {
          done("ok");
        },
        function () {
          done("failed");
        }
      );
    });
  }

  // Never rejects: a layer that did not mount must not cost the battle.
  function mount(where) {
    var started = Date.now();

    return Promise.resolve(ns.manifest.load())
      .then(function () {
        var skip = skipReason();

        if (skip) {
          ns.log("server mod file data not mounted: " + skip, {
            where: where,
          });

          return false;
        }

        return capped(api.mods.mountModFileData()).then(function (outcome) {
          ns.log("server mod file data mounted", {
            where: where,
            outcome: outcome,
            ms: Date.now() - started,
          });

          return outcome === "ok";
        });
      })
      .then(undefined, function (error) {
        ns.log(
          "server mod file data failed " +
            ((error && (error.stack || error.message)) || error)
        );

        return false;
      });
  }

  ns.fileData = {
    mount: mount,
  };
})(window);
