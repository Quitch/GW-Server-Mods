// Identifiers and versions are normalised exactly as connect_to_game.js does.
(function (root) {
  var ns = root.GwServerMods || (root.GwServerMods = {});

  if (ns.manifest) {
    return;
  }

  // Community Mods' generated aggregate, derived from the others, so it is not
  // something a player can be missing.
  var GENERATED_SERVER_MOD = "community-mods-server";

  function normalizeIdentifier(identifier) {
    if (!_.isString(identifier)) {
      return "";
    }

    var trimmed = identifier.trim();
    if (!trimmed.length) {
      return "";
    }

    return trimmed.toLowerCase();
  }

  function normalizeVersion(version) {
    if (_.isUndefined(version) || version === null) {
      return "";
    }

    return String(version).trim();
  }

  function manager() {
    return root.CommunityModsManager;
  }

  function available() {
    var mgr = manager();

    return !!(
      mgr &&
      _.isFunction(mgr.activeServerModsToMount) &&
      _.isFunction(mgr.mountServerMods)
    );
  }

  // Community Mods is absent from gw_start, so there its own store is read
  // through the stock `db` extender. Read only, never written: the extender
  // writes back on change and creates the record when the key is missing.
  // See design.md.
  var installed = null;
  var loading = null;

  function arrayOrEmpty(mods) {
    return _.isArray(mods) ? mods : [];
  }

  function readInstalledMods() {
    if (
      typeof ko === "undefined" ||
      !root.localStorage ||
      !root.localStorage.installedModsDB
    ) {
      return Promise.resolve([]);
    }

    var store = ko.observableArray([]).extend({
      db: { local_name: "installedModsDB", db_name: "installed_mods" },
    });

    // The extender rejects `ready` when the record is missing, which is a store
    // with nothing in it rather than a failure.
    return Promise.resolve(store.ready).then(arrayOrEmpty, arrayOrEmpty);
  }

  function load() {
    if (available() || installed) {
      return Promise.resolve(true);
    }

    if (loading) {
      return loading;
    }

    loading = readInstalledMods().then(function (mods) {
      installed = _.filter(mods, function (mod) {
        return mod && mod.enabled;
      });
      loading = null;
      ns.log("installed mods read without Community Mods", {
        count: installed.length,
      });
      return true;
    });

    return loading;
  }

  function listed() {
    return available() || !!installed;
  }

  // The order Community Mods really mounts in: its "desc" sorts ascending
  // under lodash 3.9.3.
  function fallbackServerMods() {
    return _.sortByOrder(
      _.filter(installed, "context", "server"),
      "priority",
      "desc"
    );
  }

  function fallbackClientMods() {
    return _.sortBy(_.filter(installed, "context", "client"), "priority");
  }

  function describe(mod) {
    var identifier = normalizeIdentifier(mod && mod.identifier);

    return {
      identifier: identifier,
      // The gate lower-cases; the game needs the case it was installed under.
      rawIdentifier: (mod && mod.identifier) || identifier,
      displayName:
        _.isString(_.get(mod, "display_name")) && mod.display_name.length
          ? mod.display_name
          : identifier,
      version: normalizeVersion(mod && mod.version),
      installedPath: mod && mod.installedPath,
      fileSystem: !!(mod && mod.fileSystem),
      galacticWarMod: !!(mod && mod.galacticWarMod === true),
      scenes: _.isPlainObject(mod && mod.scenes) ? mod.scenes : {},
    };
  }

  function activeServerMods() {
    if (!listed()) {
      ns.alarm("cmm_unavailable", { where: "manifest.activeServerMods" });
      return [];
    }

    var records = available()
      ? manager().activeServerModsToMount()
      : fallbackServerMods();

    var described = _.map(records, describe);

    return _.filter(described, function (mod) {
      return mod.identifier.length && mod.identifier !== GENERATED_SERVER_MOD;
    });
  }

  function serverModInfo(identifier) {
    var wanted = normalizeIdentifier(identifier);

    return _.find(activeServerMods(), "identifier", wanted);
  }

  // Installed, not only enabled: stock's co-op host launch disables every
  // client mod but its required ones while it rebuilds content. See design.md.
  function installedClientMods() {
    var mgr = manager();

    if (_.isFunction(mgr.installedMods)) {
      return _.sortBy(
        _.filter(arrayOrEmpty(mgr.installedMods()), "context", "client"),
        "priority"
      );
    }

    return _.isFunction(mgr.activeInstalledClientMods)
      ? mgr.activeInstalledClientMods()
      : null;
  }

  // A faction splits its art: models in the server mod, textures in the client
  // mod it names in `companions`. `mods`, when given, limits the pairing to
  // those server mods. See design.md.
  function pairedClientMods(mods) {
    var records;
    var clientRecords;

    if (available()) {
      clientRecords = installedClientMods();
      if (!clientRecords) {
        return [];
      }
      records = manager().activeServerModsToMount();
    } else if (installed) {
      records = fallbackServerMods();
      clientRecords = fallbackClientMods();
    } else {
      return [];
    }

    if (_.isArray(mods)) {
      var kept = _.map(mods, function (mod) {
        return normalizeIdentifier(mod && mod.identifier);
      });

      records = _.filter(records, function (mod) {
        return _.includes(kept, normalizeIdentifier(mod && mod.identifier));
      });
    }

    var wanted = [];

    _.forEach(records, function (mod) {
      if (_.isArray(mod.companions)) {
        wanted = _.union(wanted, _.map(mod.companions, normalizeIdentifier));
      }
    });

    if (!wanted.length) {
      return [];
    }

    // Folder-installed mods are excluded from activeClientZipMods, and a
    // companion is just as likely to be one.
    var paired = _.filter(_.map(clientRecords, describe), function (mod) {
      return _.includes(wanted, mod.identifier);
    });

    if (paired.length !== wanted.length) {
      ns.log("companion client mods not all active", {
        wanted: wanted,
        mounted: _.map(paired, "identifier"),
      });
    }

    return paired;
  }

  // Trees the server reads alone. Anything else under pa/ - units, terrain and
  // its CSG models, effects, anim - has to be on the client too. Excluding the
  // known server-only trees rather than listing the rendered ones means an
  // unrecognised tree is treated as client-relevant: too strict, never too lax.
  var SERVER_ONLY = /^ai(_|$)/;

  // Each scene is its own page with its own copy of this module, so the answer
  // is persisted: the mount that classifies runs in one scene and the gate that
  // reads it runs in another.
  var RELEVANCE_KEY = "gw_server_mods_relevance";
  var relevance = null;

  function loadRelevance() {
    if (relevance) {
      return relevance;
    }

    try {
      relevance = JSON.parse(sessionStorage.getItem(RELEVANCE_KEY) || "{}");
    } catch (e) {
      relevance = null;
    }

    // Anything but a plain object, null and arrays included, reads as none.
    if (!_.isPlainObject(relevance)) {
      relevance = {};
    }

    return relevance;
  }

  function saveRelevance() {
    try {
      sessionStorage.setItem(RELEVANCE_KEY, JSON.stringify(loadRelevance()));
    } catch (e) {
      ns.log("server mod classification not persisted");
    }
  }

  // An unpacked mod keeps its install folder name, not its identifier.
  // Community Mods mounts a zip under the identifier's installed case, so the
  // path must use rawIdentifier; the lower-cased form is for the gate only.
  function modRoot(mod) {
    return mod.fileSystem
      ? mod.installedPath
      : "/server_mods/" + mod.rawIdentifier + "/";
  }

  function leafName(path) {
    var trimmed = String(path).replace(/\/$/, "");

    return trimmed.slice(trimmed.lastIndexOf("/") + 1);
  }

  function detectRelevance(mod) {
    function assumeRelevant() {
      // Unknown shape, so assume the client needs it.
      loadRelevance()[mod.identifier] = true;
    }

    if (!api.file || !_.isFunction(api.file.list)) {
      assumeRelevant();
      return Promise.resolve();
    }

    return Promise.resolve(api.file.list(modRoot(mod) + "pa/", false)).then(
      function (listing) {
        var entries =
          listing && listing.length ? listing : _.keys(listing || {});

        loadRelevance()[mod.identifier] = _.some(entries, function (entry) {
          return !SERVER_ONLY.test(leafName(entry));
        });
      },
      assumeRelevant
    );
  }

  function detectClientRelevance(mods) {
    return ns
      .settled(
        _.map(mods, function (mod) {
          return detectRelevance(mod);
        })
      )
      .then(saveRelevance);
  }

  // Only the mods a mount has classified as client-relevant; empty until one
  // has run.
  function clientRelevantServerMods() {
    var known = loadRelevance();

    return _.filter(activeServerMods(), function (mod) {
      return known[mod.identifier] === true;
    });
  }

  // The gate's list. Each mod is judged on its own: one no mount has
  // classified yet is required, whatever the others' state.
  function serverModsToMatch() {
    var known = loadRelevance();

    return _.filter(activeServerMods(), function (mod) {
      return known[mod.identifier] !== false;
    });
  }

  function relevanceKnown() {
    return _.keys(loadRelevance()).length > 0;
  }

  // The scene scripts the active server mods declare, keyed by scene, as
  // Community Mods' activeServerModScenes builds them for a skirmish. Persisted
  // like the classification: the battle scenes have no Community Mods and no
  // store of their own to ask.
  //
  // localStorage, not sessionStorage: sessionStorage is per panel, not per
  // process. live_game holds the key and live_game_build_bar cannot see it, and
  // the build bar is the panel that needs the list earliest - build.js reads
  // scene_mod_list["shared_build"] before the scene's own mods load. Without a
  // list in hand at that moment the read goes async and lands after the build
  // set is built, which costs a whole faction its build bar. See design.md.
  var SCENES_KEY = "gw_server_mods_scenes";
  var scenesCache = null;

  function readStoredScenes(store) {
    try {
      return JSON.parse(store.getItem(SCENES_KEY) || "null");
    } catch (e) {
      return null;
    }
  }

  function unionScenes(mods) {
    var scenes = {};

    _.forEach(mods, function (mod) {
      _.forEach(mod.scenes, function (urls, scene) {
        if (_.isArray(urls)) {
          scenes[scene] = _.union(scenes[scene] || [], urls);
        }
      });
    });

    return scenes;
  }

  // See design.md.
  var HOST_MODS_KEY = "gw_server_mods_viewer_host_mods";
  // Stock's ko session var, written as JSON.
  var ROLE_KEY = "gw_campaign_role";

  function hostMods() {
    try {
      var identifiers = JSON.parse(
        localStorage.getItem(HOST_MODS_KEY) || "null"
      );
      return _.isArray(identifiers) ? identifiers : null;
    } catch (e) {
      // An unreadable list filters nothing, which is how lists loaded before it.
      return null;
    }
  }

  function viewing() {
    try {
      return (
        JSON.parse(sessionStorage.getItem(ROLE_KEY) || "null") === "viewer"
      );
    } catch (e) {
      return false;
    }
  }

  // galacticWarMod keeps its stock meaning and always counts as shared;
  // anything else the host is not running does not. See design.md.
  function sharedWith(identifiers) {
    return function (mod) {
      return mod.galacticWarMod || _.includes(identifiers, mod.identifier);
    };
  }

  function sharedScenesMods(mods, identifiers) {
    return identifiers ? _.filter(mods, sharedWith(identifiers)) : mods;
  }

  function viewerHostMods() {
    return viewing() ? hostMods() : null;
  }

  // See design.md.
  function serverModsToMount() {
    return sharedScenesMods(activeServerMods(), viewerHostMods());
  }

  function viewingHost() {
    return viewerHostMods() !== null;
  }

  // See design.md.
  function forgetHost() {
    try {
      localStorage.removeItem(HOST_MODS_KEY);
    } catch (e) {
      ns.log("host server mods not cleared", { error: String(e) });
    }
  }

  function writeScenes(mods, identifiers) {
    scenesCache = unionScenes(sharedScenesMods(mods, identifiers));

    try {
      localStorage.setItem(SCENES_KEY, JSON.stringify(scenesCache));
    } catch (e) {
      ns.log("server mod scene list not persisted");
    }

    return scenesCache;
  }

  // An empty list is not evidence: connect_to_game mounts before Community
  // Mods has read its store, and that run must not erase what gw_play wrote.
  function rememberScenes(mods) {
    if (!mods || !mods.length) {
      return scenesCache;
    }

    return writeScenes(mods, viewerHostMods());
  }

  function forgetScenes() {
    scenesCache = null;

    try {
      localStorage.removeItem(SCENES_KEY);
      sessionStorage.removeItem(SCENES_KEY);
    } catch (e) {
      ns.log("server mod scene list not cleared", { error: String(e) });
    }
  }

  // Set by connect_to_game for a battle outside Galactic War, where Community
  // Mods loads the battle's own server mod UI. localStorage for the same reason
  // as the scene list. A mark that cannot be written or read counts as a
  // Galactic War battle, which is what every battle was before it existed.
  var NOT_GW_KEY = "gw_server_mods_not_gw_battle";

  function markBattle(gw) {
    if (!gw) {
      forgetScenes();
    }

    try {
      if (gw) {
        localStorage.removeItem(NOT_GW_KEY);
      } else {
        localStorage.removeItem(HOST_MODS_KEY);
        localStorage.setItem(NOT_GW_KEY, "true");
      }
    } catch (e) {
      ns.log("battle mark not stored", { error: String(e) });
    }
  }

  // identifiers: the host's published required list, normalised. Only a
  // viewer is asked for its manifest, so this applies before the role is set.
  function viewHost(identifiers) {
    try {
      localStorage.setItem(HOST_MODS_KEY, JSON.stringify(identifiers));
    } catch (e) {
      ns.log("host server mods not stored", { error: String(e) });
    }

    if (listed()) {
      writeScenes(activeServerMods(), identifiers);
    }
  }

  function gwBattle() {
    try {
      return localStorage.getItem(NOT_GW_KEY) !== "true";
    } catch (e) {
      return true;
    }
  }

  // localStorage first, then the sessionStorage a previous build of this mod
  // wrote, so an upgrade mid-session still finds a list.
  function storedScenes() {
    return readStoredScenes(localStorage) || readStoredScenes(sessionStorage);
  }

  function scenesStored() {
    return !!storedScenes();
  }

  function scenes(scene) {
    var active = listed()
      ? sharedScenesMods(activeServerMods(), viewerHostMods())
      : [];

    if (active.length) {
      scenesCache = unionScenes(active);
    } else if (!scenesCache) {
      scenesCache = storedScenes() || {};
    }

    return _.isUndefined(scene) ? scenesCache : scenesCache[scene] || [];
  }

  function identifiers() {
    return _.map(activeServerMods(), "identifier");
  }

  function rawIdentifiers() {
    return _.map(activeServerMods(), "rawIdentifier");
  }

  // jQuery on the way out: a caller's $.when cannot see a native promise any
  // more than an engine one. See design.md.
  ns.manifest = {
    available: available,
    load: function () {
      return ns.jq(load());
    },
    listed: listed,
    activeServerMods: activeServerMods,
    serverModsToMount: serverModsToMount,
    viewing: viewing,
    viewingHost: viewingHost,
    hostServerMods: hostMods,
    forgetHost: forgetHost,
    serverModInfo: serverModInfo,
    scenes: scenes,
    scenesStored: scenesStored,
    rememberScenes: rememberScenes,
    forgetScenes: forgetScenes,
    markBattle: markBattle,
    viewHost: viewHost,
    sharedWith: sharedWith,
    gwBattle: gwBattle,
    modRoot: modRoot,
    pairedClientMods: pairedClientMods,
    detectClientRelevance: function (mods) {
      return ns.jq(detectClientRelevance(mods));
    },
    clientRelevantServerMods: clientRelevantServerMods,
    serverModsToMatch: serverModsToMatch,
    relevanceKnown: relevanceKnown,
    identifiers: identifiers,
    rawIdentifiers: rawIdentifiers,
    normalizeIdentifier: normalizeIdentifier,
    normalizeVersion: normalizeVersion,
  };
})(window);
