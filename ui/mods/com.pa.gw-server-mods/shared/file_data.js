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

  function attempt() {
    return Promise.resolve(ns.manifest.load()).then(function () {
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

  // The cap covers the store read too: gw_lobby holds its config meanwhile.
  function capped(work) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        resolve({ outcome: "timeout" });
      }, CAP_MS);

      work.then(
        function (result) {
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

  // Never rejects: a layer that did not mount must not cost the battle.
  function mount(where) {
    var started = Date.now();

    return capped(attempt())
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

  ns.fileData = {
    mount: mount,
  };
})(window);
