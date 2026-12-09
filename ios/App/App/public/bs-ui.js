// Business System look. Loaded in <head>, so bs.css applies before first paint.
// Same rule as window.apexSide() in nav.js, which loads too late for this.
(function () {
  try {
    var role = sessionStorage.getItem("apex_role");
    if ((role === "alice" || role === "rafa" || role === "developer") &&
        sessionStorage.getItem("apex_side") === "business_system") {
      document.documentElement.classList.add("bs-ui");
    }
  } catch (e) { /* storage unavailable: Consulting */ }
})();
