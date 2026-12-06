// See design.md.
(function (root) {
  try {
    root.GwServerMods.fileData.hold("gw_config", "gw_lobby");
  } catch (e) {
    console.error("[GW-SM] " + ((e && (e.stack || e.message)) || e));
  }
})(window);
