// See design.md.
(function (root) {
  try {
    // See design.md.
    root.GwServerMods.fileData.hold("memory_files", "gw_reconnect_loading", {
      viewer: true,
      remount: true,
    });
  } catch (e) {
    console.error("[GW-SM] " + ((e && (e.stack || e.message)) || e));
  }
})(window);
