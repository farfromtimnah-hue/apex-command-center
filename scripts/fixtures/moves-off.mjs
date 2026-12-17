// The consulting move helpers as they behave while migrations/consulting_moves.sql is not applied, for tests that cut
// single functions out of the Worker. The move itself is tested on the whole Worker (test-billing-consulting.mjs).
export const movesOff = {
  CONSULTING_MOVES: { ready: false }, MOVED_IDS_SQL: "",
  orMoved: function () { return ""; },
  movedSideAnd: function () { return ""; },
  movesProbe: async function () { return false; },
  clientHasMoved: async function () { return false; },
  movedPortalAnswer: async function () { return null; },
  clientAccessTableAbsent: function (e) { return /no such table|no such column/i.test(String((e && e.message) || "")); },
  // Client files (2026-12-16) as they behave while migrations/2026-12-16_client_files.sql is not applied: no personal
  // switches, nothing private, every list as it was. The switched on behaviour is tested on the whole Worker
  // (test-client-files.mjs and test-client-files-permissions.mjs).
  cfGatePerms: async function () { return null; },
  cfReady: async function () { return false; },
  cfScreensOn: async function () { return false; },
  cfCanSee: async function () { return true; },
  cfCanSeeParent: async function () { return true; },
  cfFilterRows: async function (env, user, request, clientId, source, rows) { return rows; },
  cfCleanPerms: function () { return {}; }
};
