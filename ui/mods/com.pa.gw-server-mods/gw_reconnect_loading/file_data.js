// See design.md.
(function (root) {
  try {
    root.GwServerMods.fileData.hold("memory_files", "gw_reconnect_loading");
  } catch (e) {
    console.error("[GW-SM] " + ((e && (e.stack || e.message)) || e));
  }
})(window);
