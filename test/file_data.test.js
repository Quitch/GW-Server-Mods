"use strict";

// shared/file_data.js and gw_lobby/file_data.js: the server-mod file data
// layer, which makes server mods win over client mods on this client as they
// do in a skirmish, and the lobby's wait for it before it builds unit specs.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const { sharedScene } = require("../scripts/lib/shared-scene.js");
const { mod } = require("../scripts/lib/fake-cmm.js");
const { Deferred, rejected } = require("../scripts/lib/fake-jquery.js");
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

  // The layer is every active server mod. A viewer running one the host does
  // not would get it on this client alone. See design.md.
  describe("for a co-op viewer", () => {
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

    it("does not mount when it runs a server mod the host does not", async () => {
      const fixture = scene(viewer(["com.a"]));

      assert.equal(await fixture.ns.fileData.mount("gw_lobby"), false);
      assert.equal(fixture.api.calls.mountModFileData.length, 0);
      assert.deepEqual(
        logged(
          fixture,
          "server mod file data not mounted: server mods the host does not run are active"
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
    throwing.ns.manifest.serverModsToMount = () => {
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

  it("holds the memory files until the layer is mounted", async () => {
    const mounting = Deferred();
    const received = [];
    const handlers = {
      memory_files: (msg) => {
        received.push(msg);
      },
    };
    const fixture = scene({
      apiOptions: { mountModFileData: () => mounting.promise() },
      stubs: {
        handlers: handlers,
        localStorage: fakeSessionStorage({
          [HOST]: JSON.stringify(["com.example.server"]),
        }),
      },
    });
    loadFile(fixture.ctx, "gw_reconnect_loading/file_data.js");

    handlers.memory_files({ files: {} });
    await flush();
    assert.deepEqual(received, []);

    mounting.resolve();
    await flush();

    assert.deepEqual(received, [{ files: {} }]);
    assert.equal(
      logged(fixture, "server mod file data mounted").where,
      "gw_reconnect_loading"
    );
  });

  // Stock sets gw_campaign_role only in the scenes after this one on a join,
  // so the stored host list stands in for it.
  for (const [reason, hostMods] of [
    ["the host's server mods are not known", null],
    ["server mods the host does not run are active", ["com.other"]],
  ]) {
    it("does not mount for a viewer and says why: " + reason, async () => {
      const handlers = { memory_files: () => {} };
      const fixture = scene({
        cmmOptions: {
          serverMods: [mod(), mod({ identifier: "com.other" })],
        },
        stubs: {
          handlers: handlers,
          localStorage: fakeSessionStorage(
            hostMods ? { [HOST]: JSON.stringify(hostMods) } : {}
          ),
        },
      });
      loadFile(fixture.ctx, "gw_reconnect_loading/file_data.js");
      await flush();

      assert.equal(fixture.api.calls.mountModFileData.length, 0);
      assert.deepEqual(
        logged(fixture, "server mod file data not mounted: " + reason),
        { where: "gw_reconnect_loading" }
      );
    });
  }
});
