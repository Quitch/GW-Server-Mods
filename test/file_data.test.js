"use strict";

// shared/file_data.js and gw_lobby/file_data.js: the server-mod file data
// layer, which makes server mods win over client mods on this client as they
// do in a skirmish, and the lobby's wait for it before it builds unit specs.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const { sharedScene } = require("../scripts/lib/shared-scene.js");
const { mod } = require("../scripts/lib/fake-cmm.js");
const {
  Deferred,
  rejected,
  resolved,
} = require("../scripts/lib/fake-jquery.js");
const {
  createContext,
  fakeSessionStorage,
  flush,
  loadFile,
} = require("../scripts/lib/scene-loader.js");

const FILES = [
  "shared/promise.js",
  "shared/alarm.js",
  "shared/manifest.js",
  "shared/file_data.js",
];
const HOST = "gw_server_mods_viewer_host_mods";

function scene(options) {
  return sharedScene(
    Object.assign({ cmmOptions: { serverMods: [mod()] } }, options, {
      files: FILES,
    })
  );
}

// The detail ns.log appends to one line, as JSON after the message.
function logged(fixture, message) {
  const prefix = "[GW-SM] " + message;
  const line = fixture.console.lines.log.find((entry) =>
    entry.startsWith(prefix)
  );

  if (line === undefined) {
    return undefined;
  }

  const rest = line.slice(prefix.length).trim();
  return rest.length ? JSON.parse(rest) : {};
}

// Timers the test fires itself, so the cap needs no real wait.
function fakeTimers() {
  const pending = [];
  const cleared = [];
  return {
    pending: pending,
    cleared: cleared,
    setTimeout: (fn, ms) => {
      pending.push({ fn: fn, ms: ms });
      return pending.length;
    },
    clearTimeout: (id) => {
      cleared.push(id);
    },
  };
}

const MODS_JSON = "coui://server_mods/mods.json";
const CMS = "community-mods-server";
const CMS_ZIP = "/download/community-mods-server.zip";
const HOST_ZIP = "/download/gw-server-mods-host-server-mods.zip";
const DATA_URL = "data:application/zip;base64,";

// JSZip's surface file_data.js uses. The archive is the file map as JSON, so
// the fake download can read back what was written.
function FakeZip() {
  this.files = {};
}
FakeZip.prototype.file = function (name, data) {
  this.files[name] = data;
};
FakeZip.prototype.generate = function () {
  return Buffer.from(JSON.stringify(this.files)).toString("base64");
};

// /server_mods/ as the engine serves it, as measured in game: the zip mounted
// there last supplies mods.json, a content remount loads that file's
// mount_order, and mountModFileData mounts what the remount loaded. See
// design.md.
function engine(identifiers, options) {
  const opts = options || {};
  const cmmList = {
    mount_order: identifiers.concat([CMS]),
    mods: identifiers
      .map((identifier) => ({ identifier: identifier }))
      .concat([
        Object.assign(
          {
            identifier: CMS,
            installedPath: CMS_ZIP,
            mountPath: "/server_mods/",
          },
          opts.generated
        ),
      ]),
  };
  const zips = { [CMS_ZIP]: cmmList };
  const state = {
    served: opts.mounted === false ? null : cmmList,
    loaded: opts.loaded ? cmmList.mount_order.slice() : [],
    layer: [],
    written: [],
  };

  return {
    state: state,
    cmmList: cmmList,
    zips: zips,
    layer: () => state.layer.map((entry) => entry.identifier),
    ajax: (url) => {
      if (url !== MODS_JSON || !state.served) {
        throw new Error("404 " + url);
      }
      return JSON.stringify(state.served);
    },
    apiOptions: {
      zipMount: (path, root) => {
        if (root === "/server_mods/" && zips[path]) {
          state.served = zips[path];
        }
        return true;
      },
      remount: () => {
        state.loaded = state.served ? state.served.mount_order.slice() : [];
      },
      mountModFileData: () => {
        state.layer = state.loaded.map((id) => ({ identifier: id }));
        return opts.fileData ? opts.fileData.promise() : undefined;
      },
      getMounted: () => state.layer,
      download: {
        start: (url, file) => {
          const files = JSON.parse(
            Buffer.from(url.slice(DATA_URL.length), "base64").toString()
          );
          const list = JSON.parse(files["mods.json"]);
          zips["/download/" + file] = list;
          state.written.push(list);
          return { state: "complete" };
        },
      },
    },
    mountServerMods: () => {
      state.served = cmmList;
    },
  };
}

// The server mods every viewer test runs: one the host may not, one the host
// does in another case, and one marked galacticWarMod. Community Mods lists
// its own generated mod too.
const VIEWER_MODS = ["com.a", "Com.B", "com.gw"];

// Community Mods' store, read through the stock `db` extender when the
// manager is absent.
function fakeKo(records) {
  return {
    observableArray: () => {
      const store = () => records;
      store.extend = () => {
        store.ready = resolved(records);
        return store;
      };
      return store;
    },
  };
}

function viewerScene(hostMods, options) {
  const opts = options || {};
  const world = engine(VIEWER_MODS, opts);
  const role = opts.role === undefined ? "viewer" : opts.role;
  const fixture = scene({
    cmm: opts.cmm,
    ajax: world.ajax,
    apiOptions: Object.assign({}, world.apiOptions, opts.apiOptions),
    cmmOptions: Object.assign(
      {
        serverMods: [
          mod({ identifier: "com.a" }),
          mod({ identifier: "Com.B" }),
          mod({ identifier: "com.gw", galacticWarMod: true }),
          mod({ identifier: CMS }),
        ],
        mountServerMods: world.mountServerMods,
      },
      opts.cmmOptions
    ),
    stubs: Object.assign(
      {
        JSZip: FakeZip,
        localStorage: fakeSessionStorage(
          hostMods === null ? {} : { [HOST]: JSON.stringify(hostMods) }
        ),
        sessionStorage: fakeSessionStorage(
          role ? { gw_campaign_role: JSON.stringify(role) } : {}
        ),
      },
      opts.stubs
    ),
  });
  fixture.world = world;
  return fixture;
}

describe("fileData.mount", () => {
  it("mounts the layer for a Galactic War battle with server mods", async () => {
    const fixture = scene();

    assert.equal(await fixture.ns.fileData.mount("gw_play"), true);
    assert.equal(fixture.api.calls.mountModFileData.length, 1);

    const detail = logged(fixture, "server mod file data mounted");
    assert.equal(detail.where, "gw_play");
    assert.equal(detail.outcome, "ok");
    assert.equal(typeof detail.ms, "number");
  });

  it("waits for the installed mods to be read before it decides", async () => {
    const fixture = scene();
    const reading = Deferred();
    let decided = false;
    fixture.ns.manifest.load = () => reading.promise();

    fixture.ns.fileData.mount("gw_lobby").then(() => {
      decided = true;
    });
    await flush();

    assert.equal(decided, false);
    assert.equal(fixture.api.calls.mountModFileData.length, 0);

    reading.resolve(true);
    await flush();

    assert.equal(decided, true);
    assert.equal(fixture.api.calls.mountModFileData.length, 1);
  });

  // Community Mods' store is read after the scene's scripts run; before it is,
  // the manager lists no server mods.
  it("waits for Community Mods' store before it decides", async () => {
    const store = Deferred();
    const fixture = scene({
      cmmOptions: { serverMods: [mod()], installedReady: store.promise() },
    });
    let decided = false;

    fixture.ns.fileData.mount("gw_reconnect_loading").then(() => {
      decided = true;
    });
    await flush();

    assert.equal(decided, false);

    store.reject("missing");
    await flush();

    assert.equal(decided, true);
    assert.equal(fixture.api.calls.mountModFileData.length, 1);
  });

  // Only connect_to_game writes that key, so in gw_play it is the one the
  // battle before left, a skirmish's included.
  it("mounts whatever the last connect marked", async () => {
    const fixture = scene({
      stubs: {
        localStorage: fakeSessionStorage({
          gw_server_mods_not_gw_battle: "true",
        }),
      },
    });

    assert.equal(await fixture.ns.fileData.mount("gw_play"), true);
  });

  for (const [reason, options] of [
    [
      "mountModFileData unavailable",
      { apiOptions: { mountModFileData: false } },
    ],
    ["no server mods", { cmmOptions: { serverMods: [] } }],
  ]) {
    it("does not mount and says why: " + reason, async () => {
      const fixture = scene(options);

      assert.equal(await fixture.ns.fileData.mount("gw_play"), false);
      assert.equal(fixture.api.calls.mountModFileData.length, 0);
      assert.deepEqual(
        logged(fixture, "server mod file data not mounted: " + reason),
        { where: "gw_play" }
      );
    });
  }

  it("leaves the api.mods object out of the reckoning when it is missing", async () => {
    const fixture = scene();
    fixture.api.mods = undefined;

    assert.equal(await fixture.ns.fileData.mount("gw_play"), false);
    assert.deepEqual(
      logged(
        fixture,
        "server mod file data not mounted: mountModFileData unavailable"
      ),
      { where: "gw_play" }
    );
  });

  // Without a remount the layer is every server mod Community Mods listed. A
  // viewer running one the host does not would get it on this client alone.
  // See design.md.
  describe("for a co-op viewer, without a remount", () => {
    const mods = () => [
      mod({ identifier: "com.a" }),
      mod({ identifier: "com.b" }),
      mod({ identifier: "com.gw", galacticWarMod: true }),
    ];
    const viewer = (hostMods) => ({
      cmmOptions: { serverMods: mods() },
      stubs: {
        localStorage: fakeSessionStorage({ [HOST]: JSON.stringify(hostMods) }),
        sessionStorage: fakeSessionStorage({
          gw_campaign_role: JSON.stringify("viewer"),
        }),
      },
    });

    it("does not mount when it runs a server mod the host does not list", async () => {
      const fixture = scene(viewer(["com.a"]));

      assert.equal(await fixture.ns.fileData.mount("gw_lobby"), false);
      assert.equal(fixture.api.calls.mountModFileData.length, 0);
      assert.deepEqual(
        logged(
          fixture,
          "server mod file data not mounted: server mods the host does not list are active"
        ),
        { where: "gw_lobby" }
      );
    });

    it("mounts when the host runs every one of them", async () => {
      const fixture = scene(viewer(["com.a", "com.b"]));

      assert.equal(await fixture.ns.fileData.mount("gw_lobby"), true);
      assert.equal(fixture.api.calls.mountModFileData.length, 1);
    });
  });

  it("resolves false when the engine rejects, and says so", async () => {
    const fixture = scene({
      apiOptions: { mountModFileData: () => rejected("refused") },
    });

    assert.equal(await fixture.ns.fileData.mount("gw_play"), false);
    assert.equal(
      logged(fixture, "server mod file data mounted").outcome,
      "failed"
    );
  });

  it("stops waiting at the cap and clears it when the engine answers", async () => {
    const timers = fakeTimers();
    const never = Deferred();
    const fixture = scene({
      apiOptions: { mountModFileData: () => never.promise() },
      stubs: {
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
      },
    });
    let result;

    fixture.ns.fileData.mount("gw_play").then((value) => {
      result = value;
    });
    await flush();

    assert.equal(result, undefined);
    assert.equal(timers.pending.length, 1);
    assert.equal(timers.pending[0].ms, 15000);

    timers.pending[0].fn();
    await flush();

    assert.equal(result, false);
    assert.equal(
      logged(fixture, "server mod file data mounted").outcome,
      "timeout"
    );

    const answered = scene({
      stubs: {
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
      },
    });
    assert.equal(await answered.ns.fileData.mount("gw_play"), true);
    assert.deepEqual(timers.cleared, [2]);
  });

  // gw_lobby holds its config until this settles, and has no Community Mods,
  // so the installed mods are read from the store first.
  it("stops waiting at the cap when the installed mods are never read", async () => {
    const timers = fakeTimers();
    const fixture = scene({
      stubs: {
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
      },
    });
    fixture.ns.manifest.load = () => Deferred().promise();
    let result;

    fixture.ns.fileData.mount("gw_lobby").then((value) => {
      result = value;
    });
    timers.pending[0].fn();
    await flush();

    assert.equal(result, false);
    assert.equal(fixture.api.calls.mountModFileData.length, 0);
    assert.equal(
      logged(fixture, "server mod file data mounted").outcome,
      "timeout"
    );
  });

  it("logs a call that settles after the cap", async () => {
    const timers = fakeTimers();
    const late = Deferred();
    const fixture = scene({
      apiOptions: { mountModFileData: () => late.promise() },
      stubs: {
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
      },
    });

    const result = fixture.ns.fileData.mount("gw_lobby");
    await flush();
    timers.pending[0].fn();
    assert.equal(await result, false);

    late.resolve();
    await flush();

    assert.deepEqual(
      logged(fixture, "server mod file data settled after the cap"),
      { where: "gw_lobby", outcome: "ok" }
    );
  });

  it("logs a call that fails after the cap", async () => {
    const timers = fakeTimers();
    const fixture = scene({
      stubs: {
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
      },
    });
    const reading = Deferred();
    fixture.ns.manifest.load = () => reading.promise();

    const result = fixture.ns.fileData.mount("gw_lobby");
    timers.pending[0].fn();
    assert.equal(await result, false);

    reading.reject(new Error("store gone"));
    await flush();

    assert.deepEqual(
      logged(fixture, "server mod file data settled after the cap"),
      { where: "gw_lobby", outcome: "failed", error: "Error: store gone" }
    );
  });

  it("never rejects, whatever fails before the call", async () => {
    const fixture = scene();
    fixture.ns.manifest.load = () => Promise.reject(new Error("store gone"));

    assert.equal(await fixture.ns.fileData.mount("gw_play"), false);
    assert.match(
      fixture.console.lines.log.find((line) =>
        line.startsWith("[GW-SM] server mod file data failed")
      ),
      /store gone/
    );

    const throwing = scene();
    throwing.ns.manifest.activeServerMods = () => {
      throw new Error("bad record");
    };
    assert.equal(await throwing.ns.fileData.mount("gw_play"), false);
  });

  it("does not load twice into one scope", () => {
    const fixture = scene();
    const first = fixture.ns.fileData;

    loadFile(fixture.ctx, "shared/file_data.js");

    assert.equal(fixture.ns.fileData, first);
  });
});

// A viewer's scene has no connect after its server zips are mounted, so the
// layer stays empty without a content remount. See design.md.
describe("fileData.mount with a remount, for a co-op viewer", () => {
  const remount = { remount: true };

  it("mounts the host's list, remounts, mounts the layer, then puts Community Mods' list back", async () => {
    const fixture = viewerScene(["com.a"]);

    assert.equal(await fixture.ns.fileData.mount("gw_lobby", remount), true);

    assert.deepEqual(fixture.world.state.written, [
      {
        mount_order: ["com.a", "com.gw"],
        mods: [{ identifier: "com.a" }, { identifier: "com.gw" }],
      },
    ]);
    assert.deepEqual(fixture.world.layer(), ["com.a", "com.gw"]);
    assert.deepEqual(fixture.api.calls.zipMount, [
      [HOST_ZIP, "/server_mods/"],
      [CMS_ZIP, "/server_mods/"],
    ]);
    assert.equal(fixture.world.state.served, fixture.world.cmmList);
    assert.equal(fixture.api.calls.remount.length, 1);
    assert.equal(fixture.api.calls.mountModFileData.length, 1);
    assert.equal(logged(fixture, "server mod file data mounted").outcome, "ok");
  });

  it("keeps the case a mod was installed under", async () => {
    const fixture = viewerScene(["com.b"]);

    assert.equal(await fixture.ns.fileData.mount("gw_lobby", remount), true);
    assert.deepEqual(fixture.world.layer(), ["Com.B", "com.gw"]);
  });

  it("loads Community Mods' own list when the host runs every server mod", async () => {
    const fixture = viewerScene(["com.a", "com.b"]);

    assert.equal(await fixture.ns.fileData.mount("gw_lobby", remount), true);

    assert.deepEqual(fixture.world.state.written, []);
    assert.deepEqual(fixture.api.calls.zipMount, []);
    assert.deepEqual(fixture.world.layer(), VIEWER_MODS.concat([CMS]));
  });

  it("mounts the server zips first, as a rejoin from the start screen needs", async () => {
    const fixture = viewerScene(["com.a"], { mounted: false });

    assert.equal(await fixture.ns.fileData.mount("gw_lobby", remount), true);

    assert.equal(fixture.cmm.calls.mountServerMods, 1);
    assert.deepEqual(fixture.world.layer(), ["com.a", "com.gw"]);
  });

  it("puts Community Mods' list back through Community Mods when it names no zip", async () => {
    const fixture = viewerScene(["com.a"], {
      generated: { installedPath: undefined },
    });

    assert.equal(await fixture.ns.fileData.mount("gw_lobby", remount), true);

    assert.equal(fixture.cmm.calls.mountServerMods, 2);
    assert.equal(fixture.world.state.served, fixture.world.cmmList);
  });

  it("logs a list it could not put back", async () => {
    const fixture = viewerScene(["com.a"]);
    delete fixture.world.zips[CMS_ZIP];

    assert.equal(await fixture.ns.fileData.mount("gw_lobby", remount), true);
    assert.equal(
      fixture.console.lines.log.includes(
        "[GW-SM] Community Mods' server mod list was not restored"
      ),
      true
    );
  });

  for (const [reason, hostMods, options] of [
    ["the host's server mods are not known", null, {}],
    [
      "Community Mods' server mod list is not mounted",
      ["com.a"],
      { mounted: false, cmmOptions: { mountServerMods: () => undefined } },
    ],
  ]) {
    it("touches nothing and says why: " + reason, async () => {
      const fixture = viewerScene(hostMods, options);

      assert.equal(await fixture.ns.fileData.mount("gw_lobby", remount), false);

      assert.deepEqual(fixture.world.state.written, []);
      assert.equal(fixture.api.calls.remount.length, 0);
      assert.equal(fixture.api.calls.mountModFileData.length, 0);
      assert.deepEqual(
        logged(fixture, "server mod file data not mounted: " + reason),
        { where: "gw_lobby" }
      );
    });
  }

  for (const [what, setup] of [
    [
      "is not served once mounted",
      (fixture) => {
        fixture.api.file.zip.mount = () => Promise.resolve(true);
      },
    ],
    [
      "cannot be written",
      (fixture) => {
        fixture.ctx.JSZip = undefined;
      },
    ],
  ]) {
    it(
      "puts Community Mods' list back and skips when the host's list " + what,
      async () => {
        const fixture = viewerScene(["com.a"]);
        setup(fixture);

        assert.equal(
          await fixture.ns.fileData.mount("gw_lobby", remount),
          false
        );

        assert.equal(fixture.world.state.served, fixture.world.cmmList);
        assert.equal(fixture.api.calls.remount.length, 0);
        assert.equal(fixture.api.calls.mountModFileData.length, 0);
        assert.deepEqual(
          logged(
            fixture,
            "server mod file data not mounted: the host's server mod list could not be mounted"
          ),
          { where: "gw_lobby" }
        );
      }
    );
  }

  it("stops polling a download that never completes", async () => {
    const timers = fakeTimers();
    const fixture = viewerScene(["com.a"], {
      apiOptions: {
        download: {
          start: () => ({ state: "downloading" }),
          status: () => ({ state: "downloading" }),
        },
      },
      stubs: {
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
      },
    });
    let result;

    fixture.ns.fileData.mount("gw_lobby", remount).then((value) => {
      result = value;
    });

    await flush();
    // The first timer is the cap's.
    for (let fired = 1; fired < timers.pending.length; fired += 1) {
      assert.equal(timers.pending[fired].ms, 100);
      timers.pending[fired].fn();
      await flush();
    }

    assert.equal(result, false);
    assert.equal(fixture.api.calls.downloadStatus.length, 50);
    assert.deepEqual(fixture.api.calls.zipMount, [[CMS_ZIP, "/server_mods/"]]);
  });

  it("reports a layer that does not match the list it loaded", async () => {
    const fixture = viewerScene(["com.a"], {
      apiOptions: {
        mountModFileData: () => {
          fixture.world.state.layer = [{ identifier: "com.a" }];
        },
      },
    });

    assert.equal(await fixture.ns.fileData.mount("gw_lobby", remount), false);
    assert.deepEqual(logged(fixture, "server mod file data mounted"), {
      where: "gw_lobby",
      outcome: "partial",
      ms: logged(fixture, "server mod file data mounted").ms,
      mounted: ["com.a"],
      expected: ["com.a", "com.gw"],
    });
  });

  it("puts Community Mods' list back when the remount fails", async () => {
    const fixture = viewerScene(["com.a"], {
      apiOptions: { remount: () => rejected("refused") },
    });

    assert.equal(await fixture.ns.fileData.mount("gw_lobby", remount), false);

    assert.equal(fixture.api.calls.mountModFileData.length, 0);
    assert.equal(fixture.world.state.served, fixture.world.cmmList);
    assert.equal(
      logged(fixture, "server mod file data mounted").outcome,
      "failed"
    );
  });

  // gw_lobby has no Community Mods: the installed mods come from its store,
  // and the zips gw_play mounted are still there.
  it("works from Community Mods' store when the manager is absent", async () => {
    const records = [
      mod({ identifier: "com.a", context: "server", enabled: true }),
      mod({ identifier: "Com.B", context: "server", enabled: true }),
      mod({
        identifier: "com.gw",
        context: "server",
        enabled: true,
        galacticWarMod: true,
      }),
    ];
    const storage = fakeSessionStorage({ [HOST]: JSON.stringify(["com.a"]) });
    storage.installedModsDB = "1";
    const fixture = viewerScene(null, {
      cmm: null,
      stubs: { ko: fakeKo(records), localStorage: storage },
    });

    assert.equal(await fixture.ns.fileData.mount("gw_lobby", remount), true);

    assert.deepEqual(fixture.world.layer(), ["com.a", "com.gw"]);
    assert.equal(fixture.world.state.served, fixture.world.cmmList);
  });

  it("reports an empty layer", async () => {
    const fixture = viewerScene(["com.a"], {
      apiOptions: { remount: () => {} },
    });

    assert.equal(await fixture.ns.fileData.mount("gw_lobby", remount), false);
    assert.equal(
      logged(fixture, "server mod file data mounted").outcome,
      "empty"
    );
  });

  it("is a viewer by the scene's word when the role is not set yet", async () => {
    const fixture = viewerScene(["com.a"], { role: null });

    assert.equal(
      await fixture.ns.fileData.mount("gw_reconnect_loading", {
        viewer: true,
        remount: true,
      }),
      true
    );
    assert.deepEqual(fixture.world.layer(), ["com.a", "com.gw"]);
  });

  it("does not remount for the host, and checks the layer the connect mounted", async () => {
    const fixture = viewerScene(null, { role: null, loaded: true });

    assert.equal(await fixture.ns.fileData.mount("gw_lobby", remount), true);
    assert.equal(fixture.api.calls.remount.length, 0);
    assert.deepEqual(fixture.world.layer(), VIEWER_MODS.concat([CMS]));

    const empty = viewerScene(null, { role: null });
    assert.equal(await empty.ns.fileData.mount("gw_lobby", remount), false);
    assert.equal(
      logged(empty, "server mod file data mounted").outcome,
      "empty"
    );
  });

  describe("at the cap", () => {
    function capped(options) {
      const timers = fakeTimers();
      const fixture = viewerScene(
        ["com.a"],
        Object.assign({}, options, {
          stubs: {
            setTimeout: timers.setTimeout,
            clearTimeout: timers.clearTimeout,
          },
        })
      );
      fixture.timers = timers;
      fixture.result = undefined;
      fixture.ns.fileData.mount("gw_lobby", remount).then((value) => {
        fixture.result = value;
      });
      return fixture;
    }

    it("touches nothing once the cap has fired", async () => {
      const zips = Deferred();
      const fixture = capped({
        mounted: false,
        cmmOptions: {
          mountServerMods: () => zips.promise(),
        },
      });
      await flush();

      fixture.timers.pending[0].fn();
      await flush();
      assert.equal(fixture.result, false);

      fixture.world.mountServerMods();
      zips.resolve();
      await flush();

      assert.deepEqual(fixture.world.state.written, []);
      assert.equal(fixture.api.calls.remount.length, 0);
      assert.equal(fixture.api.calls.mountModFileData.length, 0);
      assert.equal(fixture.world.state.served, fixture.world.cmmList);
      assert.deepEqual(
        logged(fixture, "server mod file data settled after the cap"),
        { where: "gw_lobby", outcome: "timeout" }
      );
    });

    it("waits past the cap for a remount it has started", async () => {
      const remounting = Deferred();
      const fixture = capped({
        apiOptions: {
          remount: () => {
            fixture.world.apiOptions.remount();
            return remounting.promise();
          },
        },
      });
      await flush();
      assert.equal(fixture.api.calls.remount.length, 1);

      fixture.timers.pending[0].fn();
      await flush();
      assert.equal(fixture.result, undefined);

      remounting.resolve();
      await flush();

      assert.equal(fixture.result, true);
      assert.equal(
        logged(fixture, "server mod file data mounted").outcome,
        "ok"
      );
    });
  });
});

describe("the gw_lobby wait", () => {
  // The lobby's own handler, recording each call it is passed.
  function lobby(options) {
    const opts = options || {};
    const configs = [];
    const handlers = {
      gw_config: function () {
        configs.push({
          self: this,
          args: Array.prototype.slice.call(arguments),
        });
        return "built";
      },
    };
    const fixture = scene(
      Object.assign({}, opts, {
        stubs: Object.assign({ handlers: handlers }, opts.stubs),
      })
    );
    loadFile(fixture.ctx, "gw_lobby/file_data.js");
    fixture.configs = configs;
    fixture.handlers = handlers;
    return fixture;
  }

  it("holds the config until the layer is mounted, then passes the latest", async () => {
    const mounting = Deferred();
    const fixture = lobby({
      apiOptions: { mountModFileData: () => mounting.promise() },
    });
    const self = { scene: "gw_lobby" };

    fixture.handlers.gw_config.call(self, "first");
    fixture.handlers.gw_config.call(self, "second", "extra");
    await flush();

    assert.deepEqual(fixture.configs, []);

    mounting.resolve();
    await flush();

    assert.equal(fixture.configs.length, 1);
    assert.equal(fixture.configs[0].self, self);
    assert.deepEqual(fixture.configs[0].args, ["second", "extra"]);
  });

  it("passes every config straight through once the layer is mounted", async () => {
    const fixture = lobby();
    await flush();

    assert.deepEqual(fixture.configs, []);
    assert.equal(fixture.handlers.gw_config("later"), "built");
    assert.deepEqual(
      fixture.configs.map((config) => config.args),
      [["later"]]
    );
  });

  it("releases the config when the layer is skipped or fails", async () => {
    for (const options of [
      { cmmOptions: { serverMods: [] } },
      { apiOptions: { mountModFileData: () => rejected("refused") } },
    ]) {
      const fixture = lobby(options);

      fixture.handlers.gw_config("config");
      await flush();

      assert.deepEqual(
        fixture.configs.map((config) => config.args),
        [["config"]]
      );
    }
  });

  it("logs and leaves the handlers alone when there is no gw_config", async () => {
    const handlers = { other: () => {} };
    const fixture = scene({ stubs: { handlers: handlers } });

    loadFile(fixture.ctx, "gw_lobby/file_data.js");
    await flush();

    assert.deepEqual(Object.keys(handlers), ["other"]);
    assert.equal(fixture.api.calls.mountModFileData.length, 0);
    assert.equal(
      fixture.console.lines.log.includes(
        "[GW-SM] gw_config handler not found; server mod file data not mounted"
      ),
      true
    );

    const none = scene();
    loadFile(none.ctx, "gw_lobby/file_data.js");
    assert.equal(none.console.lines.error.length, 0);
  });

  // A handler held with nothing to release it would stall the lobby until
  // its retries ran out.
  it("logs and keeps the lobby's handler when the shared modules did not load", () => {
    const own = () => {};
    const handlers = { gw_config: own };
    const ctx = createContext({ handlers: handlers });

    loadFile(ctx, "gw_lobby/file_data.js");

    assert.match(ctx.console.lines.error[0], /^\[GW-SM\] TypeError/);
    assert.equal(handlers.gw_config, own);
  });

  it("logs a held config the lobby's handler throws on", async () => {
    const mounting = Deferred();
    const handlers = {
      gw_config: () => {
        throw new Error("bad payload");
      },
    };
    const fixture = scene({
      apiOptions: { mountModFileData: () => mounting.promise() },
      stubs: { handlers: handlers },
    });
    loadFile(fixture.ctx, "gw_lobby/file_data.js");

    handlers.gw_config("config");
    mounting.resolve();
    await flush();

    assert.match(fixture.console.lines.error[0], /bad payload/);
  });
});

describe("the gw_reconnect_loading wait", () => {
  it("logs and keeps the stock handler when the shared modules did not load", () => {
    const own = () => {};
    const handlers = { memory_files: own };
    const ctx = createContext({ handlers: handlers });

    loadFile(ctx, "gw_reconnect_loading/file_data.js");

    assert.match(ctx.console.lines.error[0], /^\[GW-SM\] TypeError/);
    assert.equal(handlers.memory_files, own);
  });

  // Stock sets gw_campaign_role only in the scenes after this one on a join,
  // so the scene says it is a viewer and the stored host list is the host's.
  function reconnect(hostMods, options) {
    const received = [];
    const handlers = {
      memory_files: (msg) => {
        received.push(msg);
      },
    };
    const fixture = viewerScene(
      hostMods,
      Object.assign({ role: null, mounted: false }, options, {
        stubs: { handlers: handlers },
      })
    );
    loadFile(fixture.ctx, "gw_reconnect_loading/file_data.js");
    fixture.handlers = handlers;
    fixture.received = received;
    return fixture;
  }

  it("holds the memory files until the server zips are mounted, the host's list loaded and the layer mounted", async () => {
    const mounting = Deferred();
    const fixture = reconnect(["com.a"], { fileData: mounting });

    fixture.handlers.memory_files({ files: {} });
    await flush();
    assert.deepEqual(fixture.received, []);

    mounting.resolve();
    await flush();

    assert.deepEqual(fixture.received, [{ files: {} }]);
    assert.equal(fixture.cmm.calls.mountServerMods, 1);
    assert.deepEqual(fixture.world.layer(), ["com.a", "com.gw"]);
    assert.equal(fixture.world.state.served, fixture.world.cmmList);
    assert.equal(
      logged(fixture, "server mod file data mounted").where,
      "gw_reconnect_loading"
    );
  });

  it("does not mount for a viewer when the host's server mods are not known", async () => {
    const fixture = reconnect(null);

    fixture.handlers.memory_files({ files: {} });
    await flush();

    assert.deepEqual(fixture.received, [{ files: {} }]);
    assert.equal(fixture.cmm.calls.mountServerMods, 0);
    assert.equal(fixture.api.calls.remount.length, 0);
    assert.deepEqual(
      logged(
        fixture,
        "server mod file data not mounted: the host's server mods are not known"
      ),
      { where: "gw_reconnect_loading" }
    );
  });
});
