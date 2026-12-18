"use strict";

// shared/alarm.js: the alarm record, its console line and the on-screen banner.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
  createContext,
  fakeDocument,
  fakeSessionStorage,
  loadFile,
} = require("../scripts/lib/scene-loader.js");

// PA's loc(): the tag stripped and the key trimmed, then looked up. A key with
// no entry stands for itself, as every English string does.
function paLoc(table) {
  return (text) => {
    if (typeof text !== "string" || !text.startsWith("!LOC:")) {
      return text;
    }
    const key = text.slice("!LOC:".length).trim();
    return table && key in table ? table[key] : key;
  };
}

const ZIP_MISSING =
  "This server mod is enabled, but its zip is not downloaded. Open Community Mods and download it, or disable it.";
const CMM_UNAVAILABLE =
  "Community Mods is not active. Server mods cannot load in Galactic War. Enable Community Mods in the Mods menu, then restart PA.";

const FOLDER =
  "This server mod is installed as a folder. Galactic War cannot use it. Install it as a zip from Community Mods.";
const CLOSED_KEY = "gw_server_mods_closed_folder_mods";

function load(stubs) {
  const ctx = createContext(stubs);
  loadFile(ctx, "shared/alarm.js");
  return ctx;
}

// What a player reads on a banner the body was given, without its close control.
function text(document, index) {
  return document.appended[index || 0].lastChild.textContent;
}

function closeButton(document, index) {
  return document.appended[index || 0].childNodes[0];
}

// An event as the browser delivers it: every listener for its type, in order.
function dispatch(element, type) {
  (element.listeners[type] || []).forEach((listener) =>
    listener.call(element, { type: type, target: element })
  );
}

function click(element) {
  dispatch(element, "click");
}

function shownBanner(document) {
  return document.getElementById("gw-sm-alarm");
}

describe("alarm", () => {
  it("records the code and detail, logs one line, and returns the record", () => {
    const ctx = load();

    const record = ctx.GwServerMods.alarm("zip_missing", { identifier: "x" });

    assert.deepEqual(record, {
      code: "zip_missing",
      detail: { identifier: "x" },
    });
    assert.deepEqual(ctx.GwServerMods.alarms(), [record]);
    assert.deepEqual(ctx.console.lines.error, [
      '[GW-SM] ALARM zip_missing {"identifier":"x"}',
    ]);
  });

  it("defaults a missing detail to an empty object", () => {
    const ctx = load();

    assert.deepEqual(ctx.GwServerMods.alarm("probe_failed").detail, {});
  });

  it("hands out a copy of the raised list", () => {
    const ctx = load();
    ctx.GwServerMods.alarm("probe_failed");

    ctx.GwServerMods.alarms().length = 0;

    assert.equal(ctx.GwServerMods.alarms().length, 1);
  });

  it("creates one banner and reuses it, with each code once and every mod named", () => {
    const document = fakeDocument();
    const ctx = load({ document, loc: paLoc() });

    ctx.GwServerMods.alarm("zip_missing", { identifier: "a" });
    ctx.GwServerMods.alarm("zip_missing", { identifier: "b" });
    ctx.GwServerMods.alarm("cmm_unavailable", {});

    assert.equal(document.appended.length, 1);
    const banner = document.appended[0];
    assert.equal(banner.id, "gw-sm-alarm");
    assert.match(banner.style.cssText, /position:fixed/);
    assert.match(text(document), /^GW Server Mods: /);
    assert.match(text(document), /\(a, b\)/);
    assert.equal(text(document).split("  |  ").length, 2);
  });

  it("gives the click-through banner a close button that takes the click", () => {
    const document = fakeDocument();
    const ctx = load({ document, loc: paLoc() });

    ctx.GwServerMods.alarm("zip_missing", { identifier: "a" });

    const banner = document.appended[0];
    const button = closeButton(document);
    assert.match(banner.style.cssText, /pointer-events:none/);
    assert.equal(button.tagName, "button");
    assert.equal(button.type, "button");
    assert.equal(button.textContent, "\u00d7");
    assert.match(button.style.cssText, /pointer-events:auto/);
    assert.equal(banner.childNodes.length, 2);
  });

  it("highlights the close button while the pointer is over it", () => {
    const document = fakeDocument();
    const ctx = load({ document });

    ctx.GwServerMods.alarm("zip_missing", { identifier: "a" });
    const button = closeButton(document);

    dispatch(button, "mouseover");

    assert.equal(button.style.backgroundColor, "#c92a2a");
    assert.equal(button.style.color, "#ffffff");

    dispatch(button, "mouseout");

    assert.equal(button.style.backgroundColor, "transparent");
    assert.equal(button.style.color, "#e8f0ff");
  });

  it("closes the whole banner and keeps every record and log line", () => {
    const document = fakeDocument();
    const ctx = load({ document, loc: paLoc() });

    ctx.GwServerMods.alarm("zip_missing", { identifier: "a" });
    ctx.GwServerMods.alarm("filesystem_server_mod", { identifier: "f" });
    click(closeButton(document));

    assert.equal(shownBanner(document), null);
    assert.equal(ctx.GwServerMods.alarms().length, 2);
    assert.equal(ctx.console.lines.error.length, 2);
  });

  it("brings another alarm back when it is raised again, naming only the new raise", () => {
    const document = fakeDocument();
    const ctx = load({ document, loc: paLoc() });

    ctx.GwServerMods.alarm("zip_missing", { identifier: "a" });
    ctx.GwServerMods.alarm("cmm_unavailable", {});
    click(closeButton(document));
    ctx.GwServerMods.alarm("zip_missing", { identifier: "b" });

    assert.equal(document.appended.length, 2);
    assert.equal(shownBanner(document), document.appended[1]);
    assert.equal(text(document, 1), "GW Server Mods: " + ZIP_MISSING + " (b)");
  });

  it("keeps a closed folder warning closed for the mods it named, and shows one it did not", () => {
    const document = fakeDocument();
    const ctx = load({ document, loc: paLoc() });

    ctx.GwServerMods.alarm("filesystem_server_mod", { identifier: "f" });
    ctx.GwServerMods.alarm("filesystem_server_mod", { identifier: "g" });
    click(closeButton(document));
    ctx.GwServerMods.alarm("filesystem_server_mod", { identifier: "g" });
    ctx.GwServerMods.alarm("filesystem_server_mod", { identifier: "f" });

    assert.equal(shownBanner(document), null);
    assert.equal(document.appended.length, 1);

    ctx.GwServerMods.alarm("filesystem_server_mod", { identifier: "h" });

    assert.equal(text(document, 1), "GW Server Mods: " + FOLDER + " (h)");
  });

  it("keeps the closed folder mods for the session, so the next scene does not show them", () => {
    const first = load({ loc: paLoc() });
    first.GwServerMods.alarm("filesystem_server_mod", { identifier: "f" });
    first.GwServerMods.alarm("cmm_unavailable", {});
    click(closeButton(first.document));

    assert.deepEqual(JSON.parse(first.sessionStorage.store[CLOSED_KEY]), ["f"]);

    const document = fakeDocument();
    const next = load({
      document,
      loc: paLoc(),
      sessionStorage: first.sessionStorage,
    });
    next.GwServerMods.alarm("filesystem_server_mod", { identifier: "f" });

    assert.equal(document.appended.length, 0);

    next.GwServerMods.alarm("cmm_unavailable", {});

    assert.equal(text(document), "GW Server Mods: " + CMM_UNAVAILABLE);
  });

  it("adds to the folder mods closed in an earlier scene", () => {
    const sessionStorage = fakeSessionStorage({
      [CLOSED_KEY]: JSON.stringify(["f"]),
    });
    const document = fakeDocument();
    const ctx = load({ document, sessionStorage });

    ctx.GwServerMods.alarm("filesystem_server_mod", { identifier: "g" });
    click(closeButton(document));

    assert.deepEqual(JSON.parse(sessionStorage.store[CLOSED_KEY]), ["f", "g"]);
  });

  it("closes a folder warning that names no mod for this scene only", () => {
    const document = fakeDocument();
    const ctx = load({ document, loc: paLoc() });

    ctx.GwServerMods.alarm("filesystem_server_mod", {});
    click(closeButton(document));

    assert.equal(ctx.sessionStorage.store[CLOSED_KEY], undefined);

    ctx.GwServerMods.alarm("filesystem_server_mod", {});

    assert.equal(text(document, 1), "GW Server Mods: " + FOLDER);
  });

  it("keeps closed the mods the banner named, as it wrote them, and nothing it did not name", () => {
    const document = fakeDocument();
    const ctx = load({ document, loc: paLoc() });

    ctx.GwServerMods.alarm("filesystem_server_mod", { identifier: 7 });
    ctx.GwServerMods.alarm("filesystem_server_mod", { identifier: "" });
    ctx.GwServerMods.alarm("filesystem_server_mod", { identifier: "f" });
    ctx.GwServerMods.alarm("filesystem_server_mod", { identifier: "f" });
    click(closeButton(document));

    assert.deepEqual(JSON.parse(ctx.sessionStorage.store[CLOSED_KEY]), [
      "7",
      "f",
    ]);

    ctx.GwServerMods.alarm("filesystem_server_mod", { identifier: 7 });

    assert.equal(document.appended.length, 1);

    ctx.GwServerMods.alarm("filesystem_server_mod", { identifier: "" });

    assert.equal(text(document, 1), "GW Server Mods: " + FOLDER);
  });

  it("treats an identifier the banner cannot read or write as naming no mod, so the close still works", () => {
    const document = fakeDocument();
    const ctx = load({ document, loc: paLoc() });
    const unwritable = {
      toString() {
        throw new Error("no text");
      },
    };

    ctx.GwServerMods.alarm("zip_missing", { identifier: "a" });
    ctx.GwServerMods.alarm("filesystem_server_mod", {
      identifier: Object.create(null),
    });
    ctx.GwServerMods.alarm("filesystem_server_mod", { identifier: unwritable });
    ctx.GwServerMods.alarm(
      "filesystem_server_mod",
      Object.defineProperty({}, "identifier", {
        get() {
          throw new Error("no identifier");
        },
      })
    );

    assert.equal(
      text(document),
      "GW Server Mods: " + ZIP_MISSING + " (a)  |  " + FOLDER
    );

    click(closeButton(document));

    assert.equal(shownBanner(document), null);
    assert.equal(ctx.sessionStorage.store[CLOSED_KEY], undefined);
  });

  it("reads a stored value that is not a list as nothing closed", () => {
    for (const stored of ["{", '"f"', "null"]) {
      const document = fakeDocument();
      const ctx = load({
        document,
        loc: paLoc(),
        sessionStorage: fakeSessionStorage({ [CLOSED_KEY]: stored }),
      });

      ctx.GwServerMods.alarm("filesystem_server_mod", { identifier: "f" });

      assert.equal(text(document), "GW Server Mods: " + FOLDER + " (f)");
    }
  });

  it("still closes the banner when the session cannot keep the closed mods", () => {
    const document = fakeDocument();
    const ctx = load({
      document,
      sessionStorage: fakeSessionStorage({}, { setItemThrows: true }),
    });

    ctx.GwServerMods.alarm("filesystem_server_mod", { identifier: "f" });
    click(closeButton(document));
    ctx.GwServerMods.alarm("filesystem_server_mod", { identifier: "f" });

    assert.equal(shownBanner(document), null);
    assert.deepEqual(ctx.console.lines.log, [
      "[GW-SM] closed folder warning not kept QuotaExceededError",
    ]);

    ctx.GwServerMods.alarm("probe_failed");

    assert.equal(document.appended.length, 2);
  });

  it("uses the code itself when no wording is defined", () => {
    const document = fakeDocument();
    const ctx = load({ document, loc: paLoc() });

    ctx.GwServerMods.alarm("something_new");

    assert.equal(text(document), "GW Server Mods: something_new");
  });

  it("writes the English banner as it always has", () => {
    const document = fakeDocument();
    const ctx = load({ document, loc: paLoc() });

    ctx.GwServerMods.alarm("zip_missing", { identifier: "com.example.server" });
    ctx.GwServerMods.alarm("cmm_unavailable", {});

    assert.equal(
      text(document),
      "GW Server Mods: " +
        ZIP_MISSING +
        " (com.example.server)  |  " +
        CMM_UNAVAILABLE
    );
  });

  it("names each mod once, in the order they were first raised, and keeps a raise that names none", () => {
    const document = fakeDocument();
    const ctx = load({ document, loc: paLoc() });

    ctx.GwServerMods.alarm("zip_missing", { identifier: "com.b" });
    ctx.GwServerMods.alarm("cmm_unavailable", {});
    ctx.GwServerMods.alarm("zip_missing", { identifier: "com.a" });
    ctx.GwServerMods.alarm("zip_missing", { identifier: "com.b" });
    ctx.GwServerMods.alarm("zip_missing", {});

    assert.equal(
      text(document),
      "GW Server Mods: " +
        ZIP_MISSING +
        "  |  " +
        ZIP_MISSING +
        " (com.b, com.a)  |  " +
        CMM_UNAVAILABLE
    );
    assert.equal(ctx.GwServerMods.alarms().length, 5);
  });

  it("takes the list separator from the translation", () => {
    const document = fakeDocument();
    const ctx = load({
      document,
      loc: paLoc({
        "__wording__ (__identifier__)": "__wording__（__identifier__）",
        "__first__, __next__": "__first__、__next__",
        [ZIP_MISSING]: "缺少。",
      }),
    });

    ctx.GwServerMods.alarm("zip_missing", { identifier: "com.a" });
    ctx.GwServerMods.alarm("zip_missing", { identifier: "com.b" });
    ctx.GwServerMods.alarm("zip_missing", { identifier: "com.c" });

    assert.equal(
      text(document),
      "GW Server Mods: 缺少。（com.a、com.b、com.c）"
    );
  });

  it("puts identifiers in as they are when joining them", () => {
    const document = fakeDocument();
    const ctx = load({
      document,
      loc: paLoc({ "__first__, __next__": "__first__,__next__" }),
    });

    ctx.GwServerMods.alarm("zip_missing", { identifier: "com.$&.__next__" });
    ctx.GwServerMods.alarm("zip_missing", { identifier: "__first__" });

    assert.equal(
      text(document),
      "GW Server Mods: " + ZIP_MISSING + " (com.$&.__next__,__first__)"
    );
  });

  it("takes the banner's punctuation from the translation", () => {
    const document = fakeDocument();
    const ctx = load({
      document,
      loc: paLoc({
        "__name__: __alarms__": "__name__：__alarms__",
        "__wording__ (__identifier__)": "__wording__（__identifier__）",
        "__first__  |  __next__": "__first__　｜　__next__",
        [ZIP_MISSING]: "缺少。",
        [CMM_UNAVAILABLE]: "未启用。",
      }),
    });

    ctx.GwServerMods.alarm("zip_missing", { identifier: "com.example.server" });
    ctx.GwServerMods.alarm("cmm_unavailable", {});

    assert.equal(
      text(document),
      "GW Server Mods：缺少。（com.example.server）　｜　未启用。"
    );
  });

  it("falls back to the English format when a translation loses a placeholder", () => {
    const document = fakeDocument();
    const ctx = load({
      document,
      loc: paLoc({
        "__name__: __alarms__": "__name__：__警报__",
        "__wording__ (__identifier__)": "__wording__（）",
        [ZIP_MISSING]: "缺少。",
      }),
    });

    ctx.GwServerMods.alarm("zip_missing", { identifier: "com.example.server" });

    assert.equal(text(document), "GW Server Mods: 缺少。 (com.example.server)");
  });

  it("fills placeholders that touch", () => {
    const document = fakeDocument();
    const ctx = load({
      document,
      loc: paLoc({ "__first__  |  __next__": "__first____next__" }),
    });

    ctx.GwServerMods.alarm("zip_missing", {});
    ctx.GwServerMods.alarm("cmm_unavailable", {});

    assert.equal(
      text(document),
      "GW Server Mods: " + ZIP_MISSING + CMM_UNAVAILABLE
    );
  });

  // An identifier is another mod's to choose.
  it("puts an identifier in as it is, dollar signs and placeholders included", () => {
    const document = fakeDocument();
    const ctx = load({ document, loc: paLoc() });

    ctx.GwServerMods.alarm("zip_missing", { identifier: "com.$&.__next__" });
    ctx.GwServerMods.alarm("cmm_unavailable", {});

    assert.equal(
      text(document),
      "GW Server Mods: " +
        ZIP_MISSING +
        " (com.$&.__next__)  |  " +
        CMM_UNAVAILABLE
    );
  });

  it("skips the banner when the scene has no body yet", () => {
    const document = fakeDocument({ body: null });
    const ctx = load({ document });

    ctx.GwServerMods.alarm("probe_failed");

    assert.equal(document.appended.length, 0);
    assert.equal(ctx.GwServerMods.alarms().length, 1);
  });

  it("keeps the record when the banner cannot be built", () => {
    const ctx = load({ document: fakeDocument({ createElementThrows: true }) });

    ctx.GwServerMods.alarm("probe_failed");

    assert.equal(ctx.GwServerMods.alarms().length, 1);
    assert.equal(
      ctx.console.lines.error[1],
      "[GW-SM] alarm banner failed createElement unavailable"
    );
  });

  it("does not load twice into one scope", () => {
    const ctx = load();
    const first = ctx.GwServerMods.alarm;

    loadFile(ctx, "shared/alarm.js");

    assert.equal(ctx.GwServerMods.alarm, first);
  });
});

describe("log", () => {
  it("builds one string, with the detail only when given", () => {
    const ctx = load();

    ctx.GwServerMods.log("hello");
    ctx.GwServerMods.log("hello", { n: 1 });

    assert.deepEqual(ctx.console.lines.log, [
      "[GW-SM] hello",
      '[GW-SM] hello {"n":1}',
    ]);
  });
});
