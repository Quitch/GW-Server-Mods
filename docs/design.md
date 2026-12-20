# Design

## Why Galactic War needs this

Community Mods excludes Galactic War from its own `startGame` wrapper with a single
early-return in `ui/main/game/community_mods/states/connect_to_game.js`:

```js
if (window.gNoMods || mode.substr(-2, 2).toLowerCase() == "gw") {
  model.gameModIdentifiers([]);
  model.companionModsChecked(true);
  model.needsServerModsUpload(false);
  return oldStartGame(region, mode, startParams);
}
```

The branch it skips — `activeServerModIdentifiersToMount()` → `checkCompanionMods()` →
`mountServerMods()` → call through — is complete and generic. Galactic War simply never
reaches it, so no server mod is mounted, the referee cannot read the mod's unit specs, and
the server starts with `commanders:[null]`.

## Chrome 40

Shipped code runs in Coherent UI's Chrome 40. No `let`, arrow functions, template literals
or `class`; a parse error takes out the whole script rather than the line. `eslint.config.mjs`
is the executable statement of that limit and its whitelist is exhaustive — no entry means
no. `ko`, `_` (lodash 3.9.3), `$` and `api` are globals, and every scene shares one JS scope,
which is why each module is an IIFE that guards against being loaded twice.

## Promises

Inside this mod every chain is native, because every chain carries an engine promise.
Everything that **leaves** the mod is a jQuery promise, adapted with `ns.jq`.

jQuery 2.1.4 decides what is a promise by looking for a `promise` **method** — see
`$.when` and `deferred.then` in `media/ui/main/shared/js/thirdparty/jquery-2.1.4.js`. An
engine promise, which is what every `api.*` call returns, has `then` and no `promise`.
So `$.when(api.content.remount())` treats the engine promise as a plain value and
resolves immediately: the wait is skipped with no error, no rejection and no log line.
A native promise is invisible to `$.when` for the same reason — it has no `promise`
method either — so a chain cannot mix the two.

Native promises adopt any thenable, engine promises included, so `Promise.resolve` and
`Promise.all` cannot fail this way. `Promise` is Chrome 32, inside the Chrome 40 limit,
and `eslint.config.mjs` whitelists it. `Promise.allSettled` is Chrome 76 and is not
available; `shared/promise.js` supplies `ns.settled`, which neutralises each input first
so one failure cannot cancel the rest.

`ns.jq` builds a `$.Deferred` from a thenable. Everything the mod hands out goes through
it, stock callers and other mods alike:

| What is handed out                       | Who reads it                                                                                                                                                                |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api.file.unmountAllMemoryFiles`         | `gw_play/gw_referee.js:24`, `:202`, `replay_loading.js:158`, Community Mods `states/replay_loading.js:80`                                                                   |
| `CommunityModsManager.remountClientMods` | `gw_play.js:202`, `:218`, Community Mods `transit.js:107`, `:130`, `start.js:332`, `gw_referee.js:20`                                                                       |
| `api.net.startGame`                      | `connect_to_game.js:709`                                                                                                                                                    |
| `api.content.remount`                    | Community Mods `community-mods-manager.js:3045`, inside `mountClientMods`                                                                                                   |
| `model.fight`                            | GW-AI-Overhaul's own `model.fight` wrapper in `gw_play/launch_progress.js`, which passes it to `progress.settle`                                                            |
| `ns.mount.run`                           | GW-AI-Overhaul `mountRoot` in `shared/race_mods.js`, through `$.when`                                                                                                       |
| `ns.manifest.load`                       | GW-AI-Overhaul `installedRaces` in `shared/race_mods.js`, and `enabledServerZipMods`, `serve`, and `installedBiomeMods` in `shared/gwo_biome_mods.js`, all through `$.when` |
| `ns.manifest.detectClientRelevance`      | nothing outside this mod today; it is on the public namespace and returns a promise                                                                                         |

`ns.mount.run` wraps inside `run` rather than at the export, so concurrent callers still
share one object. The native chain underneath is what `shared/hooks.js` and
`connect_to_game/start.js` build on, and a native promise adopts a jQuery one, so those
internal callers are unaffected.

`icon_atlas/icons.js` is the exception, and stays native end to end: the icon_atlas scene
loads it alone, without the shared modules, and stock discards its value at
`icon_atlas.js:163`. `$.ajax` stays as the HTTP client — its return is a thenable, so
native code consumes it — and Community Mods' own `$.Deferred`s are adopted the same way.

## Seams assigned after mod scripts run

Three separate functions this mod wraps do not exist, or are replaced, at the moment a
scene mod loads:

| Seam                                   | When it is assigned                                                         |
| -------------------------------------- | --------------------------------------------------------------------------- |
| `api.file.unmountAllMemoryFiles`       | Replaced by Community Mods' `gw_referee` state script after the scene loads |
| `handlers.request_client_mod_manifest` | Assigned by `connect_to_game` during its own setup                          |
| `model.send_message`                   | Created in `app.registerWithCoherent`, which runs _after_ `loadSceneMods`   |

Each is taken with an `Object.defineProperty` accessor that re-wraps whatever is
assigned, rather than reading the value once. `api.content.remount` is taken the same
way for a different reason - it exists at load time, but the same accessor shape costs
nothing and survives a reassignment - see "The content catalogue". A repeating timer would
be the wrong tool: it is a race, and it stops defending after a fixed number of tries.
**Anything a scene sets up during its own boot should be taken this way.**

## Mounting

Two mounts per server mod, both needed:

| Mount                                | Who does it                              | Why                                                                                                                                   |
| ------------------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `/server_mods/<id>/` and `mods.json` | `CommunityModsManager.mountServerMods()` | What the server reads, including the `mount_order` manifest                                                                           |
| `/`                                  | `shared/mount.js`                        | Galactic War's referee generates unit specs client side from `spec://pa/units/…`, and `/server_mods/<id>/` is not on that lookup path |

No mod is named in the code and no unit specs are bundled. The set comes from
`CommunityModsManager.activeServerModsToMount()`, minus the manager's own generated
`community-mods-server` aggregate, which is derived from the others and so is not something a
player can be missing.

### Which mod wins a path

Two mods can ship the same file. In a skirmish, the server mod listed first in `mods.json`'s
`mount_order` wins it, on the server and on the client. An earlier probe-mod test, on labs build
124743, measured this on the server. That order is ascending `priority`, because lodash 3.9.3
ignores Community Mods' `"desc"`, and equal priorities keep Community Mods' install order. On a
skirmish client, every server mod also beats every client mod, companions included. Among client
mods, the one listed last in the client `mount_order` wins: the one with the highest `priority`.
A skirmish server mounts the client zips under `/client_mods/` and never overlays them, so no
client mod reaches it.

A Galactic War client starts with two layers. Community Mods' client overlay, which the content
remount builds from `/client_mods/mods.json`, sits above everything mounted at `/`, so every client
mod beats every server mod there. Below it, at `/`, the engine serves the zip mounted last. A
battle's server has only the root layer. It inherits the client's root mounts in the order the
client made them, and its log lists them as `Mounted zip file … as /`. It overlays no client mods.

A skirmish client has a third layer above the client overlay: the server-mod file data, which
`api.mods.mountModFileData()` adds. Stock `connect_to_game` makes that call when the server sends
`mount_mod_file_data`, which a Galactic War server never sends. This mod makes the call itself (see
The server-mod layer), so a battle's client matches a skirmish client on every path:

| Shared path         | Skirmish client      | Skirmish server | Galactic War battle client | Galactic War map     | Galactic War server  |
| ------------------- | -------------------- | --------------- | -------------------------- | -------------------- | -------------------- |
| Server v server mod | first in mount order | first           | first in mount order       | first in mount order | first in mount order |
| Server v client mod | server mod           | server mod      | server mod                 | client mod           | server mod           |
| Client v client mod | last in client order | neither loaded  | last in client order       | last in client order | last in client order |

"Galactic War map" is `gw_start` and `gw_play`. The Galactic War server's client mods are the paired
client mods, the only ones mounted at `/`.

`rootMountOrder` mounts the paired client mods first, in Community Mods' client order, and then the
server zips in reverse `mount_order`. The root layer then follows a skirmish client's order: the
first server mod wins, every server mod beats every companion, and the companion with the highest
priority beats the others. `mount.state().mods` and everything else keep `mount_order`. Before
this, the root mounted the server zips in `mount_order` and then the companions. So the
last-listed server mod won, and every companion beat every server mod. A mod given a low priority
number to override another lost only in Galactic War.

Mounting a zip that is already mounted moves it to the end, so a batch that mounts the set again
after it changed puts every zip back in order. The batch still starts every mount at once: in
every run measured, the engine registered the mounts in the order they were called.

The reverse server order was measured on build 124731, on CEF and on Coherent, with four probe
server zips at priorities 90 and 100 and no client zips. Before it, `coui:/` in `gw_start` and
`gw_play` and a battle's unit specs all held the copy of the mod listed last. After it, all three
held the copy of the mod listed first, for two mods at different priorities and for two at the
same one. The second-to-last zip mounted was padded to 60 MB, and the small zip mounted after it
still won the path they share. Mounting the last-listed zip again by hand gave it back every path
it shares, and the next `mount.run` put the first-listed mod back in front.

The client layers and the companions-first order were measured on build 124731, on CEF only, with
the same four server zips and three client zips at priorities 90, 100 and 110. Two of the client
zips were companions of a server zip, and one was not. Each pair of mods shared a file of its own.
The reads were taken in a skirmish lobby and its `live_game`, and in `gw_start`, `gw_play` and a
battle. The order was then checked in the battle server's log.

A co-op viewer mounts the host's mods in its own `mount_order`. A mod's `priority` comes with its
version, which the viewer must match for any mod it has to render, so only two mods at the same
priority can order differently there: by each machine's install order.

#### The server-mod layer

No root mount order can reach the client overlay: a root mount made after it still loses to it.
The server-mod layer can. It is built from the server zips Community Mods mounts under
`/server_mods/`: the mods that `/server_mods/mods.json`'s `mount_order` names and whose zips are
mounted there, in that order. A host whose Community Mods list still named a disabled mod, whose
zip it had not mounted, got a layer without that mod. The layer needs three things in turn: those
mounts, a content remount after them, which logs `Mounted 5 of 9 loaded filesystem server mods`,
and then the call. After a skirmish connect, `api.mods.getMounted("server")` lists the server
mods; in a Galactic War battle without the call it lists none.

The layer lasts until the next content remount or the connect's `Resetting game state`, and both
drop it. The zips survive both, and after the connect the call on its own puts the layer back.
Mounting the server zips again after the call keeps it. `shared/file_data.js` makes the call in
every scene that builds a battle's unit specs:

- In `gw_play`, after every content remount that goes through the hooked accessor (see The content
  catalogue). The referee's teardowns each run one, and the referee then generates the battle's
  unit specs from `spec://` reads, so the specs the server gets hold the server mod's copy.
  `mount.beforeContentRemount` mounts the server zips as well as the root zips, because the
  teardown before that remount dropped both.
- In `gw_lobby`, before the lobby handles `gw_config`. The connect has dropped the layer, and the
  lobby builds this client's own tagged unit specs from `spec://` reads when the config arrives,
  then mounts them over the server's files. Without the layer there, the client's specs hold the
  client mod's copy while the server sims the server mod's: with the call in `gw_play` alone, a
  probe stat read 1110 in the client's `model.unitSpecs` and 1001 in the spec the server cooked.
  `fileData.hold` keeps the handler until the call settles and then passes it the latest config.
  The lobby asks for the config every second for 120 s, so the 15 s cap leaves it time. A co-op
  viewer has no connect of its own here: it enters the battle on the host's server state, and its
  zips were mounted by `gw_play`'s run, after its last reset. The call alone logged `ok` there and
  the layer was empty, with the same 1110 against 1001. So on a viewer, which `gw_campaign_role`
  names in this scene, the call mounts the host's list (below), runs a content remount and only
  then makes the call. With no stored host list it skips with `the host's server mods are not
known`. A role left at `viewer` by an exit to the main menu (see The co-op guard) never reaches
  a solo battle: `gw_play` resets it to `solo` when it loads without `gw_campaign`, and a former
  viewer's solo battle with the role and no host list planted before that load mounted the full
  layer. Neither this scene nor `gw_reconnect_loading` reloads on a remount; only
  `live_game` does, through `server_mod_info_updated`.
- In `gw_reconnect_loading`, before it handles `memory_files`. A co-op player who joins a battle
  already in progress goes through that scene instead of `gw_lobby` (stock `connect_to_game.js`
  sends a connect there when the server reports `gw_campaign_active`), and it builds this
  client's specs the same way. Solo Galactic War has no reconnect: `start` refuses one. So only a
  co-op viewer reaches this scene, but stock sets `gw_campaign_role` only in the scenes after it,
  so the scene tells the call it is a viewer's, and the call takes the stored host list (see The
  co-op guard). It skips with `the host's server mods are not known` when none is stored. On a
  join right after PA starts nothing may have mounted the server zips, so the call mounts them
  through Community Mods first, then does what it does for a viewer in `gw_lobby`. The scene loads
  Community Mods, whose store is read after the scene's scripts run, so the call waits for that
  read before it decides. A join while the battle is still landing goes from `connect_to_game`
  straight to `live_game`, without this scene: the server sets `gw_campaign_active` on a client's
  state only in `playing` (`server-script/states/playing.js`), not in `landing`. Measured once:
  that client had no server mod content at all, which predates the layer. `mods.json` was not
  mounted, `model.unitSpecs` held 209 specs against 286, `live_game` logged `gwCoopMode=false`
  with no tagged specs, and three probe stats read the client copy or stock. Left as is by
  decision: the layer alone would not make that client correct, and a remount in `live_game`
  reloads the page.

`live_game` keeps the layer from `gw_lobby`. It is gone in `gw_play` after the battle, and in
`start` after leaving Galactic War.

The map in `gw_start` and `gw_play` stays without the layer until a launch's first teardown, so
there a client mod's copy of a path that a server mod also ships still wins. A launch that stops
after a teardown, such as a co-op launch that stock aborts when it cannot build a clean shared
referee, leaves the layer on the map until `gw_play` loads again. The layer needs a content
remount, and a remount on the map freezes the UI for seconds (see The content catalogue). What the
map reads through `coui:` is portraits, card art and icons. The map is left uncovered on purpose.
Across the maintainer's installed mods (12 server, 36 client and GWO), the one path that a server
and a client mod both ship with different content and that the map shows is the Exiles Taurus
commander thumbnail in `gw_start`'s saved-war list, and both copies are the same picture at
different sizes. The map draws planets from biome icons, not terrain textures, and stock card art
is Galactic War's own.

Community Mods' list names the viewer's server mods, not the host's, so a viewer that runs a
server mod the host does not would get it in its layer, on that client alone. In `gw_lobby` and
`gw_reconnect_loading` the call therefore loads the host's list instead:

1. It reads Community Mods' list from `coui://server_mods/mods.json` and keeps the entries of the
   mods the host lists: those the stored host list names, and those that declare `galacticWarMod`,
   which the guard has already matched. When every server mod the viewer runs is kept, it loads
   Community Mods' list unchanged and skips to step 4.
2. It writes the kept list as the only file of a zip, with JSZip, and saves it to
   `/download/gw-server-mods-host-server-mods.zip` with `api.download.start` from a `data:` URL.
   Both are in `boot.json`, so every scene has them. A save of the same name replaces the file,
   mounted or not.
3. It mounts that zip at `/server_mods/`, where the zip mounted last serves `mods.json`, and reads
   `mods.json` back. It goes on only if the list served is the one written. A memory file at that
   path does not shadow Community Mods' zip; a zip does.
4. It runs a content remount and makes the call.
5. It mounts Community Mods' server zip again, from the `installedPath` its own entry in the list
   gives, and reads back that Community Mods' list is served. There is no zip unmount, and a local
   server started later inherits the client's mounts, so the list must be put back. A failure is
   logged as `Community Mods' server mod list was not restored`.

Community Mods' own generated mod, `community-mods-server`, is left out of the host's list. Its
`ui/mods/ui_mod_list.js` and any merged `pa/units/unit_list.json` are built from the viewer's
mods, extras included, so its UI list would load the extra mod's scene scripts in the battle;
`shared/server_ui.js` loads the host's set instead. The cost: when the host and the viewer share
two or more server mods that each ship `pa/units/unit_list.json`, the viewer's layer holds no
merged list. That case was not measured.

Where it cannot do this, the call skips and the viewer keeps the client overlay's order:
`Community Mods' server mod list is not mounted` when `mods.json` is missing or has no
`community-mods-server` entry, and `the host's server mod list could not be mounted` when the zip
cannot be written, saved within 5 s, mounted or read back. Elsewhere, as after a content remount
in `gw_play`, there is no remount to load a list, and a viewer that runs a server mod the host does
not list skips with `server mods the host does not list are active`.

The stored host list is the one the co-op guard matches, so it leaves out every server mod the host
classifies as not client-relevant (see Which server mods have to match): Queller AI, for example.
A viewer that runs such a mod counts it as one the host does not list, even when the host runs it.
In `gw_lobby` and `gw_reconnect_loading` that viewer takes steps 2, 3 and 5 in every battle, and
its layer leaves the mod out. In `gw_play` it skips. No spec changes, because a client reads no AI
file; the cost is the zip round trip. This is kept on purpose. Counting those mods as shared cannot
tell a mod the host runs from one it does not, and a viewer whose AI mod the host does not run
would then load Community Mods' list unchanged, `community-mods-server` and any scene scripts that
mod ships included. Telling the two apart needs the host to publish its full server mod list.

The call never rejects. It is capped at 15 s, counted from before the installed-mods reads it
waits on, until a viewer's content remount starts. A cap that fires before then starts nothing
more and puts Community Mods' list back. After it, the call waits for the remount, the call and
the restore without a bound, so the held handler never runs while the content is being rebuilt.
The log records each outcome: `server mod file data mounted` with `ok`, `partial`, `empty`,
`failed` or `timeout`, or `server mod file data not mounted: <reason>`. `ok` means
`api.mods.getMounted("server", true)` names the mods of the list loaded; `partial` adds both lists;
`empty` means it names none. A call that settles after the cap, or fails after it, is logged as
`server mod file data settled after the cap`: the specs read before it landed hold the client
mod's copy. The call took 12 to 257 ms in every run measured, and a viewer's whole sequence 703
and 969 ms.

The call does not check the `connect_to_game` record of whether the battle is a Galactic War one:
in `gw_play` that record is the one the last connect left, a skirmish's included, and every scene
that makes the call is a Galactic War one.

With the layer, every server mod beats every client mod in a battle, as in a skirmish, GWO
included. Exiles' copy of `pa/ai/platoon_templates/platoon_templates.json` replaced GWO's copy in
a battle's `live_game` and in the config the battle's server received. By the same rule, Queller
AI's three `pa/ai_queller/q_*/unit_maps/ai_unit_map.json` replace GWO's copies when both mods are
enabled. That was found by comparing the installed files, not measured in a battle.

The layer was measured on build 124731 on 2026-12-06, on CEF and on Coherent with the probe zips
above, and on CEF with GWO `develop`, Legion, Bugs, Exiles, commander-merge and build-bar-tabs. In
a battle's `live_game`, every pair of probe mods read as a skirmish client reads it, and
`model.unitSpecs` held the same probe stat as the spec the server cooked. A second battle after a
surrender read the same. With the real mods, 528 of the 530 unit specs that carry a cost or a
health held the same values in `model.unitSpecs` as in the server's config; the other two differed
by float rounding. Hiring to connect took 6.2 s against 5.9 s
and 7.6 s without the layer with the probes, and 18.0 s against 17.7 s with the real mods. Connect
to `live_game` with the real mods took 14.8 s against 13.9 s.

The viewer's path was measured on build 124748 (CEF) on 2026-12-06, with two clients on separate
user data folders, so that each had its own Community Mods zip. The host ran three of the probe
server zips and the viewer all four. In the battle's `live_game` the viewer's layer held the
host's three, the engine logged `Mounted 3 of 9 loaded filesystem server mods`, and the three
probe stats in `model.unitSpecs` matched the specs the server cooked: 1002 on the stat the fourth
mod sets to 901. `coui://server_mods/mods.json` named all four again afterwards. The viewer then
quit and joined the running battle from a fresh start, through `gw_reconnect_loading`, and read
the same.

### More than one faction

Every faction server mod ships its own `pa/units/unit_list.json` — registry files have no
append mechanism — and the root mounts shadow each other, so with Legion, Bugs and Exiles
active only one zip's list survives and the battle has one faction's units. The specs
are all there; only the registry is lost. The referee reads that registry client side
(`gw_referee.js` fetches `spec://pa/units/unit_list.json`), so the server's own mount-order
merge never reaches it.

`mergeUnitList()` therefore reads the base game's list and each mounted zip's
`/server_mods/<id>/pa/units/unit_list.json`, unions them, and mounts the result
at `/pa/units/unit_list.json` with `api.file.mountMemoryFiles`. It is a memory file, so every
`unmountAllMemoryFiles` drops it — and every unmount already re-runs the mount through the
hooks, so it comes back with the zips. The referee then overwrites the same path with the
cooked superset it derived from the merged list, in the order the hook wrapper guarantees.

A root-only run re-shadows that memory file: its zip mounts land at `/` after the merged
list was mounted, and the VFS serves whichever mount happened last — measured in `gw_play`
as `coui://pa/units/unit_list.json` dropping from 575 units to 332 after
`mount.run({ rootOnly: true })` and returning to 575 after a full run. GWO issues exactly
that sequence when it primes race cells, so `mountRootOnly` re-mounts the payload of the
last merge, cached in module scope, after its root mounts settle. It cannot call
`mergeUnitList` instead: the merge reads each mod's list through `spec://server_mods/<id>/…`,
and those mounts exist only once `CommunityModsManager.mountServerMods` has run on the battle
path, which `gw_start` never does. The cache is scene-scoped on purpose: the harmful sequence — a battle mount followed by a root-only
one — happens inside `gw_play`, `gw_start` has no merge to restore, and a merge carried
across scenes could name the wrong mod set. The restore must also never run after the
referee's cooked overwrite, which holds because no scene issues a root-only run once a
battle is under way — keep it that way.

#### Where the base list comes from

The base game's own list cannot be read at merge time. `mountAtRoot` puts every active
faction zip at `/`, each of those zips ships `pa/units/unit_list.json`, and this mod is the
only thing that mounts at the root — Community Mods mounts under `/server_mods/<id>/` and
`/client_mods/<id>/` — so from the first root mount onwards `coui://pa/units/unit_list.json`
returns whichever faction mounted last. There is no `pa_ex1` path to read instead: `pa_ex1`
is mounted onto `pa` before mods are, so only `/pa/...` exists at runtime.

The shadowing faction is itself active, so its list is already in the merge through its own
`/server_mods/<id>/` read. A read taken at merge time therefore contributes nothing, and any
base unit that no active faction lists would be dropped: Bugs omits four (`radar_jammer`,
`tank_jammer`, `tank_anti_nuke`, `orbital_mine`), so a Bugs-only war would lose them, while
enabling Legion or Exiles alongside would bring them back because those two carry the full
base list. A list whose effect depends on which _other_ mods are enabled cannot be expressing
intent, which is why this is treated as a loss rather than a removal.

`captureVanillaUnits()` runs before the first mount of a run and caches the read in
`sessionStorage`, so the first scene of the process captures the unshadowed list and every
later scene reuses it. A base list that cannot be read falls back to the union of the mod
lists: it costs four units in one faction combination, and must never cost a battle.

Only a read taken before the first root batch of the process is the base list, so a failed
read is not retried after one. Each root batch sets `gw_server_mods_root_batch` in
`sessionStorage` as it starts, and so does a page that finds an earlier page's zips still
mounted through the root mount record. Once it is set, a missing base list stays missing: a
retry would store the list of whichever faction zip mounted last, and every later merge would
carry that faction's units even after it is disabled. A reset that unmounts the zips leaves the
mark in place, which costs only the fallback above.

The same step also sets a page flag, so a page whose `sessionStorage` cannot be written still
stops after its own batch. It does not cover the next page: there the first run reads the base
list before it reads the root mount record. With an unwritable store the base list itself
cannot be kept either, so every new page reads it again, with or without the mark.

**`spec://` caches each path it reads until the engine next rebuilds its file system.**
Measured on build 124739 with a memory file at a path of its own: after a first `spec://`
read, a new file mounted at that path showed through `coui://` but not through `spec://` in the
same page (CEF and Coherent), nor after a `reloadScene` or a page change (CEF). Every
rebuild (the one that logs `Mounting …\media\ as /` and then `Init mods`) made `spec://` read the
path again: `api.content.remount()` (CEF and Coherent), and entering `start`, a Galactic War
connect, and leaving a battle (CEF). A path that returned 404 is not cached (CEF). `coui://` has no such cache, and the base list
is read through it (with a cache-busting query, which `spec://` rejects).

The referee always reads after a rebuild. Stock `gw_referee.js`, and GWO's copy of it, read
`spec://pa/units/unit_list.json` inside `api.file.unmountAllMemoryFiles().always(…)`.
Community Mods answers that unmount with `remountClientMods`, which ends in
`api.content.remount()`, and the hooks mount the zips and the merged list again before the
callback runs (see [Keeping the mounts](#keeping-the-mounts)). Measured in `gw_play` on both backends: with Bugs
dropped from the set and the run repeated, `spec://` kept the earlier 687 units while
`coui://` held 558, and the referee's own sequence (the unmount, then the read) returned 558. So
a faction enabled or disabled during a session reaches the next battle without a restart, and
nothing here needs to track what `spec://` holds. With Community Mods' merge turned off the
read order is the same, so the referee reads whichever zip's list is mounted at the read; that
case was not measured in a battle.

Community Mods generates a merged list of its own in `community-mods-server.zip`, but only
when every mod's `unitList` had been populated by its asynchronous filesystem scan at the
moment the zip was regenerated; a copy without any list was observed. It is not used as a
source for that reason. Community Mods' `mergeUnitServerMods` switch is honoured: when a
player has turned merging off, this mod does not merge either.

### Folder-installed server mods do not work

A server mod installed as a folder rather than a zip cannot be reached by the client.
`zip.mount` returns `false` for a directory and there is no directory equivalent, so its
content never arrives at the VFS root: the referee cannot read its unit specs and the
renderer has no models. Nothing here fixes that, so it raises `filesystem_server_mod` for
every folder mod it is asked to mount and tells the player to install the mod as a zip
instead.

Skirmish can use folder mods because the base game has two channels that carry a server
mod to a local server. Galactic War can use only one of them.

A zip goes through `api.file.zip.mount`. The archive becomes memory files, and a local
server inherits memory files (`ui/main/shared/js/api/file.js:87-91`). Community Mods uses
this channel for zip mods only. `mountServerMods` iterates `activeServerZipMods`, which is
`activeServerMods` without its `fileSystem` entries
(`ui/main/game/community_mods/community-mods-manager.js:2047-2055`, `:3079-3098`).

A folder goes through an engine upload after the server has started. The engine shows
`server_mods/` folders in the client VFS at `/server_mods/<dir>/`. That is enough for
Community Mods to list them and read each `modinfo.json`
(`community-mods-manager.js:2705-2757`, which tags each one `fileSystem: true`). The engine
does not overlay the folder's content onto `/pa/`. The upload has three steps:

1. On the redirect to `new_game.html`, the client sends `mod_data_available`
   (`ui/main/game/connect_to_game/connect_to_game.js:987-1011`).
2. The skirmish lobby state answers with an auth token
   (`server-script/states/lobby.js:2188`, handler registered at `:2466`).
3. The client calls `api.mods.sendModFileDataToServer(token)`. This native call streams
   the folder over the socket. The server mounts the files and replies
   `mount_mod_file_data` (`lobby.js:2253`).

Three independent gates close that upload channel to Galactic War. Any one of them is
enough:

- The client sends `mod_data_available` only on the `new_game.html` redirect, and only
  when `needsServerModsUpload` is set. Galactic War redirects to `gw_lobby`. The Community
  Mods wrapper quoted at the top of this document clears `needsServerModsUpload` for every
  `gw` mode.
- Only `server-script/states/lobby.js` handles `mod_data_available`.
  `server-script/states/gw_lobby.js` has no handler for it, so a Galactic War server
  cannot issue the token even when the client asks.
- The upload delivers files to the server only. This mod mounts zips at `/` because the
  client also needs the content. The referee reads unit specs and merges unit lists.
  `gw_start` reads specs and portraits. `live_game` needs models and icons. An upload
  channel would satisfy none of those.

The client cannot substitute a mount of its own for the folder. The only partial route is
to list the folder recursively, fetch each file over `coui://server_mods/<dir>/...`, and
mount it at `/` with `mountMemoryFiles`. That covers JSON files such as specs and AI data.
It does not cover binary art, because `mountMemoryFiles` takes string content. A rendered
faction cannot work that way, so this mod does not attempt it. The upload is not a robust
channel even where it exists. In skirmish tests it stalled with
`send() failed, err=10055` and left `connect_to_game` on "UPLOADING SERVER MODS" with no
timeout.

To probe whether a folder mod's content is visible, use a path that only the mod adds,
such as `pa/units/l_*`. A path that the base game also ships proves nothing.
`coui://pa/ai_queller/...` resolves from the stock `pa_ex1/ai_queller/` with or without a
folder-installed Queller.

The alarm is raised for an AI-only folder mod such as Queller too, because its AI files are
lost as well. The Galactic War server never
receives a folder mod's files, and the referee reads AI files from the client's `/pa/`: the
stock referee reads the unit maps there, and GW-AI-Overhaul reads every AI file there to
build each battle's AI trees. The memory-file route above could carry an AI-only mod's JSON,
but this mod does not take it.

Folder-installed **client** mods are unaffected - `client_mods/` folders do reach the root,
confirmed against a companion supplying textures from one.

### Before a war exists

`gw_start` has no Community Mods, so `manifest.js` reads the manager's own store there
through the stock `db` extender (`installedModsDB` / `installed_mods`), read-only: the
extender writes back on change and creates the record when the key is missing, so the
observable is never written and the read is skipped when the key is absent.
`manifest.load()` performs that read once; with Community Mods present it resolves at
once, and `activeServerMods()` answers from whichever source is there.

`mount.run({ rootOnly: true, remountContent: false, afterModuleLoads: true })` is what
`gw_start/mount.js` asks for: the root mounts, nothing else - the scene reads specs and portraits through `coui:`,
which the zip mounts alone serve, and the content remount freezes the UI for seconds.
There is no `/server_mods/` mount because there is no manager to make it and no server to
read it, no unit-list merge because no referee runs here, and no probe of `mods.json`
because it does not exist. There is also nothing to restore on the way out: the merge
cache is scene-scoped and `gw_start` never merged. Its purpose is to let a Galactic War mod show a server mod's
commanders — specs and portraits — before the war is created. A battle mount still refuses
to run without Community Mods, since the `rootOnly` path is the only one the fallback
listing is fit for: re-mounting the merged unit list under a running battle would replace
the referee's cooked one.

#### Mounting after the scene's module loads

While a zip mount runs, every `coui:` read blocks. In `gw_start` the 18 root mounts (9 server
zips and their paired client zips) took about 2.25 s and started during the scene load, so
other mods' `requireGW` module loads stalled behind them and the setup screen was ready
seconds late. `afterModuleLoads` therefore holds the mounts until the page's RequireJS loads
have settled. `manifest.load()` and `captureVanillaUnits()` still start at once; the wait runs
beside them and shows as the `wait` stage of the `mounted server mods` log line. The root
generation is read once the wait is over, as the mounts start.

- **Settled** means that no RequireJS context (`requirejs.s.contexts`, read through `window`)
  has anything in its `defQueue` or an own `registry` entry that is `enabled` and has not
  failed. An errored module stays registered for good, and so does every entry that depends
  on it, directly or through other entries: RequireJS 2.1.11 calls their errbacks but sets
  `error` only on the module that failed. The same holds for a `require` callback or
  `define` factory that threw: with the stock `req.onError` the throw escapes `check()`, so
  the entry is never cleaned up and stays `defining`, which between two polls nothing else
  can leave it. An entry that is errored or `defining`, or whose `depMaps` lead to one,
  therefore counts as failed; otherwise one missing file or one throwing callback would hold
  the wait until the cap. One case is left to the cap on purpose: a callback that throws
  while RequireJS is announcing that its dependency has loaded aborts that announcement, so
  other entries waiting on the same module never hear of it and stay pending with nothing
  marking them. Measured in `gw_start`, that stranded the stock page's own `require`, which
  the throw had already broken; telling such an entry apart from a slow load would mean
  guessing at RequireJS's internal bookkeeping.
- **Two quiet checks in a row, 50 ms apart.** A `requireGW([...])` call registers only after
  RequireJS's own `nextTick`, and when a freeze ends the overdue timers run in due-time order,
  so a single quiet check can come before another mod's registration.
- **A cap of 200 checks**, about 10 s (12.5 s was measured while the scene was busy, since late timers stretch each interval). The page sets `waitSeconds: 0`, so a load that never lands never
  expires; at the cap the mounts go ahead and the log names how many loads were pending.
- **Why a poll.** RequireJS has no settled event: `req.onResourceLoad` is one global slot that
  other mods may own, and it fires only for `define`s. The rule against timers in "Seams
  assigned after mod scripts run" is about taking seams, which this is not. The registry does
  drain without the mounts: in the measured setup (35 client mods) the scene's modules all
  defined while the mounts were held, so the wait cannot deadlock on its own mounts.
- With no `requirejs` on the page there is nothing to wait for, and the run mounts at once.

The run in flight is shared as before, so a Galactic War mod that calls
`mount.run({ rootOnly: true, remountContent: false })` in `gw_start` waits with it, without
this mod knowing about that mod. The consequence is that `state().mounted` turns true later
than the scene's own scripts: a mod that reads modded specs in `gw_start` must call `mount.run`
and wait on what it returns, as GW-AI-Overhaul does, rather than read `state()`.

**`sessionStorage` is per panel, not per process.** Measured in a battle: `live_game` held 50 keys
including the scene list, and `live_game_build_bar` held one (`dev_mode`) and could not see it.
`localStorage` is shared - a value written in `live_game` reads back in `live_game_build_bar`. The
scene list therefore lives in `localStorage`, because the panel that needs it earliest is the one
that cannot see a `sessionStorage` write. The classification stays in `sessionStorage`: the gate
reads it in the same panel that wrote it.

A faction can ship its build bar data in the **server** mod. Bugs and Exiles both put their
build groups and their `SpecIdToGridMap` entries in `shared_build.js`. Legion does not - its copy
is in the paired client mod, which the game always loads - so Legion alone never shows the problem.
`SpecIdToGridMap` has no entry for a unit whose script never ran, and `live_game_build_bar.js`
then puts that unit in a `misc` group that no tab shows. The player sees an empty build bar and
no error. This mod therefore needs a scene entry for **every** scene a server mod can ship UI in,
not only the scenes this mod has work of its own to do in.

The entry alone is not enough. `build.js` reads `scene_mod_list["shared_build"]` while the panel's
own scripts are still to come, so `serverUi.load` must find the scene list **synchronously**. With
no list in hand it reads the store and loads late, and a late load is as good as no load here: the
build set captures `SpecIdToGridMap` when it is built, and a faction whose entries arrive after that
has every unit stamped `misc`. `makeBuildLists` then drops a unit whose buildables are all `misc`,
`parseSelection` cannot resolve the selected commander, and the player has no build bar.

`gw_coop_per_player_loadout` gets the shared modules for the same reason and nothing else:
a co-op viewer picks a commander there, and a Galactic War mod offering a server mod's
commanders needs the root mounts to read their specs and portraits. No scene script of
this mod's own runs there - the Galactic War mod calls `mount.run` itself when it has a
reason to, so a viewer who is not choosing a modded commander pays nothing.

## Keeping the mounts

Community Mods' `remountClientMods()` calls `unmountAllMemoryFiles`, which drops the root
mounts partway through battle setup. Wrapping that function once is not enough: the Community
Mods `gw_referee` state script reassigns it after the scene loads. `shared/hooks.js` installs
an accessor so whatever is assigned gets re-wrapped, which is deterministic where a repeating
timer is a race that also gives up after a fixed number of tries.

### Only for a Galactic War connect

`connect_to_game` is also every skirmish, saved game, replay and multiplayer join, where
Community Mods mounts the server mods through its own server channel. With the hooks
installed there, each remount Community Mods makes for its companion client mods also
mounted every active server zip at `/`, merged the unit list and verified it: an AI skirmish
with ten server mods reached its lobby in 27 s instead of 17 s (measured 2026-10-23).
`connect_to_game/start.js` therefore installs them only for a Galactic War connect:

- A start (`action=start` in the URL) is Galactic War when its `mode` ends in `gw` (solo)
  or is `gw_campaign` (co-op host). A battle resumed from its save starts as `loadsave`
  (`gw_play.js:4960-4966`), like any saved game; it counts when `connect_fail_destination`
  is the `gw_play` page, which `gw_play` sets before every connect and clears as it loads.
- A join or reconnect URL carries only the content, so what the sending scene stored is
  read instead, from sessionStorage, or from the engine's `gSessionBackup` where
  sessionStorage has no value, as ko's session extender reads it. Where
  `game_server_setup` is set, it decides: `gw_campaign` (an invite, a co-op restart), or a
  `game_type` of `GalacticWar` (the server browser). The main menu's Reconnect clears it,
  and only then does `reconnect_to_game_info` decide, by its `setup` or `game`; it outlives
  the game it describes, so it must not outrank a current mark.

A `connect_fail_destination` left from an earlier war errs towards installing them for a
saved game, which is the old behaviour. Any other connect skips them, forgets the
stored scene list, and marks the battle as not Galactic War for the battle panels' server
mod UI (see [Server mod scene scripts](#server-mod-scene-scripts)): with no hooks, no mount
runs to rewrite the list, and a list left by an earlier war would load in this battle.

### Mount generations

Zip mounts at `/` are dropped by that same `unmountAllMemoryFiles`, and by nothing else in a
scene's life, so `mount.js` counts teardowns rather than probing the filesystem. The hooks bump
a **root generation** as each teardown starts; a run reads the generation when it starts - not
when it was queued, since a teardown can begin in between - and records it against the sorted
zip paths and versions its root mounts covered. A later run under the same generation and the same path set
skips the root mounts, and a root-only run that skipped them also skips the merged-list restore,
because nothing re-shadowed the memory file. The restore is therefore reached only after a
teardown. A path set that changed - a faction toggled in Community Mods - mounts again whatever
the generation, which is what keeps the 575 -> disable -> 336 -> re-enable -> 575 walk true
through `coui://`. Through `spec://` the earlier list stays until the next rebuild, and the
referee reads only after one (see "More than one faction").

The content catalogue follows the same rule: `api.content.remount()` is recorded against the
generation whose root mounts it covered, and a run whose generation is already registered skips
it. Root mounts recorded by a run that was in flight when a teardown began carry the old
generation, so the next run mounts again; a batch with a failed mount records nothing and is
retried. The generation and the catalogue record are per page: a new scene starts at
"nothing mounted" and registers the content again.

The mounts themselves are not per page. They survive every scene change - `gw_start` to
`gw_play`, a battle and the return from it, co-op entry - and re-mounting a zip that is already
mounted is not cheap: about 2.3 s for 20 zips on `gw_play` entry, with every `coui:` read
blocked meanwhile. So a batch that mounted every zip also mounts a small memory file,
`/gw_server_mods/root_mounts.json`, holding each zip's path and version, and a batch clears it
before it starts, so a batch that fails or is cut short leaves no record of the set before it.
Memory files and zip mounts go together - every `unmountAllMemoryFiles` drops both, in whatever
scene it runs, hooked or not - so a record that reads back with the same set means the zips are
still there. A run whose in-page state is not current reads the record first and, on a match,
takes the mounts as current for its generation and skips the batch. An unreadable record, or
one for another set, mounts as before. The run does not wait for the record to be written:
nothing in the page reads it back.

The record is read only in a page that has seen no teardown, and trusted only if none began
while it was read. Every teardown drops the record, so after one there is nothing to find; and
the hooks bump the generation before the engine's unmount runs, so a read answered in between
would mark zips that are about to go as current. For the same reason the record is not written
once the generation has moved under the batch. Nothing re-shadowed in a skipped batch, so a
root-only run that skipped this way does not restore the merged list either - there is none in
a new page to restore.

### A faction's art is split across two mods

Legion ships its **models** in the server mod and its **textures** in the paired client
mod:

| File                              | Server mod    | Client mod      |
| --------------------------------- | ------------- | --------------- |
| `l_raptor.papa` (model)           | 183,183 bytes | absent          |
| `l_raptor_diffuse.papa` (texture) | absent        | 1,365,902 bytes |

Mounting only the server zip therefore produces a correctly shaped commander rendered
entirely in white. `pairedClientMods()` reads each active server mod's declared
`companions` array and mounts the installed client mods it names — Legion's server
`modinfo.json` declares `"companions": ["com.pa.legion-expansion-client"]`. The
dependency is stated by the mod author rather than inferred from a name. A declared
companion that is not installed is logged as `companion client mods not all active` rather
than alarmed — the right severity, since the failure is a white unit and not a broken
battle. The residual risk is a server mod that ships split art but declares no
`companions`: it gets no pairing at all, silently.

Installed, not enabled, because a co-op host's launch disables the companions. Stock
`gw_play.js` `runWithRequiredClientModsOnly` sets `enabled` to false on every client mod
outside the required `galacticWarMod` set while it hires the shared referee, then calls
`remountClientMods()`, whose content rebuild runs through the accessor. Pairing only the
enabled mods there mounted the models without their textures, and a texture that fails in
that rebuild stays failed for the battle: the restore's rebuilds do not retry it (#108).
Community Mods' own `activateCompanionMods` likewise mounts a companion whether or not it
is enabled.

### The content catalogue

Mounting makes files readable. Whether the renderer uses them depends on whether the asset
is already loaded in this process. Measured on build 124739 (CEF) on 2026-11-27, with probe
zips that shadowed stock models and with server zips that add models at new paths:

- A first load uses whatever is mounted at that moment, with or without a rebuild. Two fresh
  co-op viewers mounted the server zips at `/` after their last rebuild, had none before the
  battle, and drew a Legion commander whose model ships only in the server zip.
- A mount on its own never changes an asset that is already loaded, even after the
  filesystem refresh that the next memory-file mount logs.
- `api.content.remount()` rebuilds the content catalogue and re-resolves every loaded asset
  against what is mounted at that moment. A stock radar drew as the shadowing model after a
  rebuild with the shadowing zip mounted, and went back to stock after later rebuilds that
  ran without it. The VFS rebuild inside `Resetting game state` is assumed to do the same,
  from its identical log block; it was not tested on its own.

So the rebuild matters for the assets an earlier battle loaded. Community Mods rebuilds after
mounting its client zips, and a rebuild that runs while the root zips are unmounted resolves
those assets without them: stock art for a shadowed path. What a re-resolved model does when
its path does not exist at all was not tested; a missing unit model has crashed the client
before.

It must **not** run in `live_game`: it blanks the scene, and the models are already
loaded by then. `gw_lobby` and `gw_reconnect_loading` run one for a co-op viewer before
`live_game` loads, also on a rejoin while the battle runs (see The server-mod layer); the
rejoin measured there went on to the battle. Zip mounts themselves survive a remount - that was checked directly,
before and after.

Nothing holds the mounts in `live_game` or `gw_lobby`. Neither scene has Community Mods,
so a battle run there stops before it mounts anything, and a root-only run would read
the installed-mods store, whose set can differ from the one the battle mounted and would
re-mount every zip mid-battle with `coui:` reads blocked. No stock code tears the mounts
down in either scene - `gw_lobby.js` avoids `unmountAllMemoryFiles` on purpose - so the
mounts made in `connect_to_game` last the battle. `gw_lobby` makes only the file data call (see
The server-mod layer). On a co-op viewer that mounts one zip under `/server_mods/`, remounts the
content and mounts Community Mods' server zip again; on a host it mounts nothing.

Community Mods rebuilds it too, inside every teardown: `remountClientMods()` unmounts,
mounts its client zips and calls `api.content.remount()` - before this mod's run has put
the root zips back, so on its own that rebuild would not cover them and the run would have
to pay a second one, ~4 s each, once per referee teardown: once per solo launch, and more in co-op. `shared/hooks.js` therefore takes
`api.content.remount` with an accessor: the wrapper mounts the root zips for the active
set first (`mount.beforeContentRemount`, the same generation-checked batch a run uses) and
then the server zips, calls the real remount, and records the generation as registered
(`mount.contentRegistered`). In `gw_play` it then makes the file data call (see The
server-mod layer) before it settles. The run queued behind the teardown then finds its root
mounts current and its content registered, and skips both. This mod's own `remountContent()`
also goes through the accessor; the check finds the root mounts current, and the call is the
real remount plus the record. A battle run mounts the server zips on every run, so a run after
the accessor mounts zips that the accessor has just mounted. With four server mods that mount took
675 ms and 726 ms. A build that skipped it for the same generation and set saved nothing: the
unit-list merge after it took 752 ms instead, and the referee hiring to `connect_to_game` took
9.0 s in both. So the skip was not kept. The accessor exists only in the scenes that install the hooks - `gw_play` and a
Galactic War `connect_to_game` - so `start`, the battle scenes and `community_mods` are
untouched. `CommunityModsManager.mountClientMods` and `mountZipMods`
are not wrapped instead: both are manager internals rather than the engine seam this mod
already documents taking, and `mountClientMods` also runs in `start`.

Both teardown wrappers call `mount.invalidate()` before the teardown itself runs, so the
generation has moved before anything is dropped. The nested wrappers on one teardown bump
it twice; nothing mounts between the two bumps, so that is harmless.

Each wrapper remounts once its teardown settles, unless a run has already settled under the
generation it left - the inner wrapper's, or one a caller started meanwhile. `state()` records
the generation each run read: as its mounts started, as it read its mod list when it had none
to mount, or `null` when it failed before either. A run that started before the teardown read
an older generation, and its mounts are the ones the teardown dropped, so its settling inside
the teardown does not stand in for the remount.

`gw_play` passes `remountContent: false` on scene entry: the galaxy map has no
renderer content to register. Its commander portraits, tech card art and unit icons are
read through `coui:`, which the root mounts serve on their own, so a remount there buys
nothing and costs the several seconds of black screen between leaving `gw_start` and the
map appearing. The rebuild happens on the way into the battle instead, where it is
needed and where the launch panel accounts for the wait. `connect_to_game` runs with the
default options. The patched `model.fight` runs **without** the remount when
`hooks.installed()` is true - every seam taken, the content accessor included - because
the referee's own teardown then rebuilds the catalogue over the root zips through that
accessor, and a rebuild before the fight would only be superseded by that teardown's own
rebuild. Without the seams it keeps the default, so a battle can never start with models
that the last rebuild resolved without the root zips.

That makes the coalescing in `run()` load-bearing rather than a convenience. Concurrent
callers still share one run, except a caller that needs the remount while one that
skipped it is in flight - sharing that would hand the battle a catalogue that was last
rebuilt without the root zips. It waits for the run in flight and then gets its own, queued rather than started
so two runs never overlap their mounts. A root-only run in flight is the other exception:
it merged no unit list and made no `/server_mods/<id>/` mounts, so a battle caller queues
behind it the same way, while a root-only caller may still share a battle run, which does
everything it needs and more. Nor is a run that read a generation a teardown has since moved
past shared with anyone: its mounts are gone, so a later caller queues behind it too. A run
that has not read its generation yet is still shared, since it reads the new one.
`gw_play/launch.js` therefore installs the hooks
with **no** options: an unmount mid-launch must still restore the catalogue. A run that
would remount but finds the content already registered for its generation skips it
silently, and does not report the "Registering" stage to the launch panel either.

## Launch progress

Galactic War Overhaul shows a loading panel from the Fight click to the hand-off to
`connect_to_game`, and exposes it as `model.gwoLaunchProgress`. This mod only reports
into it: `mount.js` calls `stage()` when it starts mounting and again before the content
remount. GWO owns the screen, so nothing here shows or hides it. Each call passes the
localised text and the `!LOC:` key as `{ key: key }`, so a co-op viewer builds the line in its
own language; a GWO older than the key ignores the second argument and shows the text.

Two facts make that safe without a load-order contract in the code:

- `stage()` is a no-op outside a launch, so the scene-entry mount in `gw_play/launch.js`
  and the mounts in `connect_to_game` report nothing. The scene-entry
  mount performs no content remount, so it has nothing the panel would want to label
  anyway.
- The object is resolved at call time. GWO carries `priority: 200` and this mod the
  default 100, so GWO loads later and the object does not exist when `mount.js` runs.

That ordering is also what puts GWO's `model.fight` wrapper outside this mod's. Stock
`fight` only marks a launch after the war is saved, so if this mod's priority were raised
to GWO's or above, the server-mod mount would run before GWO's wrapper and the panel
would arrive only once the mount had finished - the unindicated wait this exists to end.

## Strategic icons

`icon_atlas.js` holds a hardcoded list of 132 names, mods extend it through the
`icon_atlas` scene, and `sendIconList()` hands the result to the engine. A name the list
does not carry gets no atlas entry, which is why a modded unit shows the fallback dot.

The engine rebuilds the atlas whenever the mounted files change. Each change logs
`Mounted files changed; reloading the icon atlases`, and both atlas views (`[JS/IconAtlas]`
and `[JS/SpecialIconAtlas]`) reload and run their mod scripts again. Seen on build 124739,
2026-11-27:

- On CEF, `icons.js` logged `added=384` at startup and `added=448` once this mod's root
  mounts were in place. The 64 extra names are the icons that exist only in active server
  zips: 42 in MLA Unit Addon and 23 in Experimentals, one of them in both. In a co-op battle,
  an allied unit whose icon ships only in the MLA Unit Addon server zip drew with that icon.
- On Coherent, a server zip mounted at `/` and a memory file mounted after it logged the same
  reload, and both views ran their mod scripts again. That client had no mods enabled, so
  `icons.js` itself did not run there.

A referee teardown unmounts the zips for a moment, and the views then send partial lists
(`added=3`, `added=189` and `added=384` were seen). Each was followed by a full list before
the battle, because the root mounts that end a teardown are a mount change too. The battle
draws with the list sent after the last mount change.

Legion does ship `ui/mods/com.pa.legion-expansion/icon_atlas.js` naming its own icons.
That file is delivered through the **server mods' UI list**, which only loads when server
mods are mounted at UI-load time - so skirmish gets it and Galactic War never does.

`icon_atlas/icons.js` sidesteps that by naming every icon on disk rather than only the
ones the base game knows. A mod shipping strategic icons shadows them into
`ui/main/atlas/icon_atlas/img/strategic_icons/`, and because the views run the script again
on every mount change, the listing covers whatever is mounted then: client mods, and server
zips once this mod has put them at `/`. Listing is async and the scene sends its list as soon
as the file returns, so `sendIconList` is wrapped rather than raced - the scene's own call
triggers the enumeration and the list goes out once, complete.

A faction mod should still ship its `icon_si_*.png` files in the client half, at
`ui/main/atlas/icon_atlas/img/strategic_icons/`, as it should any content only the client
uses. The client half is downloaded once while the server half is uploaded and downloaded
every session, so icons, images, and animations in a server zip cost every game whether or
not Galactic War is involved. An icon left in the server half does reach Galactic War on CEF
(Coherent showed the same reload, but `icons.js` was not run there): the cost is the
download, not the icon. The `icon_atlas` scene script that names them may stay
in the server half, where skirmish picks it up. Legion, Bugs, and Exiles are built this way.

This scene loads `icons.js` alone, without `shared/server_ui.js`, so it does not run the
server mods' own `icon_atlas` scripts the way the battle scenes below run theirs. Enumerating
the directory covers the icons those scripts name, and any that no script names. Atlas
capacity is not
a concern: the engine packs the atlas into a roughly square texture bounded only by the
GPU's maximum texture size, which is 16k x 16k on current hardware. At 52 x 52 per icon that
is a budget of roughly 99,000 icons (confirmed by the PA developers, 2026-09-20). The list in
the setup measured above held the 132 stock names, any other mods pushed, and the 448 this
script added, nowhere near it.

## Server mod scene scripts

A server mod's `modinfo.json` may declare `scenes` like a client mod's — Legion's build
bar tabs, Bugs' research mechanic, Exiles' automatic extractor fire all live there. In a
skirmish they load because Community Mods writes the union of every active server mod's
`scenes` into the server zip's `ui/mods/ui_mod_list.js`
(`community-mods-manager.js`, `activeServerModsUImodList`), which the engine loads when
server mods are mounted at UI load. Galactic War never mounts them at that point, so
those scripts never load and the mechanics they carry are silently absent.

`shared/server_ui.js` loads them from the scene scripts instead. `loadMods` is the
game's own loader, a global in every scene, and `loadScript` behind it is a synchronous
XHR — so a call from this mod's scene script runs to completion before the scene binds,
at the same point in the page's life the engine would have loaded them. The list comes
from `manifest.scenes(scene)`: the union of the active server mods' `scenes`, computed
where Community Mods is present and persisted to `localStorage` by every mount, because
`live_game` and its panels have neither the manager nor a store to ask. Each URL loads
once per page, and a URL the scene or the global list already carries is skipped, which
is what keeps a skirmish — where the engine did load them — from loading them twice.

A mount that lists no mods does not touch the persisted list. `connect_to_game` mounts
as its scene loads, before Community Mods has read its store, and that run sees nothing
— measured live: `mounted server mods {"ok":true,"count":0}` two seconds before
`community mods ready`. Written through, it would erase the list `gw_play` persisted and
every battle scene would load nothing. Should the list be missing anyway, `serverUi.load`
reads the store itself and loads late, after the scene has bound. A list that is present
but has no entry for a scene means no server mod ships scripts there, and the store is not
read: a co-op viewer's panels other than `game` cannot see stock's `gw_campaign_role`, so
a store read there would skip the host's filter described below.

All of this is for a Galactic War battle only. Elsewhere Community Mods loads the
battle's own server mod UI, and this client's store names its own active server mods,
which a game hosted by someone else need not run: in a multiplayer join, the store path
would load the scripts of a server mod only this client has enabled into the host's game.
So `connect_to_game/start.js` marks every connect in `localStorage`
(`gw_server_mods_not_gw_battle`, set for a connect that is not Galactic War and removed for
one that is, by the test in [Only for a Galactic War connect](#only-for-a-galactic-war-connect)),
and `serverUi.load` loads nothing while it is set. The mark names the battle that is not
Galactic War so that every failure falls back to the behaviour before it: a mark that
cannot be written or read leaves the battle loading as before, and a profile that has never
connected since has none. A connect that is not Galactic War also removes the scene list.

Inside a co-op war the battle still runs the host's server mods, not the viewer's, and a
viewer may join with a server mod the host does not run (see
[Which server mods have to match](#which-server-mods-have-to-match)). So when the host's
required list reaches a viewer's `connect_to_game`, `gate.js` stores it in `localStorage`
(`gw_server_mods_viewer_host_mods`) through `manifest.viewHost`, which also rewrites the
scene list at once. The server asks only viewers for a manifest, so that rewrite filters
before the role is known. After it, every scene list this client writes keeps only the
server mods the host published, and those that declare `galacticWarMod`, for as long as
stock's `gw_campaign_role` session var reads `viewer`. The list lives in `localStorage`
because a viewer goes from `gw_play` into each battle by the server's redirect, with no
`connect_to_game` in between, and its `gw_play` mounts would otherwise widen the list
again. A viewer's reconnect is asked for no new manifest, so a Galactic War connect keeps the
list. A connect that is not Galactic War clears it, and a role other than `viewer` (solo,
host, or none) ignores it, so a list left from an earlier co-op session filters nothing. The
host publishes only its client-relevant server mods, so a server mod that ships battle scene
scripts but only AI trees would lose them on a viewer; every server mod with battle scene
scripts in the measured set (Bugs, Exiles, Experimentals, Thorosmen, Second Wave) also ships
`pa/units`.

The root mounts follow the same list. A server mod at `/` replaces base files on this client,
so a viewer that mounted one the host does not run would read and draw content the battle
does not use: a balance mod's unit specs in its UI, a replaced model or effect in its view.
`manifest.serverModsToMount()` applies the same filter as the scene list, and a run and the
content accessor's root batch mount only what it returns, with only those mods' companions.
Stock resets `gw_campaign_role` to `solo` when a viewer leaves the session, is disconnected,
or loads `gw_play` without `gw_campaign`, but not on `exitGame` (`gw_play.js:280`). After a
viewer exits to the main menu that way, the role still reads `viewer` in `gw_start`. A war being
created is never viewed, so `gw_start/mount.js` forgets the stored host list before it
mounts.

Root mounts only add. A server mod this client mounted earlier in the same session, in its
own solo war for example, stays at `/` when it later views a host that does not run it, until
PA restarts. Measured on build 124739: the join's two `Resetting game state` blocks did not
unmount it, and its files still served in the viewer's co-op `gw_play`. A solo player who
disables a faction mid-session keeps that zip mounted the same way.

A viewer therefore merges a different unit list from the one its own server mods give. While
viewing, `verify()` does not probe `spec://pa/units/unit_list.json`: the probe checks the
referee's input, and only the host runs the referee.

Where it runs: `live_game` (`ui.js`, which also loads the `shared_build` share,
because `build.js` consumed that list before any scene script ran),
`live_game_build_bar` and `live_game_players`. The main menu is not covered: a server
mod's `start` scripts are not loaded in a skirmish either.

The scripts were written for a skirmish. `model.gameModIdentifiers` and the lobby are
absent from a Galactic War battle, so each mod's scripts are a thing to smoke-test rather
than assume; a script that throws takes only itself out, since `loadScript` runs each
file separately.

## The co-op guard

Galactic War co-op already validates client mods host-first, and the server side of that check
(`server-script/states/gw_lobby.js`, `gw_campaign.js`) is set and version matching on opaque
identifier strings — it does not care whether an identifier names a client mod or a server
mod. `set_required_client_mods` is host-only. So server mods join the existing check rather
than getting a new one, and a mismatch lands on the mod-mismatch screen the game already has.

Both payloads are augmented at `model.send_message`, not by reimplementing the functions that
build them.

### Which server mods have to match

Not all of them. A server mod only has to be on the viewer's client if the client renders
its content, and the marker is what it ships under `pa/`:

| Mod                     | `pa/` trees                           | Required |
| ----------------------- | ------------------------------------- | -------- |
| Legion Expansion        | ammo, ai, anim, effects, units, tools | yes      |
| Alien Worlds            | terrain (89 `.papa` CSG models)       | yes      |
| Simple Biomes, tetctree | terrain                               | yes      |
| Queller AI              | `ai_queller`                          | no       |

The test excludes the server-only trees - anything matching `ai` or `ai_*` - rather than
listing the rendered ones. An unrecognised tree is then treated as client-relevant, which
is too strict rather than too lax: a guard that wrongly blocks a join is visible, one that
wrongly allows it produces a battle that fails later.

A units-only rule would not do. `pa/units/unit_list.json` is a reliable marker for a unit
mod, because registry files have no append mechanism, but Alien Worlds ships 89 CSG models
with no units at all and would be excluded.

Classification needs the mods mounted, so it runs as part of the mount, and the answer is
persisted in `sessionStorage`. That is not an optimisation: the mount that classifies runs
in one scene and the gate that reads it runs in another, and each scene is a separate page
with its own copy of this module. Held in memory alone, the gate never sees a
classification and silently falls back to requiring everything.

The gate judges each mod on its own: an active server mod that no mount has classified
yet is required, rather than dropped, whether or not the others have been classified. The
classification only grows during a process, so a mod enabled after the last mount that ran
has no entry until the next one.

|                                 | Host publishes | Viewer reports                           |
| ------------------------------- | -------------- | ---------------------------------------- |
| Server mod the host runs        | yes            | yes, if the viewer has it                |
| Server mod only the viewer runs | n/a            | no — unless it declares `galacticWarMod` |

| Case                                                     | Result                                |
| -------------------------------------------------------- | ------------------------------------- |
| Host has it, viewer does not                             | Blocked, named on the mismatch screen |
| Both have it, versions differ                            | Blocked as a version mismatch         |
| Viewer has it, host does not                             | Joins; recorded as not shared         |
| Viewer has it with `galacticWarMod: true`, host does not | Blocked — stock behaviour, unchanged  |

That last row is deliberate. `galacticWarMod` means "everyone must match on this" for client
mods today, and this mod must not quietly soften it for server mods.

`GwServerMods.hostRequiresMod(identifier)` answers whether the host's published required
list names the identifier — client or server mod alike — so a feature can offer only what
the host supports — a viewer running Legion against a host that is not should not be
offered Legion. `GwServerMods.hostServerMods()` is the list form of the same capture:
`{ identifier, displayName, version }` per mod, an empty array when the host published
nothing. Both are public contract — Galactic War Overhaul's co-op race picker filters its
offer through `hostServerMods()` — so their names, shapes and the capture they read must
not change without a coordinated GWO release.

## Identifier case

The gate normalises identifiers to lower case on both sides, so that comparison is safe.
`model.gameModIdentifiers` goes back to the game instead - reconnect info and the beacon -
where a mod installed as `qQuellerAI-dev` must not become `qquellerai-dev`. `manifest.js`
carries both forms for that reason.

`connect_to_game/start.js` adds them once `startGame` resolves. Every stock read of
`model.gameModIdentifiers` that matters comes after the connect, which starts in the handler
that stock attaches to `startGame`'s result (`connect_to_game.js:709`), so it waits for this
step: `login_accepted` writes the reconnect record from it. The wrapper's own mount runs before Community Mods has read its installed-mods store
(see [Server mod scene scripts](#server-mod-scene-scripts)), so the identifier step first
waits for that store, `CommunityModsManager.installedMods.ready`, capped at 15 s. A list read
before the store would be empty, nothing would be added, and `identifiers_lost` would have
nothing to compare. The wait comes after the start, never before it, so the server is not held
up. In two solo launches on build 124739 (CEF), 2026-11-27, the store settled 0.11 s and
0.15 s after the start call and the server took 11.3 s and 21.6 s to listen, so the wait cost
nothing; on the second launch stock's handlers ran 4 ms after the start resolved.

## Alarms

Failures here otherwise surface much later as a missing unit or a battle that will not
start, so they are raised on screen as well as in the console, in wording a player can
act on. The banner is a bonus rather than the report: not every scene composites its root
document, `live_game` in particular.

### Closing the banner

The banner lets clicks through, except on its close button, which closes everything on it.
The button turns red while the pointer is over it; inline styles cannot take `:hover`, so
`mouseover` and `mouseout` set it.
The alarms stay in `ns.alarms()` and in the log; only the banner changes. An alarm raised
after the close shows the banner again, naming only that raise.

The folder-mod warning (`filesystem_server_mod`) is raised again on every battle-path run: the
`gw_play` load, the Fight click, and the `connect_to_game` and hook runs. A close that lasted
only for the page would come back within seconds, and a player who keeps a folder mod on
purpose would see it on every visit. So the close keeps the identifiers it named in
`sessionStorage` under `gw_server_mods_closed_folder_mods`, and a folder-mod warning for one
of them is not shown again until PA restarts. A folder mod it did not name still raises the
banner. `sessionStorage` is per panel, and every scene that raises this alarm runs in the main
view, which keeps it across scene changes. On build 124755 the key survived a scene reload on
CEF and Coherent, and a trip through `start` and a battle on CEF, and was gone after a restart
on both. A raise with no identifier is closed for the page only.

### Logging

PA's log file keeps only the **first** console argument, so every call builds one
concatenated string. Passing `message, detail` lands in the log as `message` alone.

The line every run ends with carries its timings for the same reason:
`mounted server mods {"ok":true,"count":7,"mods":["com.example.server@1.0.0",..],"ms":2345,"stages":{"root":..,"server":..,"content":..,"merge":..,"verify":..}}`.
`mods` names each mounted server mod as `identifier@version`, so a bug report's log says
which server mods were in play; a mod with no version is named by its identifier alone.
`ms` is the whole run; the stages are each one's own duration, and the three that run side
by side (`content`, `merge` and the classification) overlap, so they do not sum to `ms`. A
stage that was skipped reads as a few milliseconds. This is the instrument every
performance claim about a launch is checked against, so it stays.

A run whose sequence throws or rejects part way - `CommunityModsManager.mountServerMods()`
throwing, say - ends the same way rather than rejecting: `mount run failed <reason>`, then
that line with `"ok":false`, and it resolves `false` like a run whose probes failed.
`connect_to_game/start.js` and `shared/hooks.js` would drop a rejection unlogged, so this is
where the reason is recorded. It also settles `state()` and `sequence()`, which therefore
count every run that ended. A failed run that read the current generation stands in for the
remount like any other (see [Keeping the mounts](#keeping-the-mounts)), so one teardown does not
run it twice.

`api.debug.log` is not used and should not be. It is a forwarder -
`Function.apply.call(console.log, console, arguments)` - so it truncates identically, and
it adds two problems: every call is gated on a `debug_allow_logs` local setting that is
unset by default, so output vanishes for exactly the user who needs it; and the log
records its call site (`boot.js`) rather than ours, losing which module spoke.

Stock agrees with itself here: Community Mods and the `[GW COOP]` code both concatenate
rather than pass multiple arguments.

`cmm_unavailable` and `gate_unavailable` matter most - a partly installed guard is worse
than none, because it looks like enforcement.

## Translations

Every player-facing string is a `!LOC:` key: the alarm wording, the banner's
`GW Server Mods` prefix, the banner's punctuation, and the two launch stages. The game's own tables have none of
them, so the mod ships its own through
[Mod Translations](https://github.com/Quitch/Mod-Translations), which merges a mod's
`translations/<lang>.json` into the store the stock `loc()` reads. `modinfo.json` lists it
under `dependencies`, so Community Mods installs it with this mod. Without it, the text
stays English.

- `translations/en-US.json` is the catalog: every key, with `message` equal to the key and
  a `description` for translators that names the file the key is in. The loader never
  reads it, and it is left out of the release zip.
- `translations/<lang>.json` holds one language, named for its folder under the game's
  `ui/main/_i18n/locales/`. `de-AT` and `nl-BE` fall back to `de` and `nl`. The mod's
  name is a proper noun and stays English, so the language files leave it out.
- The banner is built from four format keys - `__name__: __alarms__`,
  `__wording__ (__identifier__)`, `__first__  |  __next__` between alarms, and
  `__first__, __next__` between the identifiers of the mods that raised one alarm - so a
  language can use its own punctuation: Japanese and Chinese take full-width colons,
  brackets and separators and the ideographic comma, while Korean keeps the English ones.
  Each alarm code appears once, naming every mod that raised it, once each, in the order
  they were first raised. A code that was also raised without an identifier (`ns.alarm` is
  public) appears a second time, bare, so that alarm is not hidden behind one mod's name. `shared/alarm.js` fills the placeholders itself in
  one pass rather than through `loc()`'s options, because i18next fills them with
  `String.replace`, which reads a `$` in an identifier as a pattern. A translated format
  whose placeholders differ from the key's is not used: the banner falls back to the English
  format rather than lose an alarm's text. Mod Translations lets a later mod's entry for the
  same key replace this one, and the same fallback covers a replacement that drops one.
- `test/translations.test.js` holds the file contract: the catalog's keys are exactly the
  `!LOC:` literals under `ui/`, each language file's keys are in the catalog, and every
  entry is one the loader accepts. A new or reworded string fails `verify` until the
  catalog has it; the language files may lag, and show English for that string.

`global_mod_list/translations.js` registers the folder `com.pa.gw-server-mods`, not the
`-dev` identifier, because Mod Translations finds the files by that folder name. It runs
from `global_mod_list` and from no scene list. A `global_mod_list` script runs on every
page before the stock scene code, which is the only place early enough: by the time a
scene-list script runs, the scene has translated its static HTML and cached some `loc()`
results. That costs a synchronous read on every panel of every page: one for each file of
the player's chain that the mod ships, so at most one here, and none for English or for a
language with no file. Mod Translations 1.1.0 ignores the list below and reads the whole
chain, a second read for a regional locale such as `de-AT`, which falls back to `de`, and a
404 for each missing file. Mod Translations' own README makes `global_mod_list` the only
supported place, and GWO already pays the same cost.

The call passes `languages`, the names of the files in `translations/` other than the
catalog. Mod Translations then reads only the files of the player's chain that the mod ships.
Without the list it read every chain entry, and on CEF each missing file logs
`ERROR CEF webview resource not found` on every panel: `zh.json` for zh-CN, `de-AT.json` for
de-AT, and so on, for 18 of the 25 non-English languages. Mod Translations 1.1.0 ignores the
option, so the lines stop with its next release. A stale list drops a language with no error,
so `test/translations.test.js` checks the list against the folder.

`global_mod_list` scripts run in Community Mods' priority order. Mod Translations has
priority 50 and this mod the default 100, so `window.ModTranslations` exists when the
script runs. Do not raise this mod's priority to GWO's 200 or above: the launch progress
report relies on GWO loading later (see Launch progress).

## What this cannot fix

Only a locally hosted Galactic War works, which is what co-op uses. A remote or dedicated
Galactic War server cannot receive mod files at all: `mod_data_available` exists only in
`server-script/states/lobby.js`, and the upload is gated on a redirect to `new_game.html` that
Galactic War never performs. Adding it needs a server mod.

Nothing verifies that mounted server-mod content matches what a saved war was created against,
so a war resumed after a mod update can lose units with no warning.

## Verification

The unit tests ([`testing.md`](testing.md)) pin what each module does with the engine
faked; whether the engine behaves as faked is verified by loading the game.

1. Solo local war, launch a battle — server mod units present, no `commanders:[null]`.
2. No `identifiers_lost` alarm, and `model.gameModIdentifiers()` holds the server mod at
   connect time. **This is the one assumption taken from reading the base game rather than
   from observing it**, which is why it alarms rather than failing quietly.
3. Mounts survive `gw_play` → `live_game`.
4. Co-op with a viewer missing the host's server mod — mismatch screen names it.
5. Co-op with a viewer running an extra server mod — joins, and `hostRequiresMod` is false.
   Then set `"galacticWarMod": true` on that mod and repeat: the viewer must be blocked.
6. Host and viewer on different versions of the same mod — version mismatch.
7. A second, unrelated server mod, to confirm nothing is specific to one mod.
8. `gw_start` with a faction server mod enabled — the zip mounts start only after the
   RequireJS registry empties, the `mounted server mods` line has a `wait` stage, and then
   `GwServerMods.mount.state().mounted` is true and `coui:/` resolves one of its commander
   specs, with no Community Mods on the page.
9. A Galactic War battle with Legion, Bugs and Exiles — Legion's build bar tabs and
   hotkeys, a Bugs research station unlocking a unit, an Exiles extractor firing on its
   own; then the same in a skirmish, where each must still load exactly once.
10. A solo launch shows one `Applying Unit Spec Tag` per referee teardown, the run after each
    reads `"root":0` and `"content":0-5` in its `mounted server mods` line, and
    `coui://pa/units/unit_list.json` holds the merged count before and after; then disable a
    faction in Community Mods and re-enable it, and the count must drop and come back;
    the referee's list for the battle after the change must hold the new count.
11. An AI skirmish from `start` logs `not a Galactic War connect; hooks not installed` in
    `connect_to_game` and no `mounted server mods` line there, and `gw_server_mods_scenes`
    is gone from localStorage; a co-op viewer joining from the server browser logs
    `remountClientMods wrapped` instead.
12. Two server zips that ship one file at different priorities, and two at the same priority -
    `coui:/` in `gw_start` and `gw_play`, and the battle's unit spec, hold the copy of the mod
    listed first in `coui://server_mods/mods.json`'s `mount_order`. The battle server's log
    lists the paired client mods' `Mounted zip file … as /` lines first, in Community Mods'
    client order, and then the server zips in reverse `mount_order`.
13. A server zip and a client zip that ship one file, on CEF and on Coherent - in a battle's
    `live_game` the file holds the server mod's copy, `model.unitSpecs` and the spec the server
    cooked agree on a stat both mods set, and the log has `server mod file data mounted` with
    `"outcome":"ok"` for `gw_lobby` and for each `content remount` in `gw_play`. After leaving
    Galactic War, `api.mods.getMounted("server")` is empty in `start`. Then in co-op, with the
    viewer on its own `--userdatadir` and running a server mod the host does not: the viewer's
    `gw_lobby` line is `ok`, `Mounted N of M` before it has the host's count, the viewer's specs
    match the server's on a stat the extra mod sets, and `coui://server_mods/mods.json` names the
    extra mod again afterwards.
14. In co-op, a viewer that quits a battle past landing and joins it again from a fresh start -
    the log has `server mod file data mounted` with `"outcome":"ok"` for `gw_reconnect_loading`,
    and the file and the stat from item 13 hold the server mod's copy again.
