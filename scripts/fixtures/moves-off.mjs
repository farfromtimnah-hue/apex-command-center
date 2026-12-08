// The consulting move helpers as they behave while migrations/consulting_moves.sql is not applied, for tests that cut
// single functions out of the Worker. The move itself is tested on the whole Worker (test-billing-consulting.mjs).
export const movesOff = {
  CONSULTING_MOVES: { ready: false }, MOVED_IDS_SQL: "",
  orMoved: function () { return ""; },
  movedSideAnd: function () { return ""; },
  movesProbe: async function () { return false; },
  clientHasMoved: async function () { return false; },
  movedPortalAnswer: async function () { return null; },
  clientAccessTableAbsent: function (e) { return /no such table|no such column/i.test(String((e && e.message) || "")); }
};
