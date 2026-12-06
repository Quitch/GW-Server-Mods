// See design.md.
(function (root) {
  var ns = root.GwServerMods || (root.GwServerMods = {});

  if (ns.fileData) {
    return;
  }

  // See design.md.
  var CAP_MS = 15000;
  var MODS_JSON = "coui://server_mods/mods.json";
  var GENERATED_SERVER_MOD = "community-mods-server";
  var HOST_LIST_ZIP = "gw-server-mods-host-server-mods.zip";
  var DOWNLOAD_POLLS = 50;
  var DOWNLOAD_POLL_MS = 100;

  // See design.md.
  function viewerOf(options) {
    return !!options.viewer || ns.manifest.viewing();
  }

  function plan(options) {
    var viewer = viewerOf(options);
    var active = ns.manifest.activeServerMods();
    var host = viewer ? ns.manifest.hostServerMods() : null;

    return {
      viewer: viewer,
      remount: viewer && !!options.remount,
      active: active,
      mods: viewer
        ? host && _.filter(active, ns.manifest.sharedWith(host))
        : active,
    };
  }

  function skipReason(planned) {
    if (!api.mods || !_.isFunction(api.mods.mountModFileData)) {
      return "mountModFileData unavailable";
    }

    if (!planned.mods) {
      return "the host's server mods are not known";
    }

    if (!planned.mods.length) {
      return "no server mods";
    }

    // See design.md.
    if (!planned.remount && planned.mods.length !== planned.active.length) {
      return "server mods the host does not list are active";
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

  function readModsJson() {
    return new Promise(function (resolve) {
      $.ajax({ url: MODS_JSON, dataType: "text", cache: false }).then(
        function (text) {
          try {
            resolve(JSON.parse(text));
          } catch (e) {
            resolve(null);
          }
        },
        function () {
          resolve(null);
        }
      );
    });
  }

  function generatedEntry(json) {
    return json && _.find(json.mods, { identifier: GENERATED_SERVER_MOD });
  }

  // See design.md.
  function mountServerZips() {
    var mgr = root.CommunityModsManager;

    if (!ns.manifest.available() || !_.isFunction(mgr.mountServerMods)) {
      return Promise.resolve();
    }

    return ns.settled([mgr.mountServerMods()]);
  }

  // See design.md.
  function hostList(json, mods) {
    var keep = _.map(mods, "rawIdentifier");
    var kept = function (identifier) {
      return _.includes(keep, identifier);
    };

    return {
      mount_order: _.filter(json.mount_order, kept),
      mods: _.filter(json.mods, function (entry) {
        return kept(entry && entry.identifier);
      }),
    };
  }

  function downloaded() {
    return new Promise(function (resolve) {
      var polls = 0;

      function retry() {
        polls += 1;

        if (polls >= DOWNLOAD_POLLS) {
          resolve(false);
        } else {
          setTimeout(poll, DOWNLOAD_POLL_MS);
        }
      }

      function check(status) {
        if (status && status.state === "complete") {
          resolve(true);
        } else {
          retry();
        }
      }

      function poll() {
        Promise.resolve(api.download.status(HOST_LIST_ZIP)).then(check, retry);
      }

      poll();
    });
  }

  function sameOrder(json, list) {
    return !!json && _.isEqual(json.mount_order, list.mount_order);
  }

  function writeHostList(list) {
    var zip = new root.JSZip();

    zip.file("mods.json", JSON.stringify(list));

    return api.download.start(
      "data:application/zip;base64," + zip.generate({ type: "base64" }),
      HOST_LIST_ZIP
    );
  }

  function mountDownloaded(done) {
    if (!done) {
      return null;
    }

    return ns
      .settled([
        api.file.zip.mount("/download/" + HOST_LIST_ZIP, "/server_mods/"),
      ])
      .then(readModsJson);
  }

  // See design.md.
  function mountHostList(list) {
    return Promise.resolve(list)
      .then(writeHostList)
      .then(downloaded)
      .then(mountDownloaded)
      .then(function (served) {
        return sameOrder(served, list);
      });
  }

  // See design.md.
  function restore(entry) {
    if (!entry) {
      return Promise.resolve();
    }

    var remounted = entry.installedPath
      ? ns.settled([
          api.file.zip.mount(
            entry.installedPath,
            entry.mountPath || "/server_mods/"
          ),
        ])
      : mountServerZips();

    return remounted.then(readModsJson).then(function (served) {
      if (!generatedEntry(served)) {
        ns.log("Community Mods' server mod list was not restored");
      }
    });
  }

  function mountedIdentifiers() {
    if (!_.isFunction(api.mods.getMounted)) {
      return Promise.resolve(null);
    }

    return Promise.resolve(api.mods.getMounted("server", true)).then(
      function (mods) {
        return _.map(mods, "identifier");
      },
      function () {
        return null;
      }
    );
  }

  // See design.md.
  function verify(expected) {
    return mountedIdentifiers().then(function (mounted) {
      if (mounted && !mounted.length) {
        return { outcome: "empty" };
      }

      if (!mounted || !expected) {
        return { outcome: "ok" };
      }

      return _.isEqual(_.sortBy(mounted), _.sortBy(expected))
        ? { outcome: "ok" }
        : { outcome: "partial", mounted: mounted, expected: expected };
    });
  }

  function call(expected) {
    return Promise.resolve(api.mods.mountModFileData()).then(
      function () {
        return verify(expected);
      },
      function () {
        return { outcome: "failed" };
      }
    );
  }

  function remountAndCall(prepared, gate) {
    if (gate.timedOut) {
      return restore(prepared.restore).then(function () {
        return { outcome: "timeout" };
      });
    }

    // See design.md.
    gate.committed = true;

    return Promise.resolve()
      .then(function () {
        return api.content.remount();
      })
      .then(
        function () {
          return call(prepared.expected);
        },
        function () {
          return { outcome: "failed" };
        }
      )
      .then(function (result) {
        return restore(prepared.restore).then(function () {
          return result;
        });
      });
  }

  function skipAfterRestore(entry) {
    return restore(entry).then(function () {
      return { skip: "the host's server mod list could not be mounted" };
    });
  }

  function prepareHostList(planned, json) {
    var list = hostList(json, planned.mods);
    var entry = generatedEntry(json);

    return mountHostList(list)
      .then(undefined, function (error) {
        ns.log("the host's server mod list was not written", {
          error: String(error),
        });

        return false;
      })
      .then(function (served) {
        return served
          ? { expected: list.mount_order, restore: entry }
          : skipAfterRestore(entry);
      });
  }

  // See design.md.
  function prepare(planned, gate) {
    return mountServerZips()
      .then(readModsJson)
      .then(function (json) {
        if (gate.timedOut) {
          return { expected: null, restore: null };
        }

        if (!generatedEntry(json)) {
          return { skip: "Community Mods' server mod list is not mounted" };
        }

        if (planned.mods.length === planned.active.length) {
          return { expected: json.mount_order, restore: null };
        }

        return prepareHostList(planned, json);
      });
  }

  function readAndCall() {
    return readModsJson().then(function (json) {
      return call(json && json.mount_order);
    });
  }

  function prepareAndCall(planned, gate) {
    return prepare(planned, gate).then(function (prepared) {
      return prepared.skip ? prepared : remountAndCall(prepared, gate);
    });
  }

  function attempt(options, gate) {
    return Promise.all([ns.manifest.load(), storeRead()]).then(function () {
      var planned = plan(options);
      var skip = skipReason(planned);

      if (skip) {
        return { skip: skip };
      }

      return planned.remount ? prepareAndCall(planned, gate) : readAndCall();
    });
  }

  function lateOutcome(result) {
    return result.skip ? "skipped" : result.outcome;
  }

  // See design.md.
  function capped(run, where) {
    return new Promise(function (resolve, reject) {
      var gate = { timedOut: false, committed: false };
      var timer = setTimeout(function () {
        if (gate.committed) {
          return;
        }

        gate.timedOut = true;
        resolve({ outcome: "timeout" });
      }, CAP_MS);

      run(gate).then(
        function (result) {
          if (gate.timedOut) {
            ns.log("server mod file data settled after the cap", {
              where: where,
              outcome: lateOutcome(result),
            });
            return;
          }

          clearTimeout(timer);
          resolve(result);
        },
        function (error) {
          if (gate.timedOut) {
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

  function report(where, started, result) {
    if (result.skip) {
      ns.log("server mod file data not mounted: " + result.skip, {
        where: where,
      });

      return false;
    }

    var detail = {
      where: where,
      outcome: result.outcome,
      ms: Date.now() - started,
    };

    if (result.mounted) {
      detail.mounted = result.mounted;
      detail.expected = result.expected;
    }

    ns.log("server mod file data mounted", detail);

    return result.outcome === "ok";
  }

  // See design.md.
  function mount(where, options) {
    var started = Date.now();
    var opts = options || {};

    return capped(function (gate) {
      return attempt(opts, gate);
    }, where)
      .then(function (result) {
        return report(where, started, result);
      })
      .then(undefined, function (error) {
        ns.log(
          "server mod file data failed " +
            ((error && (error.stack || error.message)) || error)
        );

        return false;
      });
  }

  function reportError(e) {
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
          reportError(e);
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
